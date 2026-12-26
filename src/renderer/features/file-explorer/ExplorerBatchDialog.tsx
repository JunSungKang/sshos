import { useModalDialog } from "../../use-modal-dialog";
import { useEffect, useRef, useState } from "react";
import type { EntryView } from "../../../shared/files";
import { errorCodeOf } from "../../../shared/errors";
import { ErrorPanel } from "../../ErrorPanel";
export type PastePreview = Awaited<
  ReturnType<typeof window.sshOS.file.clipboardPreview>
>;
type DeletePreview = Awaited<
  ReturnType<typeof window.sshOS.file.deletePreview>
>;
export type BatchAction =
  | { kind: "paste"; preview: PastePreview }
  | { kind: "delete"; windowId: string; rows: EntryView[]; path: string }
  | { kind: "properties"; rows: EntryView[]; path: string };
export function ExplorerBatchDialog({
  action,
  server,
  close,
  refresh,
}: {
  action: BatchAction;
  server: string;
  close: () => void;
  refresh: (message: string) => void;
}) {
  const dialog = useModalDialog(),
    pending = useRef(false),
    alive = useRef(true);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [progress, setProgress] = useState(0);
  const rows =
    action.kind === "paste"
      ? action.preview.names
      : action.rows.map((row) => row.name);
  const directory =
    action.kind === "paste" ? action.preview.directory : action.path;
  const title =
    action.kind === "paste"
      ? "Paste"
      : action.kind === "delete"
        ? "Permanently delete multiple items"
        : "Selected item properties";
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [deletion, setDeletion] = useState<DeletePreview | null>(null);
  useEffect(() => {
    if (action.kind !== "delete") return;
    let current = true;
    const inspect = async () => {
      try {
        const tokens = action.rows.map((row) => {
          if (!row.entryToken) throw new Error("TOKEN_EXPIRED");
          return row.entryToken;
        });
        const preview = await window.sshOS.file.deletePreview(
          action.windowId,
          tokens,
        );
        if (
          preview.directory !== action.path ||
          preview.count !== action.rows.length ||
          preview.names.length !== action.rows.length ||
          preview.names.some((name, index) => name !== action.rows[index]?.name)
        )
          throw new Error("SOURCE_CHANGED");
        if (current) setDeletion(preview);
      } catch (failure) {
        if (current) setError(errorCodeOf(failure));
      }
    };
    void inspect();
    return () => {
      current = false;
    };
  }, [action]);
  async function confirm() {
    if (
      pending.current ||
      action.kind === "properties" ||
      (action.kind === "delete" && !deletion)
    )
      return;
    pending.current = true;
    setBusy(true);
    setError("");
    let completed = 0;
    try {
      const result =
        action.kind === "paste"
          ? await window.sshOS.file.clipboardApply(action.preview.id)
          : await window.sshOS.file.deleteApply(deletion!.id);
      completed = result.completed;
      if (result.errorCode) throw new Error(result.errorCode);
      if (alive.current) {
        close();
        refresh(`Completed ${completed} operations`);
      }
    } catch (failure) {
      if (alive.current) {
        setError(errorCodeOf(failure));
        setProgress(completed);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const exit = () => {
    close();
    if (error)
      refresh(`Completed ${progress} items and refreshed the current folder.`);
  };
  return (
    <dialog
      className="connection-dialog office-batch"
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) exit();
      }}
    >
      <h2>{title}</h2>
      <p>{server}</p>
      <code>{directory}</code>
      <p>{rows.length} items</p>
      <ul>
        {rows.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
      {action.kind === "delete" && (
        <p>Permanently delete the selected items and their contents.</p>
      )}
      {action.kind === "paste" && (
        <p>
          {action.preview.mode === "cut" ? "Move" : "Copy"} Check the destination folder and selected items.
        </p>
      )}
      {action.kind === "properties" && (
        <p>
          Folder {action.rows.filter((r) => r.type === "directory").length} · Total selected file size{" "}
          {action.rows
            .reduce((n, r) => n + (r.type === "file" ? (r.size ?? 0) : 0), 0)
            .toLocaleString("en-US")}{" "}
          B
        </p>
      )}
      {busy && <p role="status">Working on server…</p>}
      {action.kind === "delete" && !deletion && !error && (
        <p role="status">Checking items to delete on server…</p>
      )}
      {error && (
        <>
          <p>
            {progress} / {rows.length} completed
          </p>
          <ErrorPanel error={error} phase={null} target={null} />
        </>
      )}
      {action.kind !== "properties" && !error && (
        <button
          type="button"
          disabled={busy || (action.kind === "delete" && !deletion)}
          onClick={() => void confirm()}
        >
          Confirm and start
        </button>
      )}
      <button type="button" disabled={busy} onClick={exit}>
        {action.kind === "properties" || error ? "Close" : "Cancel"}
      </button>
    </dialog>
  );
}
