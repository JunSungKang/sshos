import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InitialStat, MutationSpec } from "../../src/shared/mutations";
import { PathLocks } from "../../src/shared/file-policies/path-locks";
import {
  ARCHIVE_PROBE_COMMAND,
  MAX_ARCHIVE_BYTES,
  archiveExtractionCommand,
  extractArchive,
} from "../../src/worker/remote-files/archive-extraction";
import { FileMutations } from "../../src/worker/remote-files/mutations";
import { propertiesCommand, directoryCommand } from "../../src/worker/remote-files/metadata/ubuntu-commands";
import { commandFixture } from "./helpers-command";

const run = promisify(execFile);
const tempRoots: string[] = [];
afterEach(async () => {
  for (const root of tempRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

type Member = { name: string; data?: string; type?: string; declaredSize?: number; link?: string };

// Build ordinary USTAR headers with a real checksum, independently of the reader.
function tarMember({ name, data = "", type = "0", declaredSize, link }: Member) {
  const content = Buffer.from(data);
  const header = Buffer.alloc(512);
  header.write(name);
  const octal = (n: number, at: number, len: number) =>
    header.write(n.toString(8).padStart(len - 1, "0") + "\0", at, len);
  octal(0o7777, 100, 8);
  octal(1, 108, 8);
  octal(1, 116, 8);
  octal(declaredSize ?? content.length, 124, 12);
  octal(1, 136, 12);
  header.fill(32, 148, 156);
  header.write(type, 156);
  if (link) header.write(link, 157);
  header.write("ustar\0" + "00", 257);
  octal(header.reduce((sum, v) => sum + v, 0), 148, 8);
  return Buffer.concat([header, content, Buffer.alloc((512 - content.length % 512) % 512)]);
}

const packed = (...members: Member[]) => gzipSync(Buffer.concat([...members.map(tarMember), Buffer.alloc(1024)]));

async function sample(bytes: Buffer) {
  const dir = resolve(".local/tmp");
  await mkdir(dir, { recursive: true });
  const root = await mkdtemp(join(dir, "archive-native-"));
  tempRoots.push(root);
  const source = join(root, "서버 ' $sample.tgz");
  const destination = join(root, "결과 ' & $");
  await writeFile(source, bytes);
  const st = await lstat(source, { bigint: true });
  const expected: InitialStat = {
    type: "file", identity: `${st.dev}:${st.ino}`, size: Number(st.size),
    mtime: Number(st.mtimeNs / 1_000_000_000n), mode: Number(st.mode & 0o7777n),
  };
  const extract = async (target = destination, input = expected) =>
    (await run("/bin/sh", ["-c", archiveExtractionCommand(source, target, input)])).stdout;
  return { root, source, destination, expected, extract };
}

describe.skipIf(process.platform === "win32" || !existsSync("/usr/bin/python3"))("native SSH archive command", () => {
  it("preserves source, Unicode and shell punctuation; creates only private files and directories", async () => {
    const bytes = packed(
      { name: "./", type: "5" },
      { name: "./깊이/안녕 ' $.txt", data: "contents" },
      { name: "./깊이/", type: "5" },
      { name: "empty/", type: "5" },
    );
    const f = await sample(bytes);
    const result = await f.extract();
    const target = join(f.destination, "깊이/안녕 ' $.txt");
    const st = await lstat(f.destination, { bigint: true });
    expect(result).toBe(`OK ${st.dev}:${st.ino}\n`);
    expect(st.mode & 0o7777n).toBe(0o700n);
    expect((await lstat(target)).mode & 0o7777).toBe(0o600);
    expect(await readFile(target, "utf8")).toBe("contents");
    expect(await readdir(join(f.destination, "empty"))).toEqual([]);
    expect(await readFile(f.source)).toEqual(bytes);
    expect(await f.extract()).toBe("FAILED NAME_CONFLICT\n");
  });

  it("handles standard GNU long names, POSIX extended paths and empty tar archives", async () => {
    const long = "dir/" + "a".repeat(120);
    const f = await sample(packed(
      { type: "L", name: "././@LongLink", data: long + "\0" },
      { name: "placeholder", data: "long" },
      { type: "x", name: "pax", data: "17 path=실제/x\n" },
      { name: "short", data: "pax" },
    ));
    expect(await f.extract()).toMatch(/^OK /);
    expect(await readFile(join(f.destination, long), "utf8")).toBe("long");
    expect(await readFile(join(f.destination, "실제/x"), "utf8")).toBe("pax");
    const empty = await sample(packed());
    expect(await empty.extract()).toMatch(/^OK /);
    expect(await readdir(empty.destination)).toEqual([]);
  });

  it.each(["long", "invalid-base", "invalid-long"] as const)(
    "validates the definitive GNU UTF-8 name produced by Python tarfile (%s)",
    async (kind) => {
      const longName = "한".repeat(40) + ".txt";
      const generate = [
        "import io, sys, tarfile",
        'kind, long_name = sys.argv[1:]',
        'name = "short" if kind == "invalid-base" else long_name',
        'if kind != "long": name += chr(0xdcff)',
        'content = "내용".encode("utf-8")',
        'with tarfile.open(fileobj=sys.stdout.buffer, mode="w:gz", format=tarfile.GNU_FORMAT, encoding="utf-8", errors="surrogateescape") as archive:',
        "    entry = tarfile.TarInfo(name)",
        "    entry.size = len(content)",
        "    archive.addfile(entry, io.BytesIO(content))",
      ].join("\n");
      const { stdout } = await run(
        "/usr/bin/python3",
        ["-I", "-B", "-c", generate, kind, longName],
        { encoding: "buffer" },
      );
      const file = await sample(stdout);
      if (kind === "long") {
        expect(await file.extract()).toMatch(/^OK /);
        expect(await readFile(join(file.destination, longName), "utf8")).toBe("내용");
      } else {
        expect(await file.extract()).toBe("FAILED ARCHIVE_INVALID\n");
        await expect(lstat(file.destination)).rejects.toMatchObject({ code: "ENOENT" });
      }
    },
  );

  it.skipIf(!existsSync("/usr/bin/tar"))("opens a gzip archive produced by the system tar utility", async () => {
    const source = await sample(packed());
    await mkdir(join(source.root, "문서"));
    await writeFile(join(source.root, "문서/소개.txt"), "시오스");
    const { stdout } = await run("/usr/bin/tar", ["-czf", "-", "-C", source.root, "문서"], {
      encoding: "buffer", env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    const file = await sample(stdout);
    expect(await file.extract()).toMatch(/^OK /);
    expect(await readFile(join(file.destination, "문서/소개.txt"), "utf8")).toBe("시오스");
  });

  it("rejects a local PAX record without its following member", async () => {
    const file = await sample(packed({ type: "x", name: "pax", data: "13 comment=x\n" }));
    expect(await file.extract()).toBe("FAILED ARCHIVE_INVALID\n");
  });

  it.each<Member>([
    { name: "../outside" }, { name: "/outside" }, { name: "a/../../outside" },
    { name: "sub", type: "2", link: "../outside" }, { name: "sub", type: "1", link: "previous" },
    { name: "fifo", type: "6" }, { name: "sparse", type: "S" },
    { name: "pax", type: "x", data: "19 path=../outside\n" },
    { name: "pax", type: "x", data: "0 bogus=abc\n" },
  ])("refuses unsupported member $name of type $type without touching any sibling", async (member) => {
    const f = await sample(packed(member, { name: "fallback" }));
    expect(await f.extract()).toBe("FAILED ARCHIVE_INVALID\n");
    expect(await readdir(f.root)).toHaveLength(1);
  });

  it("rejects changed identity, symlink targets and unsafe ancestors before creating output", async () => {
    const f = await sample(packed({ name: "a" }));
    expect(await f.extract(f.destination, { ...f.expected, identity: "1:2" })).toBe("FAILED SOURCE_CHANGED\n");
    await symlink(f.source, f.destination);
    expect(await f.extract()).toBe("FAILED NAME_CONFLICT\n");
    expect((await lstat(f.destination)).isSymbolicLink()).toBe(true);
    await rm(f.destination);
    const link = join(f.root, "input-link.tgz");
    await symlink(f.source, link);
    const { stdout } = await run("/bin/sh", ["-c", archiveExtractionCommand(link, f.destination, f.expected)]);
    expect(stdout).toBe("FAILED PATH_CHANGED\n");
    await expect(lstat(f.destination)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("limits declared archive data before creating a large output file", async () => {
    const f = await sample(packed({ name: "large", declaredSize: 512 * 1024 * 1024 + 1 }));
    expect(await f.extract()).toBe("FAILED ARCHIVE_LIMIT\n");
    await expect(lstat(f.destination)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("leaves an identified partial directory on duplicate names, truncated tar, bad gzip CRC and trailing nonzero data", async () => {
    const data = tarMember({ name: "good", data: "original" });
    const badCrc = packed({ name: "good", data: "original".padEnd(16000, ".") });
    badCrc[badCrc.length - 8] = badCrc[badCrc.length - 8]! ^ 0xff;
    for (const bytes of [
      packed({ name: "good", data: "original" }, { name: "./good", data: "other" }),
      gzipSync(data),
      badCrc,
      gzipSync(Buffer.concat([data, Buffer.alloc(1024), Buffer.from("garbage")])),
    ]) {
      const f = await sample(bytes);
      expect(await f.extract()).toBe("PARTIAL ARCHIVE_INVALID\n");
      expect(await readFile(f.source)).toEqual(bytes);
      expect(String(await readFile(join(f.destination, "good"))).startsWith("original")).toBe(true);
    }
  });
});

const spec: MutationSpec = {
  operation: "extract", parent: "/test", source: "/test/source.TGZ",
  destination: "/test/new", type: "file",
};

function workerFixture(options: {
  probe?: { code?: number; stderr?: boolean; bytes?: Buffer };
  extraction?: { bytes?: Buffer; code?: number | null; error?: boolean; stderr?: boolean };
  sourceSize?: number;
} = {}) {
  const fixture = commandFixture((command) => {
    if (command === ARCHIVE_PROBE_COMMAND) return options.probe ?? {};
    if (command === directoryCommand("/test")) return { bytes: Buffer.from("/test\0") };
    if (command === propertiesCommand(spec.source!) || command === propertiesCommand(spec.destination!)) {
      const source = command === propertiesCommand(spec.source!);
      const fields = [source ? "8180" : "41c0", String(source ? options.sourceSize ?? 5 : 0), "1", "1", "1", source ? "2" : "3", "1", "1", ""];
      return { bytes: Buffer.from(fields.join("\0")) };
    }
    if (command.startsWith("test ! -e ")) return {};
    if (command.startsWith("/usr/bin/python3 -I -B -c ")) return options.extraction ?? { bytes: Buffer.from("OK 1:3\n") };
    throw Error("Unexpected fixture command");
  });
  const service = new FileMutations(() => fixture.access, new PathLocks());
  const start = async () => {
    const stat = await service.inspect("server", 1, spec);
    await service.prepare("server", 1, "task", spec, stat);
    return service.step("server", 1, "task", "first");
  };
  return { fixture, service, start };
}

it("binds the displayed extraction receipt to the verified destination inode, preserving the source", async () => {
  const { service, start } = workerFixture();
  expect(await start()).toMatchObject({ phase: "completed", sourceRemovalConfirmed: false, destinationCreated: true, lastConfirmedPhase: "command_verified" });
  await expect(service.step("server", 1, "task", "first")).rejects.toThrow("REQUEST_BUSY");
});

it("refuses unsupported source types, sizes and missing Python before an extraction dispatch", async () => {
  const { service, fixture } = workerFixture({ probe: { code: 127 } });
  await expect(service.inspect("server", 1, { ...spec, type: "directory" })).rejects.toThrow("PATH_UNSUPPORTED");
  await expect(service.inspect("server", 1, { ...spec, source: "/test/archive.zip" })).rejects.toThrow("PATH_UNSUPPORTED");
  await expect(service.inspect("server", 1, spec)).rejects.toThrow("ARCHIVE_UNAVAILABLE");
  expect(fixture.commands.filter((c) => c.startsWith("/usr/bin/python3"))).toEqual([ARCHIVE_PROBE_COMMAND]);
  await expect(workerFixture({ sourceSize: MAX_ARCHIVE_BYTES + 1 }).service.inspect("server", 1, spec)).rejects.toThrow("ARCHIVE_LIMIT");
  expect(() => archiveExtractionCommand("/f", "/d", { size: 0, mode: 0, mtime: 0, type: "file", identity: "bad" })).toThrow("SOURCE_CHANGED");
});

it.each([
  [{ bytes: Buffer.from("FAILED NAME_CONFLICT\n") }, "failed", "NAME_CONFLICT", false],
  [{ bytes: Buffer.from("PARTIAL REMOTE_DISK_FULL\n") }, "partial", "REMOTE_DISK_FULL", true],
  [{ bytes: Buffer.from("OK 1:9\n") }, "result_unknown", "RESULT_UNKNOWN", false],
  [{ bytes: Buffer.from("ERR\n") }, "result_unknown", "RESULT_UNKNOWN", false],
  [{ bytes: Buffer.alloc(300) }, "result_unknown", "RESULT_UNKNOWN", false],
  [{ code: null }, "result_unknown", "RESULT_UNKNOWN", false],
  [{ stderr: true }, "result_unknown", "RESULT_UNKNOWN", false],
  [{ error: true }, "result_unknown", "RESULT_UNKNOWN", false],
] as const)("keeps exact acknowledgement and uncertainty semantics", async (extraction, phase, errorCode, destinationCreated) => {
  const { start } = workerFixture({ extraction });
  expect(await start()).toMatchObject({ phase, errorCode, destinationCreated, sourceRemovalConfirmed: false });
});

it("does not query the destination for an invalid acknowledgement", async () => {
  const verify = vi.fn();
  const { access } = commandFixture(() => ({ bytes: Buffer.from("PARTIAL UNSAFE_REMOTE_TEXT\n") }));
  expect((await extractArchive(access, "fixture", verify)).phase).toBe("result_unknown");
  expect(verify).not.toHaveBeenCalled();
});
