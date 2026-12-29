import { describe, expect, it, vi } from "vitest";
import { ViewerController } from "../../src/main/file-operations/viewers";
import { DesktopController } from "../../src/main/desktop/desktop";
import type { FileController } from "../../src/main/file-operations/files";
import type { ConnectionController } from "../../src/main/connections/connections";
import type { EngineGateway } from "../../src/main/engine-gateway";
import type { ViewerDescriptor } from "../../src/shared/viewers/reader";
import type { WindowModel } from "../../src/shared/windows";
import {
  LOG_PAGE_BYTES,
  type ViewerKind,
} from "../../src/shared/viewers/preview-policy";
function fixture(fileSize = 1) {
  const a = {
      serverId: crypto.randomUUID(),
      generation: 1,
      sessionToken: crypto.randomUUID(),
    },
    b = {
      serverId: crypto.randomUUID(),
      generation: 2,
      sessionToken: crypto.randomUUID(),
    };
  let connected = true;
  const connections = {
    sessionCapability: (token: string) => {
      const value = [a, b].find((row) => row.sessionToken === token);
      if (!value || !connected) throw new Error("TOKEN_EXPIRED");
      return { serverId: value.serverId, generation: value.generation };
    },
    sessionIdentity: (serverId: string, generation: number) => ({
      generation,
      endpointSnapshot: {
        name: serverId === a.serverId ? "serverA" : "serverB",
        host: "fixture.invalid",
        port: 22,
        username: "fixture",
        endpoint: "fixture.invalid:22",
      },
      hostKeyFingerprint: "SHA256:fixture",
    }),
  } as unknown as ConnectionController;
  const desktop = new DesktopController(connections);
  const fileA = desktop.handle("desktop:registerWindow", {
      kind: "files",
      resourceToken: a.sessionToken,
    }) as WindowModel,
    fileB = desktop.handle("desktop:registerWindow", {
      kind: "files",
      resourceToken: b.sessionToken,
    }) as WindowModel;
  const entryA = crypto.randomUUID(),
    entryB = crypto.randomUUID(),
    other = crypto.randomUUID();
  const entries = new Map([
    [
      entryA,
      {
        path: "/home",
        rawName: "config.txt",
        type: "file",
        browser: { ...a, windowId: fileA.windowId },
      },
    ],
    [
      entryB,
      {
        path: "/home",
        rawName: "config.txt",
        type: "file",
        browser: { ...b, windowId: fileB.windowId },
      },
    ],
    [
      other,
      {
        path: "/home",
        rawName: "other.txt",
        type: "file",
        browser: { ...a, windowId: fileA.windowId },
      },
    ],
  ]);
  const files = {
    registerViewerEntryResolver: (resolve: Function) => {
      viewerEntry = resolve;
    },
    resolveEntry: (token: string) => {
      const row = entries.get(token);
      if (!row) throw new Error("TOKEN_EXPIRED");
      desktop.requireWindow(row.browser.windowId, "files");
      return row;
    },
  } as unknown as FileController;
  const trace: {
    action: string;
    serverId: string;
    generation: number;
    viewerId?: string;
    readGeneration?: number;
    path?: string;
  }[] = [];
  const specifications = new Map<string, { path: string; textIdentity?: string }>();
  let delayed = false,
    deliver: ((frame: unknown) => void) | null = null;
  const gateway = {
    epoch: crypto.randomUUID(),
    request: async (request: {
      action: string;
      serverId: string;
      generation: number;
      viewerId: string;
      readGeneration: number;
      sequence: number;
      path: string;
      kind?: string;
      expectedFile?: { identity: string };
    }) => {
      trace.push(request);
      if (request.action === "file:properties")
        return {
          path: request.path,
          type: "file",
          size: fileSize,
          mtime: 1,
          mode: 0o644,
          uid: 0,
          gid: 0,
          device: "2",
          inode: "1",
          links: 1,
          listedAt: new Date().toISOString(),
        };
      if (request.action === "viewer:open")
        specifications.set(request.viewerId, {
          path: request.path,
          ...(request.kind === "text" && request.expectedFile ? { textIdentity: request.expectedFile.identity } : {}),
        });
      if (request.action === "viewer:next") {
        if (delayed)
          return new Promise((resolve) => {
            deliver = resolve;
          });
        const metadata = {
          ...specifications.get(request.viewerId)!,
          size: fileSize,
          mtime: 1,
          readAt: request.sequence === 0 ? null : new Date().toISOString(),
        };
        return {
          viewerId: request.viewerId,
          readGeneration: request.readGeneration,
          sequence: request.sequence,
          ...(request.sequence === 0
            ? { status: "chunk", bytes: Uint8Array.from([65]), metadata }
            : { status: "end", metadata }),
        };
      }
      return undefined;
    },
  } as unknown as EngineGateway;
  let viewerEntry: Function;
  const controller = new ViewerController(files, connections, desktop, gateway);
  const open = async (entryToken = entryA, kind: ViewerKind = "text") => {
    const window = (await controller.handle("viewer:open", {
      entryToken,
      kind,
    })) as WindowModel;
    return {
      window,
      descriptor: (await controller.handle(
        "viewer:get",
        window.windowId,
      )) as ViewerDescriptor,
    };
  };
  return {
    controller,
    resolveAction: (token: string, action: string) =>
      viewerEntry(token, action),
    desktop,
    gateway,
    trace,
    a,
    b,
    entryA,
    entryB,
    other,
    fileA,
    open,
    entries,
    disconnect: () => {
      connected = false;
    },
    delay: () => {
      delayed = true;
    },
    deliver: (frame: unknown) => {
      if (!deliver) throw new Error("No pending frame");
      deliver(frame);
    },
  };
}
describe("main-owned viewer capabilities", () => {
  it("tracks explicit editing metadata for close/quit and refuses stale, image and incomplete targets", async () => {
    const f = fixture(),
      { window, descriptor: d } = await f.open(),
      next = (sequence: number) =>
        f.controller.handle("viewer:next", {
          token: d.viewerToken,
          readGeneration: 1,
          sequence,
        });
    expect(f.controller.windowForToken(d.viewerToken)).toBe(window.windowId);
    expect(() => f.controller.editTarget(d.viewerToken, 1)).toThrow(
      "TOKEN_EXPIRED",
    );
    await expect(
      f.controller.handle("viewer:setEditing", {
        token: d.viewerToken,
        readGeneration: 1,
        active: true,
      }),
    ).rejects.toThrow("TOKEN_EXPIRED");
    await next(0);
    await next(1);
    await f.controller.handle("viewer:setEditing", {
      token: d.viewerToken,
      readGeneration: 1,
      active: true,
    });
    f.controller.interruptReads();
    expect(f.controller.editingCount).toBe(1);
    expect(f.controller.editingCountFor(f.a)).toBe(1);
    expect(f.controller.hasProfileDraft(f.a.serverId)).toBe(true);
    expect(f.controller.hasProfileDraft(crypto.randomUUID())).toBe(false);
    expect(f.controller.editingCountFor(f.b)).toBe(0);
    expect(f.controller.editingCountFor({ ...f.a, generation: 2 })).toBe(0);
    expect(f.controller.isEditingWindow(window.windowId)).toBe(true);
    expect(f.controller.editTarget(d.viewerToken, 1).path).toBe(
      "/home/config.txt",
    );
    await expect(
      f.controller.handle("viewer:reread", d.viewerToken),
    ).rejects.toThrow("TEXT_UNSAVED");
    expect(() => f.controller.editTarget(d.viewerToken, 2)).toThrow(
      "TOKEN_EXPIRED",
    );
    await f.controller.handle("viewer:setEditing", {
      token: d.viewerToken,
      readGeneration: 1,
      active: false,
    });
    expect(f.controller.editingCount).toBe(0);
    f.controller.discardEditing(window.windowId);
    f.controller.interruptRenderer();
    await f.controller.closeWindow(window.windowId);
    expect(() => f.controller.discardEditing(f.fileA.windowId)).toThrow();
  });
  it("reads to complete, retains read time on interruption and permits only previous-sequence replay", async () => {
    const f = fixture(),
      { window, descriptor: d } = await f.open(),
      next = (sequence: number) =>
        f.controller.handle("viewer:next", {
          token: d.viewerToken,
          readGeneration: 1,
          sequence,
        });
    await expect(next(2)).rejects.toThrow("INPUT_INVALID");
    await expect(next(0)).resolves.toMatchObject({ status: "chunk" });
    await expect(next(0)).resolves.toMatchObject({ status: "chunk" });
    await expect(next(1)).resolves.toMatchObject({ status: "end" });
    const complete = (await f.controller.handle(
      "viewer:get",
      window.windowId,
    )) as ViewerDescriptor;
    expect(complete).toMatchObject({ readState: "complete", nextSequence: 2 });
    expect(complete.lastReadAt).not.toBeNull();
    f.controller.interruptRenderer();
    expect(
      await f.controller.handle("viewer:get", window.windowId),
    ).toMatchObject({ readState: "complete", lastReadAt: complete.lastReadAt });
    await f.controller.closeWindow(window.windowId);
    await expect(next(1)).rejects.toThrow("TOKEN_EXPIRED");
  });
  it("bounds probes, releases idempotently and refuses probe tokens for window-only operations", async () => {
    const f = fixture(),
      probes = [];
    for (let i = 0; i < 6; i++)
      probes.push(
        (await f.controller.handle("viewer:probe", f.entryA)) as {
          probeToken: string;
        },
      );
    await expect(f.controller.handle("viewer:probe", f.entryA)).rejects.toThrow(
      "VIEW_LIMIT",
    );
    const token = probes[0]!.probeToken;
    await expect(f.controller.handle("viewer:reread", token)).rejects.toThrow(
      "INPUT_INVALID",
    );
    await expect(
      f.controller.handle("viewer:stopRead", { token, readGeneration: 1 }),
    ).rejects.toThrow("INPUT_INVALID");
    await f.controller.handle("viewer:releaseProbe", token);
    await f.controller.handle("viewer:releaseProbe", token);
    await expect(
      f.controller.handle("viewer:probe", f.entryA),
    ).resolves.toHaveProperty("probeToken");
    const value = await f.open();
    await expect(
      f.controller.handle("viewer:releaseProbe", value.descriptor.viewerToken),
    ).rejects.toThrow("INPUT_INVALID");
    f.controller.interruptRenderer();
    await expect(
      f.controller.handle("viewer:next", {
        token: probes[1]!.probeToken,
        readGeneration: 1,
        sequence: 0,
      }),
    ).rejects.toThrow("TOKEN_EXPIRED");
  });
  it("rejects directories, rolls failed opens back and frees both probe/window slots", async () => {
    const f = fixture();
    f.entries.get(f.other)!.type = "directory";
    await expect(f.open(f.other)).rejects.toThrow("PATH_UNSUPPORTED");
    const original = f.gateway.request.bind(f.gateway),
      mock = vi
        .spyOn(f.gateway, "request")
        .mockImplementation(async (request) => {
          if (request.action === "viewer:open")
            throw new Error("SFTP_UNAVAILABLE");
          return original(request);
        });
    await expect(f.open()).rejects.toThrow("SFTP_UNAVAILABLE");
    expect(
      (
        f.desktop.handle(
          "desktop:getWindowSnapshot",
          undefined,
        ) as WindowModel[]
      ).filter((row) => row.kind === "text"),
    ).toHaveLength(0);
    await expect(f.controller.handle("viewer:probe", f.entryA)).rejects.toThrow(
      "SFTP_UNAVAILABLE",
    );
    mock.mockRestore();
    await expect(f.open()).resolves.toHaveProperty("descriptor");
  });
  it("serializes reads, discards frames from closed resources and never advances waiting frames", async () => {
    const f = fixture(),
      { window, descriptor: d } = await f.open();
    f.delay();
    const call = () =>
        f.controller.handle("viewer:next", {
          token: d.viewerToken,
          readGeneration: 1,
          sequence: 0,
        }),
      pending = call();
    await expect(call()).rejects.toThrow("REQUEST_BUSY");
    f.deliver({
      viewerId: d.viewerId,
      readGeneration: 1,
      sequence: 0,
      status: "waiting",
      phase: "reading",
    });
    await expect(pending).resolves.toMatchObject({ status: "waiting" });
    expect(
      await f.controller.handle("viewer:get", window.windowId),
    ).toMatchObject({ nextSequence: 0 });
    const late = call(),
      rejected = expect(late).rejects.toThrow("REQUEST_CANCELLED");
    await f.controller.closeWindow(window.windowId);
    f.deliver({
      viewerId: d.viewerId,
      readGeneration: 1,
      sequence: 0,
      status: "waiting",
      phase: "reading",
    });
    await rejected;
  });
  it("rejects mismatched remote frame identity, records failure and requires explicit reread", async () => {
    const f = fixture(),
      { window, descriptor: d } = await f.open(),
      original = f.gateway.request.bind(f.gateway);
    vi.spyOn(f.gateway, "request").mockImplementation(async (request) =>
      request.action === "viewer:next"
        ? {
            viewerId: crypto.randomUUID(),
            readGeneration: 1,
            sequence: 0,
            status: "waiting",
            phase: "reading",
          }
        : original(request),
    );
    const next = () =>
      f.controller.handle("viewer:next", {
        token: d.viewerToken,
        readGeneration: 1,
        sequence: 0,
      });
    await expect(next()).rejects.toThrow("INPUT_INVALID");
    await expect(next()).rejects.toThrow("INPUT_INVALID");
    expect(
      await f.controller.handle("viewer:get", window.windowId),
    ).toMatchObject({ readState: "failed", errorCode: "INPUT_INVALID" });
    await expect(
      f.controller.handle("viewer:reread", d.viewerToken),
    ).resolves.toMatchObject({ readGeneration: 2, errorCode: null });
  });
  it("stops only the current read generation, preserves interrupted metadata and cleans failed rereads", async () => {
    const f = fixture(),
      { window, descriptor: d } = await f.open();
    await f.controller.handle("viewer:stopRead", {
      token: crypto.randomUUID(),
      readGeneration: 1,
    });
    await f.controller.handle("viewer:stopRead", {
      token: d.viewerToken,
      readGeneration: 2,
    });
    expect(
      await f.controller.handle("viewer:get", window.windowId),
    ).toMatchObject({ readState: "pending" });
    await f.controller.handle("viewer:stopRead", {
      token: d.viewerToken,
      readGeneration: 1,
    });
    await expect(
      f.controller.handle("viewer:next", {
        token: d.viewerToken,
        readGeneration: 1,
        sequence: 0,
      }),
    ).rejects.toThrow("REQUEST_CANCELLED");
    const original = f.gateway.request.bind(f.gateway);
    vi.spyOn(f.gateway, "request").mockImplementation(async (request) => {
      if (request.action === "viewer:open")
        throw new Error("opaque transport error");
      return original(request);
    });
    await expect(
      f.controller.handle("viewer:reread", d.viewerToken),
    ).rejects.toThrow("opaque transport error");
    expect(
      await f.controller.handle("viewer:get", window.windowId),
    ).toMatchObject({ readState: "failed", errorCode: "INTERNAL_ERROR" });
    await expect(f.controller.handle("unknown", undefined)).rejects.toThrow(
      "INPUT_INVALID",
    );
  });
  it("deduplicates only matching server, generation, canonical path and kind", async () => {
    const f = fixture();
    const first = await f.open();
    const repeated = await f.open();
    const second = await f.open(f.entryB);
    const image = await f.open(f.entryA, "image");
    expect(repeated.window.windowId).toBe(first.window.windowId);
    expect(second.window.windowId).not.toBe(first.window.windowId);
    expect(image.window.windowId).not.toBe(first.window.windowId);
    expect(first.window.serverId).toBe(f.a.serverId);
    expect(second.window.sessionGeneration).toBe(2);
    expect(f.trace.filter((row) => row.action === "viewer:open")).toHaveLength(
      3,
    );
  });
  it("refuses session tokens as viewer or entry capabilities and does not reassign a token kind", async () => {
    const f = fixture();
    const value = await f.open();
    expect(() =>
      f.desktop.handle("desktop:registerWindow", {
        kind: "image",
        resourceToken: value.descriptor.viewerToken,
      }),
    ).toThrow("TOKEN_EXPIRED");
    expect(() =>
      f.desktop.handle("desktop:registerWindow", {
        kind: "text",
        resourceToken: f.a.sessionToken,
      }),
    ).toThrow("TOKEN_EXPIRED");
    await expect(
      f.controller.handle("viewer:open", {
        entryToken: f.a.sessionToken,
        kind: "text",
      }),
    ).rejects.toThrow("TOKEN_EXPIRED");
    await expect(
      f.controller.handle("viewer:get", f.fileA.windowId),
    ).rejects.toThrow("TOKEN_EXPIRED");
  });
  it("keeps a standalone viewer after explorer close and removes only owned probes", async () => {
    const f = fixture();
    const value = await f.open();
    const probe = (await f.controller.handle("viewer:probe", f.entryA)) as {
      probeToken: string;
    };
    await f.controller.closeWindow(f.fileA.windowId);
    f.desktop.handle("desktop:closeWindow", f.fileA.windowId);
    expect(
      (
        (await f.controller.handle(
          "viewer:get",
          value.window.windowId,
        )) as ViewerDescriptor
      ).viewerToken,
    ).toBe(value.descriptor.viewerToken);
    await expect(
      f.controller.handle("viewer:next", {
        token: probe.probeToken,
        readGeneration: 1,
        sequence: 0,
      }),
    ).rejects.toThrow("TOKEN_EXPIRED");
    const reread = (await f.controller.handle(
      "viewer:reread",
      value.descriptor.viewerToken,
    )) as ViewerDescriptor;
    expect(reread.readGeneration).toBe(2);
  });
  it("discards a late old read response after explicit reread and keeps the new generation pending", async () => {
    const f = fixture();
    const value = await f.open();
    f.delay();
    const waiting = f.controller.handle("viewer:next", {
      token: value.descriptor.viewerToken,
      readGeneration: 1,
      sequence: 0,
    });
    const rejected = expect(waiting).rejects.toThrow("REQUEST_CANCELLED");
    const reread = (await f.controller.handle(
      "viewer:reread",
      value.descriptor.viewerToken,
    )) as ViewerDescriptor;
    f.deliver({
      status: "chunk",
      viewerId: value.descriptor.viewerId,
      readGeneration: 1,
      sequence: 0,
      bytes: Uint8Array.from([65]),
      metadata: { path: "/home/config.txt", size: 1, mtime: 1, readAt: null },
    });
    await rejected;
    const current = (await f.controller.handle(
      "viewer:get",
      value.window.windowId,
    )) as ViewerDescriptor;
    expect(current.readGeneration).toBe(reread.readGeneration);
    expect(current.nextSequence).toBe(0);
    expect(current.readState).toBe("pending");
  });
  it("enforces four viewers without evicting existing windows and binds backend epoch", async () => {
    const f = fixture();
    const first = await f.open();
    await f.open(f.entryA, "image");
    await f.open(f.entryB);
    await f.open(f.entryB, "image");
    await expect(f.open(f.other)).rejects.toThrow("WINDOW_LIMIT");
    (f.gateway as unknown as { epoch: string }).epoch = crypto.randomUUID();
    await expect(
      f.controller.handle("viewer:next", {
        token: first.descriptor.viewerToken,
        readGeneration: 1,
        sequence: 0,
      }),
    ).rejects.toThrow("TOKEN_EXPIRED");
    expect(
      (
        f.desktop.handle(
          "desktop:getWindowSnapshot",
          undefined,
        ) as WindowModel[]
      ).filter((row) => ["text", "image"].includes(row.kind)),
    ).toHaveLength(4);
  });
  it("preserves cached metadata while refusing reread after disconnect or renderer interruption", async () => {
    const f = fixture();
    const value = await f.open();
    f.controller.interruptRenderer();
    expect(
      (
        (await f.controller.handle(
          "viewer:get",
          value.window.windowId,
        )) as ViewerDescriptor
      ).readState,
    ).toBe("interrupted");
    f.disconnect();
    await expect(
      f.controller.handle("viewer:reread", value.descriptor.viewerToken),
    ).rejects.toThrow("TOKEN_EXPIRED");
  });
  it("keeps the preview readable without command metadata but cannot mint a late grant", async () => {
    const f = fixture();
    const request = f.gateway.request.bind(f.gateway);
    let supported = false;
    vi.spyOn(f.gateway, "request").mockImplementation(async (req) => {
      if (req.action === "file:properties" && !supported)
        throw new Error("COMMAND_UNAVAILABLE");
      return request(req);
    });
    const { descriptor: d } = await f.open(f.entryA, "archive");
    await f.controller.handle("viewer:next", {
      token: d.viewerToken,
      readGeneration: 1,
      sequence: 0,
    });
    supported = true;
    await expect(
      f.controller.handle("viewer:readArchiveMember", {
        token: d.viewerToken,
        readGeneration: 1,
      }),
    ).rejects.toThrow("COMMAND_UNAVAILABLE");
    await expect(
      f.controller.handle("viewer:actionEntry", d.viewerToken),
    ).rejects.toThrow("TOKEN_EXPIRED");
  });
  it("binds every archive member read to the listed archive, even after an interrupted partial index", async () => {
    const f = fixture();
    let inode = "1";
    const request = f.gateway.request.bind(f.gateway);
    vi.spyOn(f.gateway, "request").mockImplementation(async (req) => {
      const result = await request(req);
      return req.action === "file:properties"
        ? { ...(result as object), inode }
        : result;
    });
    const { descriptor: d } = await f.open(f.entryA, "archive");
    const token = d.viewerToken;
    const member = (readGeneration: number) =>
      f.controller.handle("viewer:readArchiveMember", {
        token,
        readGeneration,
      });
    const next = (readGeneration: number) =>
      f.controller.handle("viewer:next", {
        token,
        readGeneration,
        sequence: 0,
      });
    await next(1);
    const original = (await f.controller.handle(
      "viewer:actionEntry",
      token,
    )) as string;
    await f.controller.handle("viewer:stopRead", { token, readGeneration: 1 });
    await expect(member(1)).resolves.toMatchObject({ readGeneration: 2 });
    await expect(member(1)).rejects.toThrow("TOKEN_EXPIRED");
    await next(2);
    inode = "2";
    await expect(member(2)).rejects.toThrow("SOURCE_CHANGED");
    await expect(
      f.controller.handle("viewer:actionEntry", token),
    ).rejects.toThrow("TOKEN_EXPIRED");
    expect(() => f.resolveAction(original, "extract")).toThrow("TOKEN_EXPIRED");
    await expect(member(3)).rejects.toThrow("TOKEN_EXPIRED");
    await expect(
      f.controller.handle("viewer:reread", token),
    ).resolves.toMatchObject({ readGeneration: 4 });
    await next(4);
    const fresh = (await f.controller.handle(
      "viewer:actionEntry",
      token,
    )) as string;
    expect(f.resolveAction(fresh, "extract").viewerFile?.identity).toBe("2:2");
    const { descriptor: pdf } = await f.open(f.other, "pdf");
    await expect(
      f.controller.handle("viewer:readArchiveMember", {
        token: pdf.viewerToken,
        readGeneration: 1,
      }),
    ).rejects.toThrow("TOKEN_EXPIRED");
  });
  it("issues short-lived file actions from the viewer after the source row and Explorer are gone", async () => {
    const f = fixture(),
      { descriptor: d } = await f.open(f.entryA, "archive");
    const issue = () =>
      f.controller.handle(
        "viewer:actionEntry",
        d.viewerToken,
      ) as Promise<string>;
    await expect(issue()).rejects.toThrow("TOKEN_EXPIRED");
    await f.controller.handle("viewer:next", {
      token: d.viewerToken,
      readGeneration: 1,
      sequence: 0,
    });
    f.entries.delete(f.entryA);
    f.desktop.handle("desktop:closeWindow", f.fileA.windowId);
    const properties = {
      path: d.path,
      type: "file",
      size: 1,
      mtime: 1,
      mode: 0o644,
      uid: 0,
      gid: 0,
      inode: "1",
      device: "2",
      links: 1,
      listedAt: new Date().toISOString(),
    };
    const original = f.gateway.request.bind(f.gateway);
    vi.spyOn(f.gateway, "request").mockImplementation(async (req) =>
      req.action === "file:properties" ? properties : original(req),
    );
    properties.inode = "9";
    await expect(issue()).rejects.toThrow("SOURCE_CHANGED");
    properties.inode = "1";
    const token = await issue();
    expect(await issue()).toBe(token);
    expect(f.resolveAction(token, "download")).toMatchObject({
      rawName: "config.txt",
      path: "/home",
      viewerFile: { size: 1, mtime: 1, identity: "2:1" },
    });
    expect(f.resolveAction(token, "extract").browser.windowId).not.toBe(
      f.fileA.windowId,
    );
    properties.inode = "2";
    await expect(issue()).rejects.toThrow("SOURCE_CHANGED");
    properties.size = 10;
    await expect(issue()).rejects.toThrow("SOURCE_CHANGED");
    properties.size = 1;
    properties.inode = "1";
    await f.controller.handle("viewer:reread", d.viewerToken);
    expect(() => f.resolveAction(token, "download")).toThrow("TOKEN_EXPIRED");
  });
  it("restricts download grants to the owning connected window, operation, expiry and renderer lifetime", async () => {
    const f = fixture(),
      { window, descriptor: d } = await f.open(f.entryA, "pdf");
    await f.controller.handle("viewer:next", {
      token: d.viewerToken,
      readGeneration: 1,
      sequence: 0,
    });
    const original = f.gateway.request.bind(f.gateway);
    vi.spyOn(f.gateway, "request").mockImplementation(async (req) =>
      req.action === "file:properties"
        ? {
            path: d.path,
            type: "file",
            size: 1,
            mtime: 1,
            mode: 0,
            uid: 1,
            gid: 1,
            inode: "1",
            device: "2",
            links: 1,
            listedAt: new Date().toISOString(),
          }
        : original(req),
    );
    const issue = () =>
      f.controller.handle(
        "viewer:actionEntry",
        d.viewerToken,
      ) as Promise<string>;
    const token = await issue();
    expect(() => f.resolveAction(token, "extract")).toThrow("TOKEN_EXPIRED");
    const clock = vi
      .spyOn(performance, "now")
      .mockReturnValue(performance.now() + 120001);
    expect(() => f.resolveAction(token, "download")).toThrow("TOKEN_EXPIRED");
    const fresh = await issue();
    clock.mockRestore();
    f.controller.interruptRenderer();
    expect(() => f.resolveAction(fresh, "download")).toThrow("TOKEN_EXPIRED");
    const renewed = await issue();
    f.disconnect();
    expect(() => f.resolveAction(renewed, "download")).toThrow("TOKEN_EXPIRED");
    await f.controller.closeWindow(window.windowId);
    await expect(issue()).rejects.toThrow("TOKEN_EXPIRED");
  });
  it("advances exactly one completed log page and preserves metadata across independent full-document opens", async () => {
    const f = fixture(LOG_PAGE_BYTES + 3),
      { descriptor: d } = await f.open(f.entryA, "log");
    const page = (n: number) =>
      f.controller.handle("viewer:nextLogPage", {
        token: d.viewerToken,
        readGeneration: n,
      });
    const complete = async (n: number) => {
      for (const sequence of [0, 1])
        await f.controller.handle("viewer:next", {
          token: d.viewerToken,
          readGeneration: n,
          sequence,
        });
    };
    await expect(page(1)).rejects.toThrow("TOKEN_EXPIRED");
    await expect(
      f.controller.handle("viewer:openEditableText", d.viewerToken),
    ).rejects.toThrow("TOKEN_EXPIRED");
    await complete(1);
    f.entries.delete(f.entryA);
    const editor = (await f.controller.handle(
      "viewer:openEditableText",
      d.viewerToken,
    )) as WindowModel;
    expect(editor.kind).toBe("text");
    await expect(page(2)).rejects.toThrow("TOKEN_EXPIRED");
    await expect(page(1)).resolves.toMatchObject({
      offset: LOG_PAGE_BYTES,
      readGeneration: 2,
    });
    expect(f.trace.findLast((r) => r.action === "viewer:open")).toMatchObject({
      range: { offset: LOG_PAGE_BYTES, mtime: 1, size: LOG_PAGE_BYTES + 3 },
    });
    await complete(2);
    await expect(page(2)).rejects.toThrow("TOKEN_EXPIRED");
    await expect(
      f.controller.handle("viewer:reread", d.viewerToken),
    ).resolves.toMatchObject({ offset: 0, readGeneration: 3 });
    const large = fixture(LOG_PAGE_BYTES * 9),
      { descriptor: l } = await large.open(large.entryA, "log");
    for (const sequence of [0, 1])
      await large.controller.handle("viewer:next", {
        token: l.viewerToken,
        readGeneration: 1,
        sequence,
      });
    await expect(
      large.controller.handle("viewer:openEditableText", l.viewerToken),
    ).rejects.toThrow("VIEW_LIMIT");
  });
});

