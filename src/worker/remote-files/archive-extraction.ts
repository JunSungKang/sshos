import type { InitialStat, MutationResult } from "../../shared/mutations";
import { quotePath } from "./metadata/ubuntu-commands";
import { runCommand, type CommandAccess } from "./metadata/command-runner";

export const ARCHIVE_PROBE_COMMAND =
  "/usr/bin/python3 -I -B -c 'import errno, gzip, os, signal, stat, tarfile, zlib'";

export const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;

// Fixed, single-use program on the authenticated server. The archive is opened
// once without following links. No shell, tar extraction API, or archive-supplied
// path is used to overwrite a file, set permissions or execute a program.
export const ARCHIVE_SCRIPT = String.raw`
import errno, gzip, os, signal, stat, sys, tarfile, zlib

MAX_BYTES = 512 * 1024 * 1024
MAX_ENTRIES = 10000
CHUNK = 64 * 1024
DIR = getattr(os, "O_PATH", os.O_RDONLY) | os.O_DIRECTORY | os.O_NOFOLLOW

class Refusal(Exception):
    pass

def refuse(code="ARCHIVE_INVALID"):
    raise Refusal(code)

def timeout(signum, frame):
    refuse("ARCHIVE_LIMIT")

def ident(st):
    return f"{st.st_dev}:{st.st_ino}"

def signature(st):
    return (ident(st), st.st_size, st.st_mtime_ns, st.st_ctime_ns, st.st_mode)

def directory(parent, parts):
    fd = os.dup(parent)
    try:
        for part in parts:
            next_fd = os.open(part, DIR, dir_fd=fd)
            os.close(fd)
            fd = next_fd
        return fd
    except BaseException:
        os.close(fd)
        raise

def parts_of(name):
    def invisible(char):
        n = ord(char)
        return n < 32 or n in (127, 0xfffd) or 0x202a <= n <= 0x202e or 0x2066 <= n <= 0x2069
    if name.startswith("/") or "\\" in name or any(invisible(c) for c in name):
        refuse()
    parts = [p for p in name.split("/") if p not in ("", ".")]
    if ".." in parts or not name or len(name.encode("utf-8", "strict")) > 4095 or len(parts) > 64:
        refuse()
    if any(len(os.fsencode(part)) > 255 for part in parts):
        refuse()
    return parts

def pax_fields(payload):
    # Extended records may override a path or size. Never reconstruct special
    # files, sparse mappings, owners, modes, xattrs or links from metadata.
    fields = {}
    offset = 0
    while offset < len(payload):
        space = payload.find(b" ", offset, offset + 8)
        raw_length = payload[offset:space]
        if space < 0 or not raw_length.isdigit():
            refuse()
        end = offset + int(raw_length)
        if end <= space + 2 or end > len(payload) or payload[end-1:end] != b"\n":
            refuse()
        key, separator, value = payload[space+1:end-1].partition(b"=")
        if not key or not separator or b"sparse" in key.lower() or key in (b"SCHILY.realsize", b"linkpath"):
            refuse()
        if key in (b"size", b"path"):
            if key in fields:
                refuse()
            if key == b"size" and (not value.isdigit() or len(value) > 12):
                refuse()
            fields[key] = int(value) if key == b"size" else value.decode("utf-8")
        offset = end
    return fields

class Reader:
    def __init__(self, stream):
        self.stream = stream
        self.total = 0

    def read(self, size):
        data = self.stream.read(size)
        self.total += len(data)
        if self.total > MAX_BYTES + 24 * 1024 * 1024:
            refuse("ARCHIVE_LIMIT")
        return data

    def exact(self, size):
        data = self.read(size)
        if len(data) != size:
            refuse()
        return data

    def padding(self, size):
        if any(self.exact((-size) % 512)):
            refuse()

class Output:
    def __init__(self, parent, name):
        self.parent = parent
        self.name = name
        self.created = False
        self.creating = False
        self.fd = None
        self.nodes = {}
        self.explicit = set()

    def start(self):
        if self.fd is None:
            try:
                self.creating = True
                os.mkdir(self.name, 0o700, dir_fd=self.parent)
            except FileExistsError:
                self.creating = False
                refuse("NAME_CONFLICT")
            except OSError as exc:
                if exc.errno in (errno.EPERM, errno.EACCES, errno.EROFS, errno.ENOSPC, errno.EDQUOT):
                    self.creating = False
                raise
            self.created = True
            self.creating = False
            self.fd = os.open(self.name, DIR, dir_fd=self.parent)

    def register(self, path, directory_entry):
        if len(self.nodes) >= MAX_ENTRIES:
            refuse("ARCHIVE_LIMIT")
        self.nodes[path] = directory_entry

    def member(self, parts, is_dir, size, reader):
        path = "/".join(parts)
        if path in self.explicit or (not parts and not is_dir):
            refuse()
        self.explicit.add(path)
        self.start()
        fd = os.dup(self.fd)
        try:
            for i, part in enumerate(parts if is_dir else parts[:-1]):
                key = "/".join(parts[:i+1])
                if key not in self.nodes:
                    self.register(key, True)
                    os.mkdir(part, 0o700, dir_fd=fd)
                elif not self.nodes[key]:
                    refuse()
                next_fd = os.open(part, DIR, dir_fd=fd)
                os.close(fd)
                fd = next_fd
            if not is_dir:
                if path in self.nodes:
                    refuse()
                self.register(path, False)
                flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
                with os.fdopen(os.open(parts[-1], flags, 0o600, dir_fd=fd), "wb") as out:
                    while size:
                        data = reader.exact(min(size, CHUNK))
                        out.write(data)
                        size -= len(data)
        finally:
            os.close(fd)

def unpack(reader, output):
    pending = {}
    expects_member = False
    total = 0
    headers = 0
    while True:
        header = reader.exact(512)
        if not any(header):
            if expects_member or any(reader.exact(512)):
                refuse()
            while True:
                block = reader.read(CHUNK)
                if not block:
                    break
                if any(block):
                    refuse()
            output.start()
            return
        headers += 1
        if headers > MAX_ENTRIES:
            refuse("ARCHIVE_LIMIT")
        # GNU/PAX base headers can split a UTF-8 character at byte 100.
        # Validate the definitive name in parts_of after processing its override.
        member = tarfile.TarInfo.frombuf(header, "utf-8", "surrogateescape")
        if member.size < 0:
            refuse()
        if member.type in (tarfile.XHDTYPE, tarfile.XGLTYPE, tarfile.GNUTYPE_LONGNAME):
            if member.size > CHUNK:
                refuse("ARCHIVE_LIMIT")
            data = reader.exact(member.size)
            reader.padding(member.size)
            if member.type == tarfile.GNUTYPE_LONGNAME:
                if not data.endswith(b"\0"):
                    refuse()
                fields = {b"path": data[:-1].decode("utf-8")}
            else:
                fields = pax_fields(data)
            if (member.type == tarfile.XGLTYPE and fields) or pending.keys() & fields.keys():
                refuse()
            pending.update(fields)
            expects_member |= member.type != tarfile.XGLTYPE
            continue
        is_dir = member.type == tarfile.DIRTYPE
        if not is_dir and member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE):
            refuse()
        size = pending.get(b"size", member.size)
        parts = parts_of(pending.get(b"path", member.name))
        pending = {}
        expects_member = False
        if is_dir and size:
            refuse()
        total += size
        if total > MAX_BYTES:
            refuse("ARCHIVE_LIMIT")
        output.member(parts, is_dir, size, reader)
        reader.padding(size)

def run():
    source, destination, expected_id, size, mtime, mode = sys.argv[1:]
    if os.path.dirname(source) != os.path.dirname(destination):
        refuse()
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(45)
    try:
        root = os.open("/", DIR)
        try:
            parent = directory(root, [p for p in os.path.dirname(source).split("/") if p])
        finally:
            os.close(root)
    except PermissionError:
        return "FAILED PERMISSION_DENIED"
    except OSError:
        return "FAILED PATH_CHANGED"
    output = Output(parent, os.path.basename(destination))
    try:
        name = os.path.basename(source)
        fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=parent)
        with os.fdopen(fd, "rb") as handle:
            original = os.fstat(fd)
            observed = (ident(original), original.st_size, original.st_mtime_ns // 10**9, stat.S_IMODE(original.st_mode))
            if not stat.S_ISREG(original.st_mode) or observed != (expected_id, int(size), int(mtime), int(mode)):
                refuse("SOURCE_CHANGED")
            if original.st_size > 256 * 1024 * 1024:
                refuse("ARCHIVE_LIMIT")
            with gzip.GzipFile(fileobj=handle) as stream:
                unpack(Reader(stream), output)
            if signature(os.stat(name, dir_fd=parent, follow_symlinks=False)) != signature(original) or signature(os.fstat(fd)) != signature(original):
                refuse("SOURCE_CHANGED")
            result_id = ident(os.fstat(output.fd))
            if ident(os.stat(output.name, dir_fd=parent, follow_symlinks=False)) != result_id:
                refuse("PATH_CHANGED")
        return "OK " + result_id
    except (Refusal, OSError, EOFError, ValueError, tarfile.HeaderError, zlib.error) as exc:
        if output.creating:
            return "UNKNOWN"
        errors = {errno.ENOSPC:"REMOTE_DISK_FULL", errno.EDQUOT:"REMOTE_QUOTA_EXCEEDED",
                  errno.EACCES:"PERMISSION_DENIED", errno.EPERM:"PERMISSION_DENIED",
                  errno.EROFS:"PERMISSION_DENIED", errno.EIO:"IO_FAILED",
                  errno.ELOOP:"PATH_CHANGED", errno.ENOENT:"PATH_CHANGED"}
        code = str(exc) if isinstance(exc, Refusal) else errors.get(getattr(exc, "errno", None), "ARCHIVE_INVALID")
        return ("PARTIAL " if output.created else "FAILED ") + code
    finally:
        signal.alarm(0)
        if output.fd is not None:
            os.close(output.fd)
        os.close(parent)

try:
    print(run())
except (OSError, Refusal):
    # Cleanup or interruption after a filesystem effect may have failed.
    print("UNKNOWN")
`;

