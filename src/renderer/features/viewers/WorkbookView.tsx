import { useMemo, useState } from "react";
import type { WorkbookPreview } from "../../../shared/viewers/workbook-preview";

const letters = (n: number) =>
  n < 26 ? String.fromCharCode(65 + n) : "A" + String.fromCharCode(65 + n - 26);
export function WorkbookView({
  book,
  switchSheet,
  busy,
}: {
  book: WorkbookPreview;
  switchSheet: (i: number) => void;
  busy: boolean;
}) {
  const [selection, setSelection] = useState<[number, number]>([0, 0]),
    [page, setPage] = useState(0);
  const cells = useMemo(
    () => new Map(book.cells.map((c) => [c.row * 50 + c.col, c])),
    [book],
  );
  const merged = useMemo(() => {
    const index = new Int32Array(book.rowCount * 50).fill(-1);
    for (const [i, m] of book.merges.entries()) {
      // Abort overlapping ranges instead of repeatedly painting the same rectangle.
      if (index[m.r0 * 50 + m.c0] !== -1) continue;
      for (let r = m.r0; r <= m.r1; r++)
        for (let c = m.c0; c <= m.c1; c++) index[r * 50 + c] = i;
    }
    return index;
  }, [book]);
  const start = Math.min(page * 50, Math.max(0, book.rowCount - 1)),
    end = Math.min(start + 50, book.rowCount);
  const [row, col] = selection,
    selected = cells.get(row * 50 + col);
  return (
    <section className="workbook-view" aria-label="통합 문서">
      <div className="formula-bar">
        <b>
          {letters(col)}
          {row + 1}
        </b>
        <i>ƒx</i>
        <output>{selected?.formula ?? selected?.text ?? ""}</output>
      </div>
      <div className="workbook-scroll">
        <table aria-label={book.sheetNames[book.sheetIndex]}>
          <thead>
            <tr>
              <th scope="col">행</th>
              {Array.from({ length: book.colCount }, (_, c) => (
                <th scope="col" key={c}>
                  {letters(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: Math.max(0, end - start) }, (_, i) => {
              const r = i + start;
              return (
                <tr key={r}>
                  <th scope="row">{r + 1}</th>
                  {Array.from({ length: book.colCount }, (_, c) => {
                    const mi = merged[r * 50 + c] ?? -1,
                      m = mi >= 0 ? book.merges[mi] : undefined;
                    if (m && (r !== Math.max(start, m.r0) || c !== m.c0))
                      return null;
                    const cr = m?.r0 ?? r,
                      cc = m?.c0 ?? c,
                      cell = cells.get(cr * 50 + cc),
                      addr = letters(cc) + (cr + 1);
                    return (
                      <td
                        key={c}
                        rowSpan={m ? Math.min(m.r1 + 1, end) - r : 1}
                        colSpan={m ? m.c1 - m.c0 + 1 : 1}
                      >
                        <button
                          aria-label={addr + " " + (cell?.text ?? "빈 셀")}
                          aria-pressed={row === cr && col === cc}
                          data-cell={addr}
                          onClick={() => setSelection([cr, cc])}
                          onKeyDown={(e) => {
                            const delta = (
                              {
                                ArrowRight: [0, 1],
                                ArrowLeft: [0, -1],
                                ArrowDown: [1, 0],
                                ArrowUp: [-1, 0],
                              } as Record<string, [number, number]>
                            )[e.key];
                            if (!delta) return;
                            e.preventDefault();
                            const rr = Math.max(
                                0,
                                Math.min(
                                  book.rowCount - 1,
                                  (delta[0] > 0 ? (m?.r1 ?? r) : r) + delta[0],
                                ),
                              ),
                              cl = Math.max(
                                0,
                                Math.min(
                                  book.colCount - 1,
                                  (delta[1] > 0 ? (m?.c1 ?? c) : c) + delta[1],
                                ),
                              );
                            const target =
                                book.merges[merged[rr * 50 + cl] ?? -1],
                              nr = target?.r0 ?? rr,
                              nc = target?.c0 ?? cl;
                            setPage(Math.floor(rr / 50));
                            setSelection([nr, nc]);
                            const scope = e.currentTarget.closest("table");
                            requestAnimationFrame(() =>
                              scope
                                ?.querySelector<HTMLButtonElement>(
                                  '[data-cell="' +
                                    letters(nc) +
                                    (nr + 1) +
                                    '"]',
                                )
                                ?.focus(),
                            );
                          }}
                        >
                          {cell?.text ?? ""}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!book.rowCount && <p>빈 시트입니다.</p>}
      </div>
      <nav className="sheet-tabs" aria-label="워크시트">
        {book.sheetNames.map((name, i) => (
          <button
            key={name}
            disabled={busy}
            aria-pressed={book.sheetIndex === i}
            onClick={() => {
              if (i !== book.sheetIndex) switchSheet(i);
            }}
          >
            {name}
          </button>
        ))}
      </nav>
      <footer>
        {book.rowCount > 50 && (
          <>
            <button disabled={!page} onClick={() => setPage((p) => p - 1)}>
              이전 50행
            </button>
            <span>
              {start + 1}–{end}행
            </span>
            <button
              disabled={end >= book.rowCount}
              onClick={() => setPage((p) => p + 1)}
            >
              다음 50행
            </button>
          </>
        )}
        {book.truncated && <span>앞 1,000행 × 50열 범위만 표시합니다.</span>}
      </footer>
    </section>
  );
}
