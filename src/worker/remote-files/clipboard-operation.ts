import { POSIX_ACCESS_CHECK } from "./posix-access";
import { quotePath } from "./metadata/ubuntu-commands";
import { runCommand, type CommandAccess } from "./metadata/command-runner";
import type {
  InitialStat,
  MutationResult,
  MutationSpec,
} from "../../shared/mutations";

// Operate relative to pinned directories. O_EXCL, mkdir and RENAME_NOREPLACE
// claim the destination in one call, including when another client creates it.
const PROGRAM =
  POSIX_ACCESS_CHECK +
  String.raw`
import ctypes, errno, os, stat, sys
op, source, dest, identity, expected_size, expected_mtime, expected_mode = sys.argv[1:]
changed = False
count = 0
seen = set()
created_dirs = set()
def key(s): return (s.st_dev,s.st_ino)
def version(s): return (key(s),s.st_mode,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def verify_name(fd,name,parent):
    s=os.fstat(fd)
    if version(s)!=version(os.stat(name,dir_fd=parent,follow_symlinks=False)): raise ValueError("SOURCE_CHANGED")
    return key(s)
def finish_copy(fd, source):
    simple_acl(fd, stat.S_ISDIR(source.st_mode))
    target = os.fstat(fd)
    mode = source.st_mode & 0o777
    if (target.st_uid, target.st_gid) != (source.st_uid, source.st_gid):
        mode &= 0o700
    if stat.S_ISDIR(source.st_mode):
        mode |= source.st_mode & stat.S_ISVTX
    os.fchmod(fd, mode)
    if stat.S_IMODE(os.fstat(fd).st_mode) != mode:
        raise ValueError("ACCESS_POLICY_UNSUPPORTED")
def copy_at(sf, sn, df, dn, before):
    global changed, count
    count += 1
    if count > 100000: raise ValueError("FILE_LIMIT")
    if before.st_dev != top.st_dev: raise ValueError("PATH_UNSUPPORTED")
    is_dir = stat.S_ISDIR(before.st_mode)
    # Setgid directories define future group inheritance. Creating one with a
    # different group or losing its bit would change access to future files.
    if is_dir and before.st_mode & (stat.S_ISGID | stat.S_ISUID):
        raise ValueError("ACCESS_POLICY_UNSUPPORTED")
    if not is_dir and not stat.S_ISREG(before.st_mode): raise ValueError("PATH_UNSUPPORTED")
    flags = DIR if is_dir else os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
    fd = os.open(sn,flags,dir_fd=sf)
    try:
        if version(os.fstat(fd)) != version(before): raise ValueError("SOURCE_CHANGED")
        simple_acl(fd, is_dir)
        simple_acl(df, True)
        if is_dir:
            ident = key(before)
            if ident in seen or ident in created_dirs: raise ValueError("PATH_UNSUPPORTED")
            seen.add(ident)
            os.mkdir(dn,0o700,dir_fd=df)
            changed = True
            out = os.open(dn,DIR,dir_fd=df)
            try:
                simple_acl(out, True)
                created_dirs.add(key(os.fstat(out)))
                with os.scandir(fd) as entries:
                    for entry in entries:
                        copy_at(fd,entry.name,out,entry.name,entry.stat(follow_symlinks=False))
                finish_copy(out, before)
                created=verify_name(out,dn,df)
            finally: os.close(out)
        else:
            out = os.open(dn,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=df)
            changed = True
            try:
                simple_acl(out)
                total = 0
                while total < before.st_size:
                    block = os.read(fd,min(1048576,before.st_size-total))
                    if not block: raise ValueError("SOURCE_CHANGED")
                    view=memoryview(block)
                    while view:
                        written=os.write(out,view)
                        if written <= 0: raise OSError("write")
                        view=view[written:]
                    total += len(block)
                finish_copy(out, before)
                if os.fstat(out).st_size!=before.st_size: raise ValueError("SOURCE_CHANGED")
                created=verify_name(out,dn,df)
            finally: os.close(out)
        if version(os.fstat(fd)) != version(before): raise ValueError("SOURCE_CHANGED")
        return created
    finally: os.close(fd)
try:
    sf=directory(os.path.dirname(source)); df=directory(os.path.dirname(dest))
    sn=os.path.basename(source); dn=os.path.basename(dest)
    top=os.stat(sn,dir_fd=sf,follow_symlinks=False)
    if ("%d:%d"%key(top)!=identity or top.st_size!=int(expected_size) or top.st_mtime_ns//1000000000!=int(expected_mtime) or top.st_mode & 0o7777!=int(expected_mode)):
        raise ValueError("SOURCE_CHANGED")
    if op=="copy":
        result_key=copy_at(sf,sn,df,dn,top)
    else:
        rename=ctypes.CDLL(None,use_errno=True).renameat2
        if rename(sf,os.fsencode(sn),df,os.fsencode(dn),1):
            n=ctypes.get_errno()
            raise OSError(n,os.strerror(n))
        changed=True
        result_key=key(top)
    check=directory(os.path.dirname(dest))
    try:
        if key(os.fstat(check))!=key(os.fstat(df)) or key(os.stat(dn,dir_fd=check,follow_symlinks=False))!=result_key: raise ValueError("SOURCE_CHANGED")
    finally: os.close(check)
    print("OK")
except Exception as e:
    if changed: print("PARTIAL")
    elif isinstance(e,FileExistsError): print("NAME_CONFLICT")
    elif isinstance(e,ValueError) and str(e) in ("FILE_LIMIT","SOURCE_CHANGED","PATH_UNSUPPORTED","ACCESS_POLICY_UNSUPPORTED"): print(str(e))
    elif isinstance(e,OSError) and e.errno in (errno.EXDEV,errno.ENOSYS,errno.EOPNOTSUPP): print("NOREPLACE_UNSUPPORTED")
    else: print("COMMAND_FAILED")
`;
export function clipboardCommand(
  spec: MutationSpec,
  initial: InitialStat,
): string {
  const identity = initial.identity;
  if (!identity || !/^\d+:\d+$/u.test(identity))
    throw new Error("SOURCE_CHANGED");
  const args = [
    spec.operation,
    quotePath(spec.source!),
    quotePath(spec.destination!),
    identity,
    initial.size,
    initial.mtime,
    initial.mode,
  ].join(" ");
  return (
    "/usr/bin/python3 -I -B - " +
    args +
    " <<'SSHOS_COPY_MOVE'\n" +
    PROGRAM +
    "\nSSHOS_COPY_MOVE"
  );
}
export async function copyOrMove(
  access: CommandAccess,
  spec: MutationSpec,
  initial: InitialStat,
): Promise<MutationResult> {
  const command = clipboardCommand(spec, initial);
  const response = await runCommand(access, command, 1024, 120000);
  const status = response.bytes.toString("utf8").trim();
  const reliable =
    response.code === 0 && !response.stderr && !response.truncated;
  const ok = reliable && status === "OK";
  const failure =
    reliable &&
    [
      "NAME_CONFLICT",
      "SOURCE_CHANGED",
      "FILE_LIMIT",
      "ACCESS_POLICY_UNSUPPORTED",
      "PATH_UNSUPPORTED",
      "NOREPLACE_UNSUPPORTED",
      "COMMAND_FAILED",
    ].includes(status);
  return {
    phase: ok
      ? "completed"
      : failure
        ? "failed"
        : reliable && status === "PARTIAL"
          ? "partial"
          : "result_unknown",
    destinationCreated: ok,
    sourceRemovalConfirmed: ok && spec.operation === "move",
    errorCode: ok ? null : failure ? status : "RESULT_UNKNOWN",
    lastConfirmedPhase: ok ? "command_verified" : "prepared",
  };
}
