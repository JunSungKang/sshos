import { execFileSync } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clipboardCommand } from "../../src/worker/remote-files/clipboard-operation";
import * as channel from "../../src/worker/remote-files/metadata/command-runner";
import {
  inspectTextAccess,
  textAccessCommand,
  type TextAccessCheck,
} from "../../src/worker/remote-files/posix-access";

const plain = { action: "source", path: "/home/file.txt" } as const;
const id = "1:2:3:4";
afterEach(() => vi.restoreAllMocks());
it("validates the check and the permission data before rendering SSH arguments", () => {
  for (const check of [
    { ...plain, action: "unexpected" as "stage" },
    { ...plain, tempId: "wrong" },
    { ...plain, sourceId: "wrong" },
    { ...plain, action: "permissions", tempPath: "/home/temp" },
    { ...plain, action: "publish" },
    { ...plain, action: "publish", tempPath: "/other/temp" },
    { ...plain, permissions: { uid: 1, gid: 2, mode: 0o600 } },
    {
      ...plain,
      action: "permissions",
      tempPath: "/home/temp",
      permissions: { uid: -1, gid: 2, mode: 0o600 },
    },
    {
      ...plain,
      action: "permissions",
      tempPath: "/home/temp",
      permissions: { uid: 1, gid: 2, mode: 0o7777 },
    },
  ] as TextAccessCheck[])
    expect(() => textAccessCommand(check)).toThrow("INPUT_INVALID");
});
it("requires a bounded successful acknowledgement and distinguishes a changed inode", async () => {
  const spy = vi.spyOn(channel, "runCommand");
  for (const [code, stderr, truncated, output, result] of [
    [0, false, false, id + "\n", id],
    [0, false, false, "SOURCE_CHANGED\n", "SOURCE_CHANGED"],
    [0, false, false, "not a stamp", "ACCESS_POLICY_UNSUPPORTED"],
    [1, false, false, id, "ACCESS_POLICY_UNSUPPORTED"],
    [0, true, false, id, "ACCESS_POLICY_UNSUPPORTED"],
    [0, false, true, id, "ACCESS_POLICY_UNSUPPORTED"],
  ] as const) {
    spy.mockResolvedValueOnce({
      code,
      stderr,
      truncated,
      bytes: Buffer.from(output),
    });
    const check = inspectTextAccess({} as channel.CommandAccess, plain);
    if (result === id) await expect(check).resolves.toBe(id);
    else await expect(check).rejects.toThrow(result);
  }
});

