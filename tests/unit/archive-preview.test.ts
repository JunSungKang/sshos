import { createGzip, gzipSync } from "node:zlib";
import { Readable } from "node:stream";
import { ARCHIVE_SCAN_BYTES } from "../../src/shared/viewers/preview-policy";
import { describe, it, expect } from "vitest";
import {
  ArchivePreviewStream,
  archiveMemberLimit,
  scanArchivePreview,
} from "../../src/shared/viewers/archive-preview";
const txt = (s: string) => Buffer.from(s);
function member(
  name: string,
  data: Buffer,
  type = "0",
  declared = data.length,
  prefix = "",
) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100);
  h.write(declared.toString(8).padStart(11, "0"), 124);
  h.fill(32, 148, 156);
  h.write(type, 156);
  h.write("ustar", 257);
  h.write(prefix, 345, 155);
  const sum = h.reduce((a, b) => a + b, 0);
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([
    h,
    data,
    Buffer.alloc((512 - (data.length % 512)) % 512),
  ]);
}
const end = Buffer.alloc(1024);
const gzip = (...entries: Buffer[]) =>
  gzipSync(Buffer.concat([...entries, end]));
const pax = (k: string, v: string) => {
  const body = " " + k + "=" + v + "\n";
  let n = Buffer.byteLength(body) + 1;
  while (n !== Buffer.byteLength(String(n) + body))
    n = Buffer.byteLength(String(n) + body);
  return txt(n + body);
};
describe("streaming archive listing", () => {
  it("reads GNU headers with timestamp fields and a non-negative base-256 size", async () => {
    const blk = member("note", Buffer.from("GNU"));
    function fix() {
      blk.fill(32, 148, 156);
      blk.write(
        blk
          .subarray(0, 512)
          .reduce((n, b) => n + b, 0)
          .toString(8)
          .padStart(6, "0") + "\0 ",
        148,
      );
    }
    blk.write("ustar ", 257);
    blk.write("123456", 345);
    blk.fill(0, 124, 136);
    blk[124] = 0x80;
    blk[135] = 3;
    fix();
    expect((await scanArchivePreview(gzip(blk))).entries).toEqual([
      { path: "note", kind: "file", size: 3 },
    ]);
    blk[125] = 1;
    fix();
    await expect(scanArchivePreview(gzip(blk))).rejects.toThrow(
      "ARCHIVE_INVALID",
    );
  });
  it("lists entries with synthesized directories and re-reads one exact UTF-8 member", async () => {
    const buf = gzip(
      member("./자료", Buffer.alloc(0), "5"),
      member("메모.txt", txt("시작"), "0", 6, "자료"),
      member("다른자료/image.png", Buffer.alloc(12)),
      member("link", Buffer.alloc(0), "2"),
    );
    const stream = new ArchivePreviewStream();
    for (let i = 0; i < buf.length; i += 11)
      await stream.push(buf.subarray(i, i + 11));
    const view = await stream.finish();
    expect(view.entries.map((i) => i.path)).toEqual([
      "자료",
      "자료/메모.txt",
      "다른자료",
      "다른자료/image.png",
    ]);
    expect(view.partial).toBe(false);
    expect(
      new TextDecoder().decode(
        (await scanArchivePreview(buf, "자료/메모.txt")).member,
      ),
    ).toBe("시작");
    await expect(scanArchivePreview(buf, "missing")).rejects.toThrow(
      "ARCHIVE_INVALID",
    );
    expect(archiveMemberLimit("photo.PNG")).toBeGreaterThan(
      archiveMemberLimit("readme.txt"),
    );
  });
  it("handles POSIX local headers, a GNU long name, empty files and global metadata", async () => {
    const buf = gzip(
      member(
        "PaxHeaders",
        Buffer.concat([
          pax("path", "내용/readme"),
          pax("size", "3"),
          pax("mtime", "123"),
        ]),
        "x",
      ),
      member("other", txt("abc")),
      member("././@LongLink", txt("folder/file.txt\0"), "L"),
      member("short", Buffer.alloc(0)),
      member("global", pax("mtime", "1"), "g"),
    );
    expect(
      (await scanArchivePreview(buf)).entries.map((e) => e.path),
    ).toContain("folder/file.txt");
    expect(
      (await scanArchivePreview(buf, "folder/file.txt")).member?.length,
    ).toBe(0);
  });
  it("uses GNU and PAX definitive paths when the fixed-width name ends inside a Korean character", async () => {
    const name = "한".repeat(40) + ".txt";
    const data = member("placeholder", txt("원문"));
    txt(name).copy(data, 0, 0, 100);
    data.fill(32, 148, 156);
    const sum = data.subarray(0, 512).reduce((v, byte) => v + byte, 0);
    data.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    for (const descriptor of [
      member("LongLink", txt(name + "\0"), "L"),
      member("PaxHeaders", pax("path", name), "x"),
    ]) {
      const archive = gzip(descriptor, data);
      expect((await scanArchivePreview(archive)).entries).toEqual([
        { path: name, kind: "file", size: 6 },
      ]);
      expect((await scanArchivePreview(archive, name)).member).toEqual(new Uint8Array(txt("원문")));
    }
  });
  it("uses the desktop name policy in folder breadcrumbs and selected member paths", async () => {
    for (const name of ["notes/\u202ereadme.txt", "\u2066folder/file", "data/\ufffd", "/"]) {
      await expect(scanArchivePreview(gzip(member(name, txt("data"))))).rejects.toThrow("ARCHIVE_INVALID");
      expect(() => new ArchivePreviewStream(name)).toThrow("ARCHIVE_INVALID");
    }
  });
  it("provides partial listings at the entry and transport budget", async () => {
    const buf = gzip(
      ...Array.from({ length: 1001 }, (_, n) =>
        member("file-" + n, Buffer.alloc(0)),
      ),
    );
    const view = await scanArchivePreview(buf);
    expect(view.partial).toBe(true);
    expect(view.entries).toHaveLength(1000);
    await expect(scanArchivePreview(buf, "missing")).rejects.toThrow(
      "ARCHIVE_LIMIT",
    );
    const stream = new ArchivePreviewStream();
    expect((await stream.finish(true)).partial).toBe(true);
  });
  it("stops at 128 MiB of actual expanded tar data without retaining an oversized member", async () => {
    const block = Buffer.alloc(1024 * 1024);
    function* contents() {
      yield member("before.txt", Buffer.from("first"));
      yield member("large.bin", Buffer.alloc(0), "0", ARCHIVE_SCAN_BYTES);
      for (let n = 0; n < ARCHIVE_SCAN_BYTES; n += block.length) yield block;
      yield member("after.txt", Buffer.from("last"));
      yield end;
    }
    const compressed = Readable.from(contents()).pipe(createGzip({ level: 1 }));
    const parser = new ArchivePreviewStream();
    for await (const part of compressed) {
      if (!(await parser.push(part))) break;
    }
    const result = await parser.finish();
    expect(result.partial).toBe(true);
    expect(result.entries.map((r) => r.path)).toEqual([
      "before.txt",
      "large.bin",
    ]);
    expect(result.member).toBeUndefined();
  });
  it("rejects malformed input and never follows special entries or traversal paths", async () => {
    const bad = member("bad", txt("x"));
    bad[2] ^= 1;
    for (const buf of [
      txt("bad gzip"),
      gzip(bad),
      gzip(member("../bad", txt("x"))),
      gzip(member("a", txt("x")), member("a", txt("y"))),
      gzip(member("a", Buffer.alloc(0), "S")),
      gzip(member("x", txt("x"), "5")),
      gzip(member("m", txt("40 path=short\n"), "x")),
      gzip(member("g", pax("path", "global"), "g")),
      gzipSync(Buffer.alloc(17)),
      gzip(member("x", Buffer.alloc(0), "L", 100000)),
    ]) {
      await expect(scanArchivePreview(buf)).rejects.toThrow("ARCHIVE_INVALID");
    }
    expect(() => new ArchivePreviewStream("../bad")).toThrow("ARCHIVE_INVALID");
    await expect(
      scanArchivePreview(
        gzip(member("giant.txt", Buffer.alloc(0), "0", 3000000)),
        "giant.txt",
      ),
    ).rejects.toThrow("VIEW_LIMIT");
  });
});
