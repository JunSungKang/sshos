import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { boundedWorkbookZip } from "../../src/shared/viewers/workbook-container";
import { readWorkbookPreview } from "../../src/shared/viewers/workbook-preview";
import {
  WORKBOOK_BYTES,
  WORKBOOK_EXPANDED,
} from "../../src/shared/viewers/preview-policy";
function workbook(type: XLSX.BookType = "xlsx", compressed = true) {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["합계"],
    ["금액", 450000],
    ["금액", 539000],
  ]);
  sheet.B4 = { t: "n", v: 989000, f: "SUM(B2:B3)", z: "#,##0" };
  sheet.B5 = { t: "n", f: "SUM(B2:B3)" };
  sheet.A1002 = { t: "s", v: "끝" };
  sheet.AY2 = { t: "s", v: "오른쪽 끝" };
  sheet["!ref"] = "A1:AY1002";
  sheet["!merges"] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 1 } },
    { s: { r: 1000, c: 0 }, e: { r: 1001, c: 0 } },
  ];
  XLSX.utils.book_append_sheet(book, sheet, "요약");
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([["다른 시트"]]),
    "지출",
  );
  return new Uint8Array(
    XLSX.write(book, {
      type: "array",
      bookType: type,
      compression: compressed,
    }),
  );
}
describe("bounded workbook preview", () => {
  it("rejects overlapping merged cells before posting display data", async () => {
    const book = XLSX.utils.book_new(),
      sheet = XLSX.utils.aoa_to_sheet([
        [1, 2],
        [3, 4],
      ]);
    sheet["!merges"] = [
      { s: { r: 0, c: 0 }, e: { r: 1, c: 0 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 1 } },
    ];
    XLSX.utils.book_append_sheet(book, sheet, "test");
    await expect(
      readWorkbookPreview(
        XLSX.write(book, { type: "buffer", bookType: "xlsx" }),
      ),
    ).rejects.toThrow("VIEW_FORMAT_UNSUPPORTED");
  });
  it.each([true, false])(
    "reads real zipped XLSX (deflated: %s) with sheets, formats, ranges, merges and cached values",
    async (compressed) => {
      const bytes = workbook("xlsx", compressed);
      const view = await readWorkbookPreview(bytes);
      expect(view.sheetNames).toEqual(["요약", "지출"]);
      expect(view).toMatchObject({
        truncated: true,
        rowCount: 1000,
        colCount: 50,
      });
      expect(view.merges).toEqual([{ r0: 0, c0: 0, r1: 0, c1: 1 }]);
      expect(view.cells.find((c) => c.address === "B4")).toMatchObject({
        text: "989,000",
        formula: "=SUM(B2:B3)",
      });
      expect(view.cells.find((c) => c.address === "B5")).toMatchObject({
        text: "No calculated value",
        formula: "=SUM(B2:B3)",
      });
      expect((await readWorkbookPreview(bytes, 1)).cells[0]?.text).toBe(
        "다른 시트",
      );
      await expect(readWorkbookPreview(bytes, 2)).rejects.toThrow(
        "INPUT_INVALID",
      );
    },
  );
  it("reads BIFF8 and denies malformed or oversized workbooks", async () => {
    expect((await readWorkbookPreview(workbook("biff8"))).sheetNames[0]).toBe(
      "요약",
    );
    await expect(
      readWorkbookPreview(new Uint8Array(WORKBOOK_BYTES + 1)),
    ).rejects.toThrow("VIEW_LIMIT");
    await expect(readWorkbookPreview(new Uint8Array(8))).rejects.toThrow(
      "VIEW_FORMAT_UNSUPPORTED",
    );
  });
  it("validates directory agreement, inflated output, checksums, input bounds and encryption", async () => {
    for (const op of [
      "directory",
      "count",
      "method",
      "flags",
      "length",
      "crc",
      "lying-size",
      "local",
      "name",
      "end",
    ]) {
      const bytes = workbook(),
        d = new DataView(bytes.buffer),
        end = bytes.length - 22;
      const cent = d.getUint32(end + 16, true),
        loc = d.getUint32(cent + 42, true);
      if (op === "directory") d.setUint32(cent, 0, true);
      if (op === "count") {
        d.setUint16(end + 8, 8193, true);
        d.setUint16(end + 10, 8193, true);
      }
      if (op === "method") d.setUint16(cent + 10, 12, true);
      if (op === "flags") d.setUint16(cent + 8, 1, true);
      if (op === "length" || op === "lying-size") {
        const n = op === "length" ? WORKBOOK_EXPANDED + 1 : 1;
        d.setUint32(cent + 24, n, true);
        d.setUint32(loc + 22, n, true);
      }
      if (op === "crc") {
        d.setUint32(cent + 16, 17, true);
        d.setUint32(loc + 14, 17, true);
      }
      if (op === "local") d.setUint32(loc, 0, true);
      if (op === "name") bytes[cent + 46] = 47;
      if (op === "end") d.setUint32(end + 12, 9, true);
      await expect(boundedWorkbookZip(bytes), op).rejects.toThrow();
    }
  });
});
