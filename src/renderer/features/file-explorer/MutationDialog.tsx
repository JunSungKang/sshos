import { ErrorPanel } from "../../ErrorPanel";
import { errorCodeOf } from "../../../shared/errors";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { archiveFolderName } from "../../../shared/files";
import type { MutationOperation, MutationPreview } from "../../../shared/mutations";
type DialogOperation = Exclude<MutationOperation, "copy" | "move">;
const names = {
  mkdir: "New folder",
  rename: "Rename",
  delete: "Delete",
  extract: "Extract archive",
};
const instructions: Record<DialogOperation, string> = {
  delete: "Permanently delete the selected items and all their contents. This bypasses the trash.",
  extract: "Keep the archive and extract its contents into a new folder. Extraction stops if the name already exists.",
  rename: "Stop if the new name already exists. Verify the source and destination after renaming.",
  mkdir: "Create a folder with mode 0700. Stop if the name already exists.",
};
export function MutationDialog({
  operation,
  targetToken,
  initialName,
  close,
  started,
}: {
  operation: DialogOperation;
  targetToken: string;
  initialName: string;
  close(): void;
  started(taskId: string): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(
    operation === "extract"
      ? (archiveFolderName(initialName) ?? "")
      : operation === "rename" ? initialName : "",
  );
  const [preview, setPreview] = useState<MutationPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (!preview)
        setPreview(
          await window.sshOS.file.previewMutation({
            operation,
            targetToken,
            ...(operation !== "delete" ? { name } : {}),
          }),
        );
      else {
        const id = await window.sshOS.file.startMutation(
          preview.confirmationToken,
        );
        started(id);
        close();
      }
    } catch (failure) {
      setError(errorCodeOf(failure));
      setPreview(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="connection-dialog"
      aria-label={`Confirm ${operation === "mkdir" ? "folder creation" : operation === "extract" ? "archive extraction" : operation}`}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(event) => {
          void submit(event);
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            (event.nativeEvent.isComposing || event.keyCode === 229)
          )
            event.preventDefault();
        }}
      >
        <h2>{names[operation]}</h2>
        {preview ? (
          <>
            <p>
              {preview.serverName} · {preview.username}@{preview.endpoint}
            </p>
            {preview.source && (
              <p>
                Source <code>{preview.source}</code>
              </p>
            )}
            {preview.destination && (
              <p>
                Destination <code>{preview.destination}</code>
              </p>
            )}
            <p>{instructions[operation]}</p>
            <p>Confirm within 60 seconds.</p>
          </>
        ) : operation !== "delete" ? (
          <label>
            {operation === "extract" ? "New extraction folder name" : "New name"}
            <input
              autoFocus
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        ) : (
          <p>{initialName} Check the server and full path.</p>
        )}
        {error && (
          <ErrorPanel
            error={error}
            phase={null}
            target={initialName || name || null}
          />
        )}
        <button disabled={busy} type="submit">
          {busy
            ? "Checking…"
            : preview
              ? "Confirm and start"
              : "Preview server and paths"}
        </button>
        <button type="button" disabled={busy} onClick={close}>
          Cancel
        </button>
      </form>
    </dialog>
  );
}
