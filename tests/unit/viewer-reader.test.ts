import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client, SFTPWrapper, Stats } from "ssh2";
import { ViewerReader } from "../../src/worker/viewers/reader";
import type {
  ViewerFrame,
  ViewerReadKind,
} from "../../src/shared/viewers/reader";
import { TEXT_LIMIT } from "../../src/shared/viewers/text";
import { LOG_PAGE_BYTES } from "../../src/shared/viewers/preview-policy";
import { createHash } from "node:crypto";
function fixture(
  data: Buffer,
  options: {
    short?: number;
    declaredSize?: number;
    file?: boolean;
    symlink?: boolean;
    readCount?: number;
    factoryFailure?: boolean;
    readyFailure?: boolean;
    inode?: string;
    propertiesError?: string;
  } = {},
) {
  let mtime = 1,
    reads = 0,
    cancels = 0,
    hang = false;
  let closed!: () => void;
  const closure = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const stats = (): Stats => ({
    size: options.declaredSize ?? data.length,
    mtime,
    mode: 0o100600,
    uid: 0,
    gid: 0,
    atime: 0,
    isFile: () => options.file ?? true,
    isDirectory: () => false,
    isSymbolicLink: () => options.symlink ?? false,
    isFIFO: () => false,
    isSocket: () => false,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
  });
  const sftp = {
    lstat: (path: string, done: Function) =>
      done(
        null,
        path === "/home"
          ? { ...stats(), isFile: () => false, isDirectory: () => true }
          : stats(),
      ),
    realpath: (path: string, done: Function) => done(null, path),
    open: (_path: string, _flags: string, done: Function) =>
      done(null, Buffer.from("handle")),
    fstat: (_handle: Buffer, done: Function) => done(null, stats()),
    close: (_handle: Buffer, done: Function) => done(null),
    read: (
      _handle: Buffer,
      bytes: Buffer,
      offset: number,
      length: number,
      position: number,
      done: Function,
    ) => {
      reads++;
      if (hang) return;
      const count = Math.max(
        0,
        Math.min(length, options.short ?? length, data.length - position),
      );
      if (count) data.copy(bytes, offset, position, position + count);
      done(null, options.readCount ?? count);
    },
  } as unknown as SFTPWrapper;
  const service = new ViewerReader(
    () => ({}) as Client,
    () => {
      if (options.factoryFailure) throw new Error("SFTP_UNAVAILABLE");
      return {
        ready: options.readyFailure
          ? Promise.reject(new Error("SFTP_UNAVAILABLE"))
          : Promise.resolve(sftp),
        closed: closure,
        cancel: () => {
          cancels++;
          closed();
        },
      };
    },
    async (_server, _generation, path) => {
      if (options.propertiesError) throw new Error(options.propertiesError);
      return {
      path,
      type: "file",
      size: data.length,
      mtime,
      mode: 0o644,
      uid: 0,
      gid: 0,
      device: "1",
      inode: options.inode ?? "1",
      links: 1,
      listedAt: new Date().toISOString(),
      };
    },
  );
  const serverId = crypto.randomUUID(),
    viewerId = crypto.randomUUID();
  const open = (kind: ViewerReadKind = "text") =>
    service.open({
      serverId,
      generation: 1,
      viewerId,
      readGeneration: 1,
      path: "/home/file",
      parent: "/home",
      kind,
    });
  const next = (sequence: number) =>
    service.next(serverId, 1, viewerId, 1, sequence);
  const ready = async (): Promise<ViewerFrame> => {
    for (let i = 0; i < 100; i++) {
      const frame = await next(0);
      if (frame.status !== "waiting") return frame;
      await Promise.resolve();
    }
    throw new Error("Fixture failed to prepare");
  };
  return {
    service,
    serverId,
    viewerId,
    sftp,
    open,
    next,
    ready,
    get reads() {
      return reads;
    },
    get cancels() {
      return cancels;
    },
    change: () => {
      mtime++;
    },
    hang: () => {
      hang = true;
    },
    cancel: () => service.cancel(viewerId, 1),
  };
}
afterEach(() => vi.useRealTimers());
describe("bounded viewer read and consumer ACK", () => {
  it("checks the command-backed inode after SFTP OPEN and refuses to read any bytes from a replacement", async () => {
    const f = fixture(Buffer.from("x"), { inode: "2" });
    f.service.open({
      serverId: f.serverId,
      generation: 1,
      viewerId: f.viewerId,
      readGeneration: 1,
      path: "/home/file",
      parent: "/home",
      kind: "pdf",
      expectedFile: { size: 1, mtime: 1, identity: "1:1" },
    });
    await expect(f.ready()).rejects.toThrow("SOURCE_CHANGED");
    expect(f.reads).toBe(0);
    expect(f.cancels).toBe(1);
  });
  it("reads logs using immutable server offsets and tolerates a slow but progressing SFTP connection", async () => {
    vi.useFakeTimers();
    const data = Buffer.alloc(LOG_PAGE_BYTES + 4, 65);
    data.write("TAIL", LOG_PAGE_BYTES);
    const f = fixture(data);
    f.open("log");
    let frame = await f.ready(),
      seq = 0,
      bytes = 0;
    while (frame.status === "chunk") {
      bytes += frame.bytes.length;
      await vi.advanceTimersByTimeAsync(11000);
      frame = await f.next(++seq);
    }
    expect(bytes).toBe(LOG_PAGE_BYTES);
    expect(frame.status).toBe("end");
    const spec = {
      serverId: f.serverId,
      generation: 1,
      viewerId: f.viewerId,
      path: "/home/file",
      parent: "/home",
      kind: "log" as const,
      range: { offset: LOG_PAGE_BYTES, size: data.length, mtime: 1 },
    };
    expect(() =>
      f.service.open({ ...spec, readGeneration: 2, kind: "image" }),
    ).toThrow("INPUT_INVALID");
    expect(() =>
      f.service.open({
        ...spec,
        readGeneration: 2,
        range: { ...spec.range, offset: data.length },
      }),
    ).toThrow("INPUT_INVALID");
    f.service.open({ ...spec, readGeneration: 2 });
    async function first(n: number) {
      for (let i = 0; i < 200; i++) {
        const r = await f.service.next(f.serverId, 1, f.viewerId, n, 0);
        if (r.status !== "waiting") return r;
      }
      throw Error("timeout");
    }
    const tail = await first(2);
    expect(tail.status === "chunk" && Buffer.from(tail.bytes).toString()).toBe(
      "TAIL",
    );
    f.change();
    f.service.open({ ...spec, readGeneration: 3 });
    await expect(first(3)).rejects.toThrow("SOURCE_CHANGED");
    f.service.cancel(f.viewerId, 3);
  });
  it("exposes an edit baseline only after a complete identity-bound text read", async () => {
    const bytes = Buffer.from("baseline\n"),
      f = fixture(bytes);
    f.service.open({ serverId: f.serverId, generation: 1, viewerId: f.viewerId,
      readGeneration: 1, path: "/home/file", parent: "/home", kind: "text",
      expectedFile: { size: bytes.length, mtime: 1, identity: "1:1" },
    });
    expect(() => f.service.baseline(f.serverId, 1, f.viewerId, 1)).toThrow(
      "TOKEN_EXPIRED",
    );
    await f.ready();
    await f.next(1);
    expect(f.service.baseline(f.serverId, 1, f.viewerId, 1)).toMatchObject({
      path: "/home/file",
      identity: "1:1",
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      uid: 0,
      gid: 0,
    });
    expect(() =>
      f.service.baseline(crypto.randomUUID(), 1, f.viewerId, 1),
    ).toThrow("TOKEN_EXPIRED");
    f.cancel();
    const image = fixture(bytes);
    image.open("image");
    await image.ready();
    await image.next(1);
    expect(() =>
      image.service.baseline(image.serverId, 1, image.viewerId, 1),
    ).toThrow("TOKEN_EXPIRED");
    image.cancel();
  });
  it.each([
    { file: false },
    { symlink: true },
    { declaredSize: -1 },
    { declaredSize: 0.5 },
    { declaredSize: TEXT_LIMIT + 1 },
  ])(
    "refuses unsupported source metadata %j before reading bytes",
    async (options) => {
      const f = fixture(Buffer.from("abc"), options);
      f.open();
      await expect(f.ready()).rejects.toThrow(
        options.declaredSize === TEXT_LIMIT + 1
          ? "VIEW_LIMIT"
          : "PATH_UNSUPPORTED",
      );
      expect(f.reads).toBe(0);
      f.cancel();
    },
  );
  it.each([NaN, -1, 32769])(
    "refuses invalid SFTP read byte count %s and closes only its read channel",
    async (readCount) => {
      const f = fixture(Buffer.alloc(100000), { readCount });
      f.open();
      await expect(f.ready()).rejects.toThrow("INTERNAL_ERROR");
      expect(f.cancels).toBe(1);
      f.cancel();
    },
  );
  it.each([{ factoryFailure: true }, { readyFailure: true }])(
    "releases failed preparations %j and preserves fixed failure codes",
    async (options) => {
      const f = fixture(Buffer.from("abc"), options);
      f.open();
      await expect(f.ready()).rejects.toThrow("SFTP_UNAVAILABLE");
      f.cancel();
    },
  );
  it("serializes concurrent reads, rejects out-of-sequence requests and cancels pending callbacks", async () => {
    const f = fixture(Buffer.alloc(100000));
    f.open();
    await f.ready();
    await expect(f.next(3)).rejects.toThrow("INPUT_INVALID");
    f.hang();
    const pending = f.next(1),
      rejected = expect(pending).rejects.toThrow("REQUEST_CANCELLED");
    await expect(f.next(1)).rejects.toThrow("REQUEST_BUSY");
    f.service.close(f.serverId, 1, f.viewerId, 1);
    await rejected;
    f.service.close(f.serverId, 1, f.viewerId, 1);
  });
  it("replaces only a newer same-owner read generation and binds close to server/generation", async () => {
    const f = fixture(Buffer.from("abc"));
    f.open();
    expect(() => f.open()).toThrow("TOKEN_EXPIRED");
    expect(() =>
      f.service.open({
        viewerId: f.viewerId,
        readGeneration: 2,
        serverId: crypto.randomUUID(),
        generation: 1,
        path: "/home/file",
        parent: "/home",
        kind: "text",
      }),
    ).toThrow("TOKEN_EXPIRED");
    expect(() =>
      f.service.open({
        viewerId: crypto.randomUUID(),
        readGeneration: 1,
        serverId: f.serverId,
        generation: 1,
        path: "/else/file",
        parent: "/home",
        kind: "text",
      }),
    ).toThrow("PATH_UNSUPPORTED");
    expect(() =>
      f.service.close(crypto.randomUUID(), 1, f.viewerId, 1),
    ).toThrow("TOKEN_EXPIRED");
    f.service.open({
      viewerId: f.viewerId,
      readGeneration: 2,
      serverId: f.serverId,
      generation: 1,
      path: "/home/file",
      parent: "/home",
      kind: "image",
    });
    await expect(f.next(0)).rejects.toThrow("TOKEN_EXPIRED");
    f.service.cancel(f.viewerId, 1);
    f.service.cancel(f.viewerId, 2);
  });
  it("returns stable EOF frames for empty sources and ignores unrelated session changes", async () => {
    const f = fixture(Buffer.alloc(0));
    f.open("image");
    expect(await f.ready()).toMatchObject({
      status: "end",
      metadata: { size: 0 },
    });
    expect(await f.next(1)).toMatchObject({ status: "end", sequence: 1 });
    f.service.sessionChanged(crypto.randomUUID(), 1, false);
    f.service.sessionChanged(f.serverId, 1, true);
    expect(await f.next(1)).toMatchObject({ status: "end" });
    f.cancel();
  });
  it("does not read bytes before demand and replays a sequence without advancing", async () => {
    const f = fixture(Buffer.alloc(150000, 65));
    f.open();
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(f.reads).toBe(0);
    const first = await f.ready();
    expect(first.status).toBe("chunk");
    if (first.status !== "chunk") throw new Error("Missing chunk");
    expect(first.bytes.length).toBe(65536);
    const calls = f.reads;
    expect(await f.next(0)).toBe(first);
    expect(f.reads).toBe(calls);
    await f.next(1);
    expect(f.reads).toBeGreaterThan(calls);
    f.cancel();
  });
  it("handles short reads, verifies fstat and EOF, then closes only its channel", async () => {
    const data = Buffer.from("one\ntwo\n".repeat(31));
    const f = fixture(data, { short: 7 });
    f.open();
    const chunks: Uint8Array[] = [];
    let frame = await f.ready(),
      sequence = 0;
    while (frame.status !== "end") {
      if (frame.status === "chunk") {
        chunks.push(frame.bytes);
        sequence++;
      }
      frame = await f.next(sequence);
    }
    expect(Buffer.concat(chunks)).toEqual(data);
    expect(frame.metadata.readAt).not.toBeNull();
    expect(f.cancels).toBe(1);
    f.cancel();
  });
  it("reads at most4096 bytes for classification while preserving the full file size metadata", async () => {
    const f = fixture(Buffer.alloc(5000, 66));
    f.open("probe");
    const first = await f.ready();
    expect(first.status).toBe("chunk");
    if (first.status !== "chunk") throw new Error("Missing sample");
    expect(first.bytes.length).toBe(4096);
    expect(first.metadata.size).toBe(5000);
    expect((await f.next(1)).status).toBe("end");
    f.cancel();
  });
  it("refuses observed source changes at final validation", async () => {
    const f = fixture(Buffer.alloc(100000, 65));
    f.open();
    await f.ready();
    f.change();
    await expect(f.next(1)).rejects.toThrow("SOURCE_CHANGED");
    expect(f.cancels).toBe(1);
    f.cancel();
  });
  it("enforces actual byte limits independently of declared source metadata", async () => {
    const f = fixture(Buffer.alloc(TEXT_LIMIT + 1, 65), { declaredSize: 1 });
    f.open();
    let frame = await f.ready(),
      sequence = 0;
    while (frame.status === "chunk" && sequence < 31) {
      sequence++;
      frame = await f.next(sequence);
    }
    await expect(f.next(sequence + 1)).rejects.toThrow("VIEW_LIMIT");
    f.cancel();
  });
  it("binds generations and cancels pending reads without ending a shared SSH client", async () => {
    const f = fixture(Buffer.alloc(100000, 65));
    f.open();
    await f.ready();
    await expect(
      f.service.next(f.serverId, 2, f.viewerId, 1, 1),
    ).rejects.toThrow("TOKEN_EXPIRED");
    f.cancel();
    await expect(f.next(1)).rejects.toThrow("TOKEN_EXPIRED");
    expect(f.cancels).toBe(1);
  });
  it("ends only its read channel on request timeout and propagates connection loss immediately", async () => {
    vi.useFakeTimers();
    const f = fixture(Buffer.alloc(100000, 65));
    f.open();
    await f.ready();
    f.hang();
    const waiting = f.next(1);
    const rejected = expect(waiting).rejects.toThrow("IO_TIMEOUT");
    await vi.advanceTimersByTimeAsync(15001);
    await rejected;
    expect(f.cancels).toBe(1);
    f.cancel();
    const disconnected = fixture(Buffer.alloc(100000, 65));
    disconnected.open();
    await disconnected.ready();
    disconnected.service.sessionChanged(disconnected.serverId, 1, false);
    await expect(disconnected.next(1)).rejects.toThrow("CONNECTION_LOST");
    disconnected.cancel();
  });
});
it("exposes prepared metadata without reading web content and limits growth verification to one byte", async () => {
  const f = fixture(Buffer.from("data"));
  f.open("web");
  expect(f.service.peek(f.serverId, 1, f.viewerId, 1)).toBeNull();
  await vi.waitFor(() =>
    expect(f.service.peek(f.serverId, 1, f.viewerId, 1)?.size).toBe(4),
  );
  expect(f.reads).toBe(0);
  expect(() => f.service.peek(f.serverId, 2, f.viewerId, 1)).toThrow(
    "TOKEN_EXPIRED",
  );
  const frame = await f.next(0);
  expect(frame.status).toBe("chunk");
  if (frame.status !== "chunk") throw Error("Missing bytes");
  expect(Buffer.from(frame.bytes)).toEqual(Buffer.from("data"));
  expect(await f.next(1)).toMatchObject({ status: "end" });
  f.cancel();
  const g = fixture(Buffer.alloc(100000), { declaredSize: 4 });
  let requested = 0;
  const read = g.sftp.read.bind(g.sftp);
  g.sftp.read = ((
    handle: any,
    bytes: any,
    offset: any,
    length: any,
    position: any,
    done: any,
  ) => {
    requested += length;
    read(handle, bytes, offset, length, position, done);
  }) as any;
  g.open("web");
  await expect(g.ready()).rejects.toThrow("SOURCE_CHANGED");
  expect(requested).toBe(5);
  expect(() => g.service.peek(g.serverId, 1, g.viewerId, 1)).toThrow(
    "SOURCE_CHANGED",
  );
  g.cancel();
});

it.each(["initial", "after-open"])("keeps the read-only bytes without granting an edit baseline when %s identity is unavailable", async (phase) => {
  const f = fixture(Buffer.from("A"), { propertiesError: "COMMAND_UNAVAILABLE" });
  f.service.open({
    serverId: f.serverId, generation: 1, viewerId: f.viewerId, readGeneration: 1,
    path: "/home/file", parent: "/home", kind: "text",
    ...(phase === "after-open" ? { expectedFile: { size: 1, mtime: 1, identity: "1:1" } } : {}),
  });
  const frame = await f.ready();
  expect(frame.status === "chunk" && Buffer.from(frame.bytes).toString()).toBe("A");
  expect(await f.next(1)).toMatchObject({ status: "end" });
  expect(() => f.service.baseline(f.serverId, 1, f.viewerId, 1)).toThrow("TEXT_IDENTITY_UNAVAILABLE");
  f.cancel();
});