// Use real private files for the embedded programs. Model only Linux ACL/mount information
// on hosts whose native filesystem exposes a different access-control API.
const fixtureRunner = String.raw`
import errno,json,os,shlex,subprocess,sys,types
req=json.load(sys.stdin)
lines=req["command"].splitlines()
sys.argv=["-"] + shlex.split(lines[0])[4:-1]
policy=req["policy"]
sys.platform="linux"
subprocess.run=lambda *a, **kw: types.SimpleNamespace(stdout=b"ef53" if policy!="unknown-filesystem" else b"unknown")
def acl(fd,name):
    if isinstance(fd,str) and fd.startswith("/proc/self/fd/"): fd=int(fd.rsplit("/",1)[-1])
    if name=="system.posix_acl_default" and policy=="default-acl": return b"acl"
    if name=="system.posix_acl_access" and os.path.samestat(os.fstat(fd),os.stat(req["source"])) and policy=="access-acl": return b"acl"
    if policy=="unreadable": raise OSError(errno.EACCES,"denied")
    raise OSError(errno.ENODATA,"absent")
os.getxattr=acl
if policy=="search-only":
    actual_open=os.open
    native_path=getattr(os,"O_PATH",0)
    os.O_PATH=native_path or (1<<29)
    def guarded_open(path,flags,*args,**kwargs):
        if path in ("search-only", "write-search") and not (flags & os.O_PATH and flags & os.O_NOFOLLOW):
            raise PermissionError(errno.EACCES,"directory listing denied")
        return actual_open(path,flags if native_path else flags & ~os.O_PATH,*args,**kwargs)
    os.open=guarded_open
# macOS sandbox profiles can silently clear setgid on chmod. Model only
# the unavailable Linux metadata bit when the native readback lacks it.
class Metadata:
    def __init__(self, underlying, **values): self.underlying=underlying; self.__dict__.update(values)
    def __getattr__(self,name): return getattr(self.underlying,name)
if policy=="setgid-root":
    native_stat=os.stat
    def root_stat(path,*args,**kwargs):
        props=native_stat(path,*args,**kwargs)
        if path==os.path.basename(req["source"]) and "dir_fd" in kwargs:
            return Metadata(props,st_mode=props.st_mode | 0o2000)
        return props
    os.stat=root_stat
if policy in ("cross-device","setgid-child"):
    scan=os.scandir
    class Scan:
        def __init__(self,fd): self.items=scan(fd)
        def __enter__(self):
            result=[]
            for entry in self.items:
                props=entry.stat(follow_symlinks=False)
                if policy=="cross-device": props=Metadata(props,st_dev=props.st_dev+1)
                elif entry.name=="nested": props=Metadata(props,st_mode=props.st_mode | 0o2000)
                result.append(types.SimpleNamespace(name=entry.name,stat=lambda p=props,**kw:p))
            return result
        def __exit__(self,*args): self.items.close()
    os.scandir=Scan
exec(compile("\n".join(lines[1:-1]),"<sshos fixture>","exec"))
`;
function run(command: string, source: string, policy = "plain") {
  return execFileSync("/usr/bin/python3", ["-I", "-B", "-c", fixtureRunner], {
    encoding: "utf8",
    input: JSON.stringify({ command, source, policy }),
  }).trim();
}
const owned: string[] = [];
afterEach(async () => {
  for (const path of owned.splice(0))
    await rm(path, { recursive: true, force: true });
});
async function folder() {
  const tmp = await realpath(resolve(".local/tmp")),
    root = await realpath(process.cwd());
  expect(tmp.startsWith(root + sep)).toBe(true);
  const path = await mkdtemp(join(tmp, "acl-boundary-"));
  owned.push(path);
  return path;
}
describe.skipIf(process.platform === "win32")("embedded ACL checks", () => {
  it("binds text save to checked inodes, grants the original mode only after ACL checks, and refuses unverifiable data", async () => {
    const root = await folder(),
      path = join(root, "source"),
      tempPath = join(root, "stage");
    await writeFile(path, "ordinary", { mode: 0o640 });
    await writeFile(tempPath, "", { mode: 0o600 });
    const check = (input: TextAccessCheck, policy?: string) =>
      run(textAccessCommand(input), path, policy);
    const source: TextAccessCheck = { action: "source", path };
    for (const policy of [
      "default-acl",
      "access-acl",
      "unknown-filesystem",
      "unreadable",
    ])
      expect(check(source, policy)).toBe("ACCESS_POLICY_UNSUPPORTED");
    const sourceId = check(source);
    expect(sourceId).toMatch(/^\d+:\d+:\d+:\d+$/);
    expect(check({ ...source, sourceId: id })).toBe("SOURCE_CHANGED");
    const stage: TextAccessCheck = {
      action: "stage",
      path,
      tempPath,
      sourceId,
    };
    const tempId = check(stage);
    expect(tempId).not.toBe(sourceId);
    const props = await lstat(path);
    const permissions: TextAccessCheck = {
      ...stage,
      action: "permissions",
      tempId,
      permissions: { uid: props.uid, gid: props.gid, mode: props.mode & 0o777 },
    };
    expect(check({ ...permissions, tempId: id })).toBe("SOURCE_CHANGED");
    expect(
      check({
        ...permissions,
        permissions: { ...permissions.permissions!, mode: 0o644 },
      }),
    ).toBe("SOURCE_CHANGED");
    expect(check(permissions, "default-acl")).toBe("ACCESS_POLICY_UNSUPPORTED");
    expect((await lstat(tempPath)).mode & 0o777).toBe(0o600);
    expect(check(permissions)).toBe(tempId);
    expect((await lstat(tempPath)).mode & 0o777).toBe(0o640);
    expect(check({ ...stage, action: "publish", tempId })).toBe(tempId);
  });
  it("checks a named file beneath search-only ancestors and a write/search-only parent", async () => {
    const root = await folder();
    const ancestor = join(root, "search-only");
    const parent = join(ancestor, "write-search");
    await mkdir(parent, { recursive: true });
    const path = join(parent, "doc");
    const tempPath = join(parent, "stage");
    await writeFile(path, "hello", { mode: 0o640 });
    await writeFile(tempPath, "", { mode: 0o600 });
    const check = (input: TextAccessCheck) =>
      run(textAccessCommand(input), path, "search-only");
    const sourceId = check({ action: "source", path });
    expect(sourceId).toMatch(/^\d+:\d+:\d+:\d+$/);
    const stage = { action: "stage" as const, path, sourceId, tempPath };
    const tempId = check(stage);
    const stat = await lstat(path);
    expect(
      check({
        ...stage,
        action: "permissions",
        tempId,
        permissions: { uid: stat.uid, gid: stat.gid, mode: stat.mode & 0o777 },
      }),
    ).toBe(tempId);
    expect(check({ ...stage, action: "publish", tempId })).toBe(tempId);
    await symlink(ancestor, join(root, "link"));
    expect(
      check({
        action: "source",
        path: join(root, "link", "write-search", "doc"),
      }),
    ).toBe("ACCESS_POLICY_UNSUPPORTED");
  });
  it("verifies sticky bits throughout a directory copy and refuses unpreserved group-inheritance semantics", async () => {
    const root = await folder(),
      source = join(root, "source"),
      nested = join(source, "nested");
    await mkdir(nested, { recursive: true });
    await chmod(source, 0o1777);
    await chmod(nested, 0o1770);
    const copy = async (name: string, policy = "plain") => {
      const s = await lstat(source, { bigint: true });
      const spec = {
        operation: "copy" as const,
        type: "directory" as const,
        source,
        parent: root,
        destination: join(root, name),
      };
      return run(
        clipboardCommand(spec, {
          type: "directory",
          identity: s.dev + ":" + s.ino,
          size: Number(s.size),
          mtime: Number(s.mtimeNs / 1000000000n),
          mode:
            Number(s.mode & 0o7777n) | (policy === "setgid-root" ? 0o2000 : 0),
        }),
        source,
        policy,
      );
    };
    expect(await copy("out")).toBe("OK");
    expect((await lstat(join(root, "out"))).mode & 0o7777).toBe(0o1777);
    expect((await lstat(join(root, "out", "nested"))).mode & 0o7777).toBe(
      0o1770,
    );
    await chmod(nested, 0o2770);
    const nestedPolicy =
      (await lstat(nested)).mode & 0o2000 ? "plain" : "setgid-child";
    expect(await copy("partial", nestedPolicy)).toBe("PARTIAL");
    expect(
      await lstat(join(root, "partial", "nested")).catch(() => null),
    ).toBeNull();
    await chmod(source, 0o2770);
    const rootPolicy =
      (await lstat(source)).mode & 0o2000 ? "plain" : "setgid-root";
    expect(await copy("refused", rootPolicy)).toBe("ACCESS_POLICY_UNSUPPORTED");
    expect(await lstat(join(root, "refused")).catch(() => null)).toBeNull();
  });
  it("copies ordinary bytes and refuses ACL-bearing or cross-filesystem objects", async () => {
    const root = await folder(),
      source = join(root, "original");
    await mkdir(source);
    await writeFile(join(source, "a.txt"), "읽기");
    const s = await lstat(source, { bigint: true });
    const stat = {
      type: "directory" as const,
      identity: s.dev + ":" + s.ino,
      size: Number(s.size),
      mtime: Number(s.mtimeNs / 1000000000n),
      mode: Number(s.mode & 0o7777n),
    };
    for (const [policy, result] of [
      ["default-acl", "ACCESS_POLICY_UNSUPPORTED"],
      ["access-acl", "ACCESS_POLICY_UNSUPPORTED"],
      ["cross-device", "PARTIAL"],
      ["plain", "OK"],
    ]) {
      const dest = join(root, policy!);
      const command = clipboardCommand(
        {
          operation: "copy",
          type: "directory",
          source,
          parent: dirname(source),
          destination: dest,
        },
        stat,
      );
      expect(run(command, source, policy)).toBe(result);
      if (result === "OK")
        expect(await readFile(join(dest, "a.txt"), "utf8")).toBe("읽기");
      else
        expect(await lstat(join(dest, "a.txt")).catch(() => null)).toBeNull();
    }
  });
});
