import { describe, it, expect } from "vitest";
import { inspectMediaPreview } from "../../src/shared/viewers/media-preview";
import { IMAGE_LIMIT } from "../../src/shared/viewers/image-header";
const svg = (s: string) => Buffer.from(s);
const gif = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
  "base64",
);
function bmp(dib = 40) {
  const b = Buffer.alloc(90);
  b.write("BM");
  b.writeUInt32LE(dib + 14, 10);
  b.writeUInt32LE(dib, 14);
  if (dib === 12) {
    b.writeUInt16LE(6, 18);
    b.writeUInt16LE(4, 20);
  } else {
    b.writeInt32LE(6, 18);
    b.writeInt32LE(-4, 22);
  }
  return b;
}
function box(kind: string, part: Buffer) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(part.length + 8);
  header.write(kind, 4);
  return Buffer.concat([header, part]);
}
function ispe(width = 6, height = 4) {
  const dim = Buffer.alloc(12);
  dim.writeUInt32BE(width, 4);
  dim.writeUInt32BE(height, 8);
  return box("ispe", dim);
}
const ftyp = box("ftyp", Buffer.from("avif\0\0\0\0mif1"));
const avif = (...boxes: Buffer[]) =>
  Buffer.concat([
    ftyp,
    box(
      "meta",
      Buffer.concat([
        Buffer.alloc(4),
        box("iprp", box("ipco", Buffer.concat(boxes))),
      ]),
    ),
  ]);
function ico(payload: Buffer = Buffer.alloc(40)) {
  const b = Buffer.alloc(22);
  b.writeUInt16LE(1, 2);
  b.writeUInt16LE(1, 4);
  b[6] = 1;
  b[7] = 1;
  b.writeUInt32LE(payload.length, 14);
  b.writeUInt32LE(22, 18);
  if (payload.length === 40) {
    payload.writeUInt32LE(40);
    payload.writeInt32LE(1, 4);
    payload.writeInt32LE(2, 8);
  }
  return Buffer.concat([b, payload]);
}
describe("web image preview dimensions before decode", () => {
  it("handles GIF, BMP variants, JPEG-free ICO, AVIF property bounds and static SVG", () => {
    expect(inspectMediaPreview(gif)).toMatchObject({
      format: "gif",
      width: 1,
      height: 1,
    });
    for (const dib of [12, 40])
      expect(inspectMediaPreview(bmp(dib))).toMatchObject({
        format: "bmp",
        width: 6,
        height: 4,
      });
    expect(inspectMediaPreview(ico())).toMatchObject({
      format: "ico",
      width: 1,
      height: 1,
    });
    expect(inspectMediaPreview(avif(ispe(3, 3), ispe()))).toMatchObject({
      format: "avif",
      width: 6,
      height: 4,
    });
    expect(
      inspectMediaPreview(
        svg(
          "<?xml version='1.0'?><!-- hi --><svg width='6px' height='4'><path d='M0 0'/></svg>",
        ),
      ),
    ).toMatchObject({ format: "svg", width: 6, height: 4 });
    expect(inspectMediaPreview(svg("<svg viewBox='0 0 8 9'/>"))).toMatchObject({
      width: 8,
      height: 9,
    });
    expect(inspectMediaPreview(svg("<svg/>"))).toMatchObject({
      width: 300,
      height: 150,
    });
  });
  it("rejects active, external, complex or unbounded SVG", () => {
    for (const s of [
      "<svg><script/></svg>",
      "<svg onload='x'/>",
      "<svg><use href='#x'/></svg>",
      "<!DOCTYPE svg><svg/>",
      "<svg><rect fill='url(other)'/></svg>",
      "<svg width='20000' height='2'/>",
      "<svg viewBox='0 0 2 -1'/>",
      "<xml/>",
    ])
      expect(() => inspectMediaPreview(svg(s))).toThrow();
    expect(() => inspectMediaPreview(Buffer.alloc(IMAGE_LIMIT + 1))).toThrow(
      "VIEW_LIMIT",
    );
    expect(() => inspectMediaPreview(Buffer.alloc(2097153))).toThrow(
      "VIEW_LIMIT",
    );
  });
  it("skips complete comments in order and rejects an unfinished SVG comment", () => {
    expect(inspectMediaPreview(svg("<!-- a --><!-- b --><svg width='5'><!-- c --><path/></svg>")).width).toBe(5);
    expect(() => inspectMediaPreview(svg("<svg><!-- unfinished"))).toThrow("VIEW_FORMAT_UNSUPPORTED");
  });
  it("bounds the AVIF compatibility table and checks both major and compatible brands", () => {
    const fixture = (brands: Buffer) => Buffer.concat([box("ftyp", brands), ispe()]);
    expect(inspectMediaPreview(fixture(Buffer.from("mif1\0\0\0\0avif"))).width).toBe(6);
    for (const brands of ["mif1\0\0\0\0mif1", "avif\0\0\0\0avis", "avif\0\0\0\0x"]) {
      expect(() => inspectMediaPreview(fixture(Buffer.from(brands)))).toThrow("VIEW_FORMAT_UNSUPPORTED");
    }
    const overflow = Buffer.alloc(8 + 10000 * 4);
    overflow.write("avif");
    expect(() => inspectMediaPreview(fixture(overflow))).toThrow("VIEW_LIMIT");
  });
  it("checks GIF count, extensions, bounds, malformed blocks and missing terminator", () => {
    const ext = Buffer.concat([
      gif.subarray(0, 19),
      Buffer.from([0x21, 0xf9, 4, 0, 0, 0, 0, 0]),
      gif.subarray(19),
    ]);
    expect(inspectMediaPreview(ext).format).toBe("gif");
    for (const mutate of [
      (b: Buffer) => {
        b[19] = 0;
      },
      (b: Buffer) => {
        b[20] = 2;
      },
      (b: Buffer) => {
        b[30] = 200;
      },
      (b: Buffer) => {
        b[b.length - 1] = 0;
      },
      (b: Buffer) => {
        b[6] = 0;
      },
      (b: Buffer) => {
        b[6] = 0xff;
        b[7] = 0xff;
      },
    ]) {
      const b = Buffer.from(gif);
      mutate(b);
      expect(() => inspectMediaPreview(b)).toThrow();
    }
    const many = Buffer.concat([
      gif.subarray(0, 19),
      ...Array.from({ length: 257 }, () => gif.subarray(19, -1)),
      Buffer.from([59]),
    ]);
    expect(() => inspectMediaPreview(many)).toThrow("VIEW_LIMIT");
  });
  it("validates ICO, BMP and ISO BMFF entry ranges before decoding", () => {
    const a = ico();
    a.writeUInt32LE(19, 18);
    const b = ico();
    b.writeInt32LE(-1, 26);
    const c = bmp(7),
      d = bmp(40);
    d.writeUInt32LE(1, 10);
    const e = Buffer.from(ftyp);
    e.write("avis", 8);
    const f = Buffer.from(ftyp);
    f.writeUInt32BE(6);
    for (const data of [
      a,
      b,
      c,
      d,
      e,
      f,
      avif(),
      avif(box("ispe", Buffer.alloc(3))),
      avif(box("moov", Buffer.alloc(0))),
      avif(ispe(40001, 2)),
      avif(ispe(5000, 8000), ispe(5000, 8000), ispe(1, 1)),
      Buffer.concat([ftyp, Buffer.alloc(3)]),
      Buffer.from([0, 0, 1, 0, 0, 0]),
    ])
      expect(() => inspectMediaPreview(data)).toThrow();
  });
});
