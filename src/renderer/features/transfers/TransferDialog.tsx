import { useModalDialog } from "../../use-modal-dialog";
import { ErrorPanel } from "../../ErrorPanel";
import { errorCodeOf } from "../../../shared/errors";
import { useEffect, useRef, useState } from "react";
import type {
  TransferPreviewPage,
  TransferPreviewRow,
} from "../../../shared/transfer-preview";
import { scheduleFilePage } from "../file-explorer/file-page-scheduler";
const errorCode = errorCodeOf;
export function TransferDialog({
  id,
  close,
  started,
}: {
  id: string;
  close(): void;
  started(ids: string[]): void;
}) {
  const dialog = useModalDialog(),
    alive = useRef(true),
    reading = useRef(false),
    operation = useRef(false);
  const [page, setPage] = useState<TransferPreviewPage | null>(null),
    [rows, setRows] = useState<TransferPreviewRow[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [drafts, setDrafts] = useState<Record<number, string>>({});
  const refresh = async () => {
    if (reading.current || operation.current) return;
    reading.current = true;
    try {
      let offset: number | null = 0,
        all: TransferPreviewRow[] = [],
        header: TransferPreviewPage | null = null;
      while (offset !== null) {
        const value = await scheduleFilePage(() =>
          window.sshOS.transfer.getPreview(id, offset!),
        );
        if (!alive.current) return;
        if (header && header.revision !== value.revision) return;
        header = value;
        all = all.concat(value.rows);
        offset = value.nextOffset;
      }
      if (alive.current && header) {
        setPage(header);
        setRows(all);
      }
    } catch (failure) {
      if (alive.current) setError(errorCode(failure));
    } finally {
      reading.current = false;
    }
  };
  useEffect(() => {
    alive.current = true;
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, 500);
    return () => {
      alive.current = false;
      clearInterval(timer);
      void window.sshOS.transfer.releasePreview(id).catch(() => {});
    };
  }, [id]);
  const update = async (
    row: TransferPreviewRow,
    change: { name?: string; selected?: boolean },
  ) => {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError("");
    setPage((value) => (value ? { ...value, confirmationToken: null } : null));
    try {
      await window.sshOS.transfer.updatePreview(id, row.index, change);
      if (change.name !== undefined)
        setDrafts((value) => {
          const copy = { ...value };
          delete copy[row.index];
          return copy;
        });
    } catch (failure) {
      if (alive.current) setError(errorCode(failure));
    } finally {
      operation.current = false;
      if (alive.current) {
        setBusy(false);
        void refresh();
      }
    }
  };
  const hasDraft = rows.some(
    (row) => drafts[row.index] !== undefined && drafts[row.index] !== row.name,
  );
  const start = async () => {
    if (operation.current || !page?.confirmationToken || hasDraft) return;
    operation.current = true;
    setBusy(true);
    setError("");
    const token = page.confirmationToken;
    setPage((value) => (value ? { ...value, confirmationToken: null } : null));
    try {
      const ids = await window.sshOS.transfer.start(token);
      if (alive.current) {
        started(ids);
        close();
      }
    } catch (failure) {
      if (alive.current) setError(errorCode(failure));
    } finally {
      operation.current = false;
      if (alive.current) setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="connection-dialog transfer-dialog"
      aria-label="Confirm file transfer"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
      onKeyDown={(event) => {
        if (
          event.key === "Enter" &&
          (event.nativeEvent.isComposing || event.keyCode === 229)
        )
          event.preventDefault();
      }}
    >
      <h2>{page?.direction === "download" ? "Download" : "Upload"} Confirm</h2>
      {page && (
        <>
          <p>
            {page.serverName} · {page.endpoint}
          </p>
          <code>{page.hostKeyFingerprint}</code>
          <p>
            Review all items. Rename or deselect any item with a name conflict.
          </p>
        </>
      )}
      <div className="transfer-candidates" aria-label="Transfer items">
        {rows.map((row) => (
          <article key={row.index} data-transfer-index={row.index}>
            <label className="transfer-select">
              <input
                type="checkbox"
                aria-label={`Select ${row.name} for transfer`}
                checked={row.selected}
                disabled={busy || page?.status !== "ready"}
                onChange={(event) => {
                  void update(row, { selected: event.target.checked });
                }}
              />
              <strong>{row.name}</strong>
              <span>
                {
                  {
                    checking: "Checking",
                    valid: "Valid",
                    conflict: "Name conflict",
                    unsupported: "Unsupported",
                  }[row.status]
                }
              </span>
            </label>
            <p>
              Source {row.sourceLabel}
              <br />
              Destination {row.destinationLabel}
              <br />
              {row.size === null
                ? "Size unknown"
                : `${row.size.toLocaleString("en-US")} B`}
            </p>
            {row.errorCode && (
              <ErrorPanel
                error={row.errorCode}
                phase={null}
                target={`${row.sourceLabel} -> ${row.destinationLabel}`}
              />
            )}
            <div className="transfer-rename">
              <input
                aria-label={`Destination name for item ${row.index + 1}`}
                value={drafts[row.index] ?? row.name}
                disabled={busy || page?.status !== "ready"}
                onChange={(event) =>
                  setDrafts((value) => ({
                    ...value,
                    [row.index]: event.target.value,
                  }))
                }
              />
              <button
                disabled={
                  busy ||
                  page?.status !== "ready" ||
                  drafts[row.index] === undefined ||
                  drafts[row.index] === row.name
                }
                onClick={() => {
                  void update(row, { name: drafts[row.index]! });
                }}
              >
                Apply name
              </button>
            </div>
          </article>
        ))}
      </div>
      <p>
        sshOS reads back the entire file to verify its SHA-256 hash. Upload verification uses additional network traffic and time. Existing files are preserved.
      </p>
      {page?.expiresAt && (
        <p>Confirmation expires at {new Date(page.expiresAt).toLocaleTimeString("en-US")}</p>
      )}
      {(error || page?.errorCode) && (
        <ErrorPanel
          error={error || page?.errorCode}
          phase={null}
          target={page?.serverName ?? null}
        />
      )}
      <button
        disabled={
          busy ||
          page?.status !== "ready" ||
          !page.confirmationToken ||
          hasDraft
        }
        onClick={() => {
          void start();
        }}
      >
        {busy
          ? "Registering changes and transfers…"
          : page?.status === "checking"
            ? "Checking items…"
            : `Transfer ${page?.selectedCount ?? 0} valid item${page?.selectedCount === 1 ? "" : "s"} · Skip ${(page?.total ?? 0) - (page?.selectedCount ?? 0)}`}
      </button>
      <button disabled={busy} onClick={close}>
        Cancel all
      </button>
    </dialog>
  );
}
