import * as XLSX from "xlsx";
import { WORKBOOK_BYTES } from "./preview-policy";
import { boundedWorkbookZip } from "./workbook-container";
import { readWorkbookStream } from "./workbook-biff";

export type WorkbookPreview = {
  sheetNames: string[];
  sheetIndex: number;
  rowCount: number;
  colCount: number;
  truncated: boolean;
  cells: {
    address: string;
    row: number;
    col: number;
    text: string;
    formula?: string;
  }[];
  merges: { r0: number; c0: number; r1: number; c1: number }[];
};
export async function readWorkbookPreview(
  bytes: Uint8Array,
  sheetIndex = 0,
): Promise<WorkbookPreview> {
  if (bytes.length > WORKBOOK_BYTES) throw new Error("VIEW_LIMIT");
  try {
    const ole = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every(
      (b, i) => bytes[i] === b,
    );
    const input = ole
      ? readWorkbookStream(bytes)
      : await boundedWorkbookZip(bytes);
    const book = XLSX.read(input, {
      type: "array",
      sheets: [sheetIndex],
      sheetRows: 1000,
      cellFormula: true,
      cellText: true,
      cellHTML: false,
      cellStyles: false,
      bookVBA: false,
      sheetStubs: true,
    });
    const sheetNames = book.SheetNames;
    if (sheetNames.length > 4096) throw new Error("VIEW_LIMIT");
    if (
      !Number.isSafeInteger(sheetIndex) ||
      sheetIndex < 0 ||
      sheetIndex >= sheetNames.length
    )
      throw new Error("INPUT_INVALID");
    const sheet = book.Sheets[sheetNames[sheetIndex]!]!;
    const ref = sheet["!fullref"] || sheet["!ref"],
      range = ref ? XLSX.utils.decode_range(ref) : null;
    const rows = range ? range.e.r + 1 : 0,
      cols = range ? range.e.c + 1 : 0;
    const rowCount = Math.min(1000, rows),
      colCount = Math.min(50, cols);
    const cells: WorkbookPreview["cells"] = [],
      merges: WorkbookPreview["merges"] = [];
    let chars = 0;
    for (let row = 0; row < rowCount; row++)
      for (let col = 0; col < colCount; col++) {
        const address = XLSX.utils.encode_cell({ r: row, c: col }),
          cell = sheet[address] as XLSX.CellObject | undefined;
        if (!cell || (cell.t === "z" && !cell.f)) continue;
        const formula = cell.f ? "=" + cell.f : undefined;
        const text =
          formula && (cell.v === undefined || cell.v === null || cell.t === "z")
            ? "No calculated value"
            : String(cell.w ?? cell.v ?? "");
        chars += text.length + (formula?.length ?? 0);
        if (chars > 4 * 1024 * 1024) throw new Error("VIEW_LIMIT");
        cells.push({
          address,
          row,
          col,
          text,
          ...(formula ? { formula } : {}),
        });
      }
    const occupied = new Uint8Array(rowCount * colCount);
    for (const m of sheet["!merges"] ?? []) {
      if (
        ![m.s.r, m.s.c, m.e.r, m.e.c].every(
          (v) => Number.isSafeInteger(v) && v >= 0,
        ) ||
        m.s.r > m.e.r ||
        m.s.c > m.e.c
      )
        throw new Error("VIEW_FORMAT_UNSUPPORTED");
      if (m.s.r >= rowCount || m.s.c >= colCount) continue;
      const r1 = Math.min(m.e.r, rowCount - 1),
        c1 = Math.min(m.e.c, colCount - 1);
      // A displayed coordinate can participate in only one merge. At most
      // 50,000 slots are visited in total, even with a malformed overlap.
      for (let r = m.s.r; r <= r1; r++)
        for (let c = m.s.c; c <= c1; c++) {
          const pos = r * colCount + c;
          if (occupied[pos]) throw new Error("VIEW_FORMAT_UNSUPPORTED");
          occupied[pos] = 1;
        }
      merges.push({
        r0: m.s.r,
        c0: m.s.c,
        r1,
        c1,
      });
    }
    return {
      sheetNames,
      sheetIndex,
      rowCount,
      colCount,
      cells,
      merges,
      truncated: rows > rowCount || cols > colCount,
    };
  } catch (error) {
    if (
      error instanceof Error &&
      ["VIEW_LIMIT", "INPUT_INVALID"].includes(error.message)
    )
      throw error;
    throw new Error("VIEW_FORMAT_UNSUPPORTED");
  }
}