export function archiveExtractionCommand(
  source: string,
  destination: string,
  expected: InitialStat,
): string {
  if (!expected.identity || !/^\d{1,20}:\d{1,20}$/u.test(expected.identity))
    throw new Error("SOURCE_CHANGED");
  return [
    "/usr/bin/python3 -I -B -c",
    "'" + ARCHIVE_SCRIPT.replaceAll("'", "'\\''") + "'",
    quotePath(source),
    quotePath(destination),
    expected.identity,
    expected.size,
    expected.mtime,
    expected.mode,
  ].join(" ");
}

export async function extractArchive(
  access: CommandAccess,
  command: string,
  verifyDestination: (identity: string) => Promise<boolean>,
): Promise<MutationResult> {
  const unknown: MutationResult = {
    phase: "result_unknown",
    errorCode: "RESULT_UNKNOWN",
    sourceRemovalConfirmed: false,
    destinationCreated: false,
    lastConfirmedPhase: "prepared",
  };
  const response = await runCommand(access, command, 256, 60000);
  if (response.code !== 0 || response.stderr || response.truncated)
    return unknown;
  const text = response.bytes.toString("latin1");
  const success = /^OK (\d{1,20}:\d{1,20})\n$/u.exec(text);
  if (success && (await verifyDestination(success[1]!)))
    return {
      ...unknown,
      phase: "completed",
      errorCode: null,
      destinationCreated: true,
      lastConfirmedPhase: "command_verified",
    };
  const failure =
    /^(FAILED|PARTIAL) (ARCHIVE_INVALID|ARCHIVE_LIMIT|NAME_CONFLICT|SOURCE_CHANGED|PATH_CHANGED|REMOTE_DISK_FULL|REMOTE_QUOTA_EXCEEDED|PERMISSION_DENIED|IO_FAILED)\n$/u.exec(text);
  if (!failure) return unknown;
  const partial = failure[1] === "PARTIAL";
  return {
    ...unknown,
    phase: partial ? "partial" : "failed",
    errorCode: failure[2]!,
    destinationCreated: partial,
    lastConfirmedPhase: partial ? "destination_created" : "prepared",
  };
}
