import { posix } from "node:path";
import { quotePath } from "./metadata/ubuntu-commands";
import { runCommand, type CommandAccess } from "./metadata/command-runner";

// Use the kernel ACL interface on pinned descriptors. A mode's group bits may
// be an ACL mask; the absence of an ACL must be proven on a known filesystem.
export const POSIX_ACCESS_CHECK = String.raw`
import errno, os, stat, subprocess, sys
DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
TRAVERSE = getattr(os, "O_PATH", os.O_RDONLY) | os.O_DIRECTORY | os.O_NOFOLLOW
def directory(path):
    # Parent capabilities need search permission. Actual directory objects
    # that must be enumerated or modified are opened separately.
    fd = os.open("/", TRAVERSE)
    try:
        for part in path.split("/"):
            if part:
                child = os.open(part, TRAVERSE, dir_fd=fd)
                os.close(fd)
                fd = child
        return fd
    except BaseException:
        os.close(fd)
        raise
verified_devices = set()
def simple_acl(fd, directory=False):
    if sys.platform != "linux" or not hasattr(os, "getxattr"):
        raise ValueError("ACCESS_POLICY_UNSUPPORTED")
    device = os.fstat(fd).st_dev
    if device not in verified_devices:
        try:
            fs = subprocess.run(["/usr/bin/stat", "-L", "-f", "--format=%t", "--", "/proc/self/fd/" + str(fd)],
                                pass_fds=(fd,), capture_output=True, check=True, timeout=3)
        except (OSError, subprocess.SubprocessError):
            raise ValueError("ACCESS_POLICY_UNSUPPORTED")
        if fs.stdout.strip() not in (b"ef53", b"58465342", b"9123683e", b"1021994"):
            raise ValueError("ACCESS_POLICY_UNSUPPORTED")
        verified_devices.add(device)
    names = ["system.posix_acl_access"]
    if directory: names.append("system.posix_acl_default")
    # fgetxattr rejects O_PATH descriptors. The kernel's proc magic link
    # follows the held directory itself, even if its pathname has changed.
    subject = "/proc/self/fd/" + str(fd) if directory else fd
    for name in names:
        try:
            os.getxattr(subject, name)
        except OSError as e:
            if e.errno == errno.ENODATA: continue
        raise ValueError("ACCESS_POLICY_UNSUPPORTED")
`;

const TEXT_ACCESS =
  POSIX_ACCESS_CHECK +
  String.raw`
op, path, expected, staged, expected_stage, attributes = sys.argv[1:]
FILE = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
def identity(st):
    return "%d:%d" % (st.st_dev, st.st_ino)
def stamp(parent, entry):
    return identity(os.fstat(parent)) + ":" + identity(os.fstat(entry))
def inspect():
    parent = directory(os.path.dirname(path))
    simple_acl(parent, True)
    source = os.open(os.path.basename(path), FILE, dir_fd=parent)
    props = os.fstat(source)
    if not stat.S_ISREG(props.st_mode) or props.st_mode & 0o7000:
        raise ValueError("ACCESS_POLICY_UNSUPPORTED")
    simple_acl(source)
    source_id = stamp(parent, source)
    if expected != "-" and source_id != expected: raise ValueError("SOURCE_CHANGED")
    if op == "source": return source_id
    stage = os.open(os.path.basename(staged), FILE, dir_fd=parent)
    temp = os.fstat(stage)
    stage_id = stamp(parent, stage)
    if expected_stage != "-" and stage_id != expected_stage: raise ValueError("SOURCE_CHANGED")
    if not stat.S_ISREG(temp.st_mode) or temp.st_nlink != 1 or stage_id == source_id:
        raise ValueError("ACCESS_POLICY_UNSUPPORTED")
    simple_acl(stage)
    if op in ("stage", "permissions") and (temp.st_uid != os.geteuid() or stat.S_IMODE(temp.st_mode) != 0o600):
        raise ValueError("ACCESS_POLICY_UNSUPPORTED")
    if op == "permissions":
        wanted = tuple(map(int, attributes.split(":")))
        if wanted != (props.st_uid, props.st_gid, stat.S_IMODE(props.st_mode)):
            raise ValueError("SOURCE_CHANGED")
        if (temp.st_uid, temp.st_gid) != (props.st_uid, props.st_gid):
            os.fchown(stage, props.st_uid, props.st_gid)
        os.fchmod(stage, stat.S_IMODE(props.st_mode))
        simple_acl(stage)
    return stage_id
try:
    print(inspect())
except ValueError as error:
    print("SOURCE_CHANGED" if str(error) == "SOURCE_CHANGED" else "ACCESS_POLICY_UNSUPPORTED")
except Exception:
    print("ACCESS_POLICY_UNSUPPORTED")
`;

export type TextAccessCheck = {
  action: "source" | "stage" | "permissions" | "publish";
  path: string;
  sourceId?: string;
  tempPath?: string;
  tempId?: string;
  permissions?: { uid: number; gid: number; mode: number };
};
const actions = ["source", "stage", "permissions", "publish"];
const stampPattern = /^\d{1,20}:\d{1,20}:\d{1,20}:\d{1,20}$/u;

export function textAccessCommand(check: TextAccessCheck): string {
  const permissions = check.permissions;
  if (
    !actions.includes(check.action) ||
    (check.action === "permissions") !== (permissions !== undefined) ||
    (permissions !== undefined &&
      (![permissions.uid, permissions.gid, permissions.mode].every(
        (value) => Number.isSafeInteger(value) && value >= 0,
      ) ||
        permissions.mode > 0o777)) ||
    (check.sourceId !== undefined && !stampPattern.test(check.sourceId)) ||
    (check.tempId !== undefined && !stampPattern.test(check.tempId)) ||
    (check.action !== "source" &&
      (!check.tempPath ||
        posix.dirname(check.path) !== posix.dirname(check.tempPath)))
  )
    throw new Error("INPUT_INVALID");
  return [
    "/usr/bin/python3 -I -B -",
    check.action,
    quotePath(check.path),
    check.sourceId ?? "-",
    check.tempPath ? quotePath(check.tempPath) : "-",
    check.tempId ?? "-",
    permissions
      ? [permissions.uid, permissions.gid, permissions.mode].join(":")
      : "-",
    "<<'SSHOS_TEXT_ACCESS'\n" + TEXT_ACCESS + "\nSSHOS_TEXT_ACCESS",
  ].join(" ");
}
export async function inspectTextAccess(
  access: CommandAccess,
  check: TextAccessCheck,
): Promise<string> {
  const result = await runCommand(access, textAccessCommand(check), 128, 10000);
  if (result.code === 0 && !result.stderr && !result.truncated) {
    const stamp = result.bytes.toString("latin1").replace(/\n$/u, "");
    if (stampPattern.test(stamp)) return stamp;
    if (stamp === "SOURCE_CHANGED") throw new Error("SOURCE_CHANGED");
  }
  throw new Error("ACCESS_POLICY_UNSUPPORTED");
}
