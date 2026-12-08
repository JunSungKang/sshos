import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { RemoteClipboard } from "../../src/main/file-operations/clipboard";
import type { FileController } from "../../src/main/file-operations/files";
import * as commands from "../../src/worker/remote-files/metadata/command-runner";
import {
  copyOrMove,
  clipboardCommand,
} from "../../src/worker/remote-files/clipboard-operation";
import type { InitialStat, MutationSpec } from "../../src/shared/mutations";

const owned: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of owned.splice(0))
    await rm(dir, { recursive: true, force: true });
});

function fixture() {
  const windowId = randomUUID(),
    directoryToken = randomUUID(),
    entryToken = randomUUID();
  const owner = { windowId, serverId: randomUUID(), generation: 1 };
  const destination = { path: "/office", browser: { ...owner } };
  const revision: InitialStat = {
    identity: "1:2",
    type: "file",
    size: 2,
    mtime: 1,
    mode: 0o600,
  };
  const files = {
    resolveEntry: () => ({
      browser: owner,
      path: "/office",
      rawName: "일정.xlsx",
      type: "file",
    }),
    resolveDirectory: () => destination,
    handle: async () => ({
      path: "/office/일정.xlsx",
      type: "file",
      size: 2,
      mtime: 1,
      mode: 0o600,
      inode: "2",
      device: "1",
      uid: 1,
      gid: 1,
      links: 1,
      listedAt: new Date().toISOString(),
    }),
  } as unknown as FileController;
  const commit = vi.fn(async () => {}),
    prepare = vi.fn(async (spec: MutationSpec) => ({ spec, stat: revision }));
  const clipboard = new RemoteClipboard(files, prepare, commit);
  return {
    owner,
    destination,
    revision,
    commit,
    prepare,
    files,
    entryToken,
    clipboard,
    directoryToken,
    set: (mode: "copy" | "cut") =>
      clipboard.set({ windowId, entryTokens: [entryToken], mode }),
  };
}
it("names a same-folder duplicate, confirms once, and revalidates source identity", async () => {
  const f = fixture();
  await f.set("copy");
  f.prepare.mockRejectedValueOnce(new Error("NAME_CONFLICT"));
  const preview = await f.clipboard.preview(f.directoryToken);
  expect(preview.names).toEqual(["일정 (copy 2).xlsx"]);
  expect(f.commit).not.toHaveBeenCalled();
  await expect(f.clipboard.apply(preview.id)).resolves.toEqual({
    completed: 1,
    errorCode: null,
  });
  await expect(f.clipboard.apply(preview.id)).rejects.toThrow("TOKEN_EXPIRED");
  f.revision.identity = "1:3";
  await expect(f.clipboard.preview(f.directoryToken)).rejects.toThrow(
    "SOURCE_CHANGED",
  );
});
it("rejects a stale generation and preserves a failed move outcome", async () => {
  const f = fixture();
  await f.set("cut");
  await expect(f.clipboard.preview(f.directoryToken)).rejects.toThrow(
    "NAME_CONFLICT",
  );
  f.destination.path = "/out";
  f.destination.browser.generation++;
  await expect(f.clipboard.preview(f.directoryToken)).rejects.toThrow(
    "TOKEN_EXPIRED",
  );
  f.destination.browser.generation--;
  const p = await f.clipboard.preview(f.directoryToken);
  f.commit.mockRejectedValueOnce(new Error("RESULT_UNKNOWN"));
  await expect(f.clipboard.apply(p.id)).resolves.toEqual({
    completed: 0,
    errorCode: "RESULT_UNKNOWN",
  });
  await expect(f.clipboard.preview(f.directoryToken)).rejects.toThrow(
    "TOKEN_EXPIRED",
  );
});
it("rejects another window, duplicate sources and stale clipboard reads", async () => {
  const f = fixture();
  await expect(
    f.clipboard.set({
      windowId: randomUUID(),
      entryTokens: [f.entryToken],
      mode: "copy",
    }),
  ).rejects.toThrow("TOKEN_EXPIRED");
  await expect(
    f.clipboard.set({
      windowId: f.owner.windowId,
      entryTokens: [f.entryToken, f.entryToken],
      mode: "copy",
    }),
  ).rejects.toThrow("TOKEN_EXPIRED");
  const earlier = f.set("copy"),
    newer = f.set("cut");
  await expect(earlier).rejects.toThrow("REQUEST_CANCELLED");
  await newer;
  f.destination.path = "/remote";
  f.prepare.mockImplementationOnce(async (spec) => {
    await f.set("copy");
    return { spec, stat: f.revision };
  });
  await expect(f.clipboard.preview(f.directoryToken)).rejects.toThrow(
    "TOKEN_EXPIRED",
  );
});
it("refuses copying directories inside themselves, foreign servers, and occupied names", async () => {
  const f = fixture(),
    entry = f.files.resolveEntry(f.entryToken);
  const read = vi
    .spyOn(f.files, "resolveEntry")
    .mockReturnValue({ ...entry, type: "directory" });
  f.revision.type = "directory";
  await f.set("copy");
  f.destination.path = "/office/일정.xlsx/child";
  await expect(f.clipboard.preview(f.directoryToken)).rejects.toThrow(
    "PATH_UNSUPPORTED",
  );
  f.destination.path = "/archive";
  f.destination.browser.serverId = randomUUID();
  await expect(f.clipboard.preview(f.directoryToken)).rejects.toThrow(
    "TOKEN_EXPIRED",
  );
  f.destination.browser.serverId = f.owner.serverId;
  f.prepare.mockRejectedValueOnce(new Error("NAME_CONFLICT"));
  await expect(f.clipboard.preview(f.directoryToken)).rejects.toThrow(
    "NAME_CONFLICT",
  );
  read.mockReturnValue({ ...entry, rawName: "daily.TAR.GZ" });
  f.revision.type = "file";
  f.destination.path = "/office";
  await f.set("copy");
  const p = await f.clipboard.preview(f.directoryToken);
  expect(p.names).toEqual(["daily (copy).TAR.GZ"]);
  vi.spyOn(performance, "now").mockReturnValue(1000000000);
  await expect(f.clipboard.apply(p.id)).rejects.toThrow("TOKEN_EXPIRED");
  f.prepare.mockRejectedValue(new Error("NAME_CONFLICT"));
  await expect(f.clipboard.preview(f.directoryToken)).rejects.toThrow(
    "NAME_CONFLICT",
  );
});
it("reports subprocess acknowledgements and distinguishes a partial copy from a lost reply", async () => {
  const spec: MutationSpec = {
    operation: "move",
    parent: "/office",
    source: "/office/a",
    destination: "/b",
    type: "file",
  };
  const stat: InitialStat = {
    type: "file",
    size: 1,
    mode: 0o600,
    mtime: 1,
    identity: "1:2",
  };
  const spy = vi.spyOn(commands, "runCommand");
  for (const [status, code, phase] of [
    ["OK", 0, "completed"],
    ["PARTIAL", 0, "partial"],
    ["PATH_UNSUPPORTED", 0, "failed"],
    ["ACCESS_POLICY_UNSUPPORTED", 0, "failed"],
    ["", null, "result_unknown"],
  ] as const) {
    spy.mockResolvedValueOnce({
      bytes: Buffer.from(status),
      code,
      truncated: false,
      stderr: false,
    });
    const result = await copyOrMove({} as commands.CommandAccess, spec, stat);
    expect(result.phase).toBe(phase);
    expect(result.sourceRemovalConfirmed).toBe(phase === "completed");
  }
  expect(() =>
    clipboardCommand(spec, { ...stat, identity: "invalid" }),
  ).toThrow("SOURCE_CHANGED");
});
it.skipIf(process.platform === "win32")(
  "copies real directory bytes with the Ubuntu helper and preserves an existing destination",
  async () => {
    const root = await realpath(process.cwd()),
      tmp = await realpath(resolve(".local/tmp"));
    expect(tmp.startsWith(root + sep)).toBe(true);
    const dir = await mkdtemp(join(tmp, "office-clipboard-"));
    owned.push(dir);
    const source = join(dir, "새 '폴더"),
      destination = join(dir, "new");
    await mkdir(source);
    await writeFile(join(source, "inside.txt"), "내용");
    const before = await lstat(source, { bigint: true });
    const stat: InitialStat = {
      identity: String(before.dev) + ":" + String(before.ino),
      type: "directory",
      size: Number(before.size),
      mtime: Number(before.mtimeNs / 1000000000n),
      mode: Number(before.mode & 0o7777n),
    };
    const spec: MutationSpec = {
      operation: "copy",
      source,
      destination,
      type: "directory",
      parent: dirname(source),
    };
    const run = (state: InitialStat) =>
      execFileSync("/bin/sh", ["-c", clipboardCommand(spec, state)], {
        encoding: "utf8",
      }).trim();
    expect(run({ ...stat, identity: "1:0" })).toBe("SOURCE_CHANGED");
    const outcome = run(stat);
    if (
      process.platform !== "linux" ||
      outcome === "ACCESS_POLICY_UNSUPPORTED"
    ) {
      expect(outcome).toBe("ACCESS_POLICY_UNSUPPORTED");
      expect(await lstat(destination).catch(() => null)).toBeNull();
      return;
    }
    expect(outcome).toBe("OK");
    expect(await readFile(join(destination, "inside.txt"), "utf8")).toBe(
      "내용",
    );
    expect(run(stat)).toBe("NAME_CONFLICT");
    expect(await readFile(join(source, "inside.txt"), "utf8")).toBe("내용");
  },
);
