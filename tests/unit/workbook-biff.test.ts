import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { readWorkbookStream } from "../../src/shared/viewers/workbook-biff";

const original = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(
  original,
  XLSX.utils.aoa_to_sheet([["한국", 42]]),
  "한글",
);
const small = Buffer.from(
  XLSX.write(original, { type: "buffer", bookType: "biff8" }),
);
const stream = Buffer.from(
  XLSX.CFB.find(XLSX.CFB.read(small, { type: "buffer" }), "Workbook")!.content,
);
function compound(content: Buffer, name = "Workbook", extra?: string) {
  const file = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(file, name, content);
  if (extra) XLSX.CFB.utils.cfb_add(file, extra, Buffer.from("metadata"));
  return Buffer.from(XLSX.CFB.write(file, { type: "buffer" }));
}
describe("bounded Compound File Binary stream selection", () => {
  it("extracts mini-FAT, normal FAT and external DIFAT streams without traversing macros or embedded workbooks", () => {
    expect(Buffer.from(readWorkbookStream(small))).toEqual(stream);
    const large = Buffer.alloc(8 * 1024 * 1024);
    stream.copy(large);
    const fat = compound(large, "Workbook", "Storage/Workbook");
    expect(fat.readUInt32LE(72)).toBeGreaterThan(0);
    expect(Buffer.compare(Buffer.from(readWorkbookStream(fat)), large)).toBe(0);
    expect(
      Buffer.from(
        readWorkbookStream(compound(stream, "Book", "Storage/Workbook")),
      ),
    ).toEqual(stream);
  });
  it("recognizes a CFB v4 root where stream lengths use their 64-bit fields", () => {
    const size = 4096,
      bytes = Buffer.alloc(size * 4),
      pad = Buffer.alloc(size);
    stream.copy(pad);
    small.copy(bytes, 0, 0, 512);
    bytes.writeUInt16LE(4, 26);
    bytes.writeUInt16LE(12, 30);
    bytes.writeUInt32LE(1, 40);
    bytes.writeInt32LE(1, 48);
    bytes.writeInt32LE(-2, 60);
    bytes.writeInt32LE(0, 64);
    const fat = size;
    bytes.fill(255, fat, fat + size);
    bytes.writeInt32LE(-3, fat);
    bytes.writeInt32LE(-2, fat + 4);
    bytes.writeInt32LE(-2, fat + 8);
    const root = 2 * size,
      entry = root + 128;
    bytes[root + 66] = 5;
    bytes.writeInt32LE(1, root + 76);
    bytes.write("Workbook", entry, 16, "utf16le");
    bytes.writeUInt16LE(18, entry + 64);
    bytes[entry + 66] = 2;
    bytes.writeInt32LE(-1, entry + 68);
    bytes.writeInt32LE(-1, entry + 72);
    bytes.writeInt32LE(2, entry + 116);
    bytes.writeUInt32LE(size, entry + 120);
    pad.copy(bytes, 3 * size);
    expect(Buffer.from(readWorkbookStream(bytes))).toEqual(pad);
    bytes.writeUInt32LE(1, entry + 124);
    expect(() => readWorkbookStream(bytes)).toThrow("VIEW_FORMAT_UNSUPPORTED");
  });
  it("requires a unique root workbook stream, expected BOF and intact allocation chains", () => {
    for (const data of [
      compound(stream, "Storage/Workbook"),
      compound(Buffer.alloc(10)),
      compound(stream, "Workbook", "EncryptionInfo"),
    ])
      expect(() => readWorkbookStream(data)).toThrow("VIEW_FORMAT_UNSUPPORTED");
    // Invalid field values in ordinary generated documents must fail before the BIFF parser.
    const dir = (small.readInt32LE(48) + 1) * 512,
      entry = dir + 256;
    for (const [offset, value] of [
      [72, 9000],
      [44, 0],
      [76, -1],
      [80, 0],
      [68, 42],
      [48, 0],
      [dir + 76, 999],
      [entry + 68, 2],
      [entry + 64, 68],
      [entry + 120, 9000000],
      [entry + 116, 9000000],
      [64, -1],
      [dir + 120, 9000000],
      [dir + 76, -1],
    ]) {
      const corrupt = Buffer.from(small);
      corrupt.writeInt32LE(value!, offset!);
      expect(() => readWorkbookStream(corrupt)).toThrow(
        "VIEW_FORMAT_UNSUPPORTED",
      );
    }
    expect(() =>
      readWorkbookStream(small.subarray(0, small.length - 1)),
    ).toThrow("VIEW_FORMAT_UNSUPPORTED");
  });
});