it.each(["initial lookup", "worker lookup"])("keeps text read-only after %s failure and restores editing after verified reread", async (failure) => {
  const f = fixture();
  let unavailable = true;
  const original = f.gateway.request.bind(f.gateway);
  vi.spyOn(f.gateway, "request").mockImplementation(async (request) => {
    if (unavailable && failure === "initial lookup" && request.action === "file:properties")
      throw new Error("COMMAND_UNAVAILABLE");
    const value = await original(request);
    if (unavailable && failure === "worker lookup" && request.action === "viewer:next") {
      const frame = value as { metadata: { textIdentity?: string } };
      delete frame.metadata.textIdentity;
    }
    return value;
  });
  const { descriptor } = await f.open();
  const token = descriptor.viewerToken;
  const finishRead = async (readGeneration: number) => {
    for (const sequence of [0, 1])
      await f.controller.handle("viewer:next", { token, readGeneration, sequence });
  };
  const edit = (readGeneration: number) =>
    f.controller.handle("viewer:setEditing", { token, readGeneration, active: true });
  await finishRead(1);
  await expect(edit(1)).rejects.toThrow("TEXT_IDENTITY_UNAVAILABLE");
  expect(f.controller.editingCount).toBe(0);
  expect(() => f.controller.editTarget(token, 1)).toThrow();
  unavailable = false;
  await f.controller.handle("viewer:reread", token);
  await finishRead(2);
  await expect(edit(1)).rejects.toThrow("TOKEN_EXPIRED");
  await edit(2);
  expect(f.controller.editTarget(token, 2).openedFile?.identity).toBe("2:1");
  f.controller.interruptRenderer();
  expect(f.controller.editingCount).toBe(0);
});
