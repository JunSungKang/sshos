import { useModalDialog } from "../../use-modal-dialog";
import { useEffect, useRef, useState } from "react";
import type { LicenseEntry, LicensePage } from "../../../shared/licenses";
export function LicenseDialog({ close }: { close: () => void }) {
  const dialog = useModalDialog(),
    sequence = useRef(0),
    [entries, setEntries] = useState<LicenseEntry[]>([]),
    [selected, setSelected] = useState("project"),
    [page, setPage] = useState<LicensePage | null>(null),
    [history, setHistory] = useState<number[]>([]),
    [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    void window.sshOS.settings
      .showLicenses()
      .then((value) => {
        if (alive) setEntries(value);
      })
      .catch(() => {
        if (alive) setError("Could not read the license list.");
      });
    return () => {
      alive = false;
      sequence.current++;
    };
  }, []);
  const read = (id: string, offset: number) => {
    const current = ++sequence.current;
    setError("");
    void window.sshOS.settings
      .licensePage(id, offset)
      .then((value) => {
        if (current === sequence.current) setPage(value);
      })
      .catch(() => {
        if (current === sequence.current)
          setError("Could not read the license text.");
      });
  };
  useEffect(() => {
    setPage(null);
    setHistory([]);
    read(selected, 0);
  }, [selected]);
  return (
    <dialog
      ref={dialog}
      className="diagnostics-dialog"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <h3>Open source licenses</h3>
      <label>
        Document{" "}
        <select
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
        >
          {entries.map((row) => (
            <option key={row.id} value={row.id}>
              {row.title} · {row.license}
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      <pre tabIndex={0}>{page?.text ?? "Reading"}</pre>
      <p role="status">
        {page
          ? `${page.offset}–${page.nextOffset ?? entries.find((row) => row.id === selected)?.bytes ?? ""} B`
          : "Preparing document"}
      </p>
      <button
        disabled={history.length === 0}
        onClick={() => {
          const next = [...history],
            offset = next.pop()!;
          setHistory(next);
          read(selected, offset);
        }}
      >
        Previous
      </button>
      <button
        disabled={page?.nextOffset == null}
        onClick={() => {
          if (page?.nextOffset != null) {
            setHistory([...history, page.offset]);
            read(selected, page.nextOffset);
          }
        }}
      >
        Next
      </button>
      <button onClick={close}>Close</button>
    </dialog>
  );
}
