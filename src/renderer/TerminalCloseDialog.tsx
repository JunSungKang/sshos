import { errorCodeOf } from "../shared/errors";
import { ErrorPanel } from "./ErrorPanel";
import { useEffect, useRef, useState } from "react";
import type { TerminalClosePreview } from "../shared/terminal-ui";
export function TerminalCloseDialog({
  preview,
  close,
  done,
}: {
  preview: TerminalClosePreview;
  close(): void;
  done(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="connection-dialog"
      aria-label="Close terminal session"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <h2>{preview.terminalName} Close session</h2>
      <p>
        {preview.serverName} · {preview.endpoint}
      </p>
      <p>
        Close this channel and stop local input. Remote programs and their children may keep running. Without exit information, the outcome is recorded as unknown.
      </p>
      {error && (
        <ErrorPanel error={error} phase={null} target={preview.terminalName} />
      )}
      <button
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void window.sshOS.terminal
            .close(preview.confirmationToken)
            .then(() => {
              done();
              close();
            })
            .catch((failure) => setError(errorCodeOf(failure)))
            .finally(() => setBusy(false));
        }}
      >
        Close session
      </button>
      <button disabled={busy} onClick={close}>
        Keep
      </button>
    </dialog>
  );
}
