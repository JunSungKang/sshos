import { errorCodeOf } from "../shared/errors";
import { ErrorPanel } from "./ErrorPanel";
import { useEffect, useRef, useState } from "react";
import type { ExecutionActionPreview } from "../shared/execution-ui";
export function ExecutionActionDialog({
  preview,
  close,
  hidden,
}: {
  preview: ExecutionActionPreview;
  close(): void;
  hidden?(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const apply = async (choice?: "hide" | "stop") => {
    if (busy) return;
    setBusy(true);
    try {
      await window.sshOS.execution.applyAction(
        preview.confirmationToken,
        choice,
      );
      if (choice === "hide") hidden?.();
      close();
    } catch (failure) {
      setError(errorCodeOf(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="connection-dialog"
      aria-label={
        preview.action === "close_window"
          ? "Close output window"
          : preview.action === "stop"
            ? "Confirm stop request"
            : "Confirm closing execution channel"
      }
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <h2>
        {preview.action === "close_window"
          ? "Close output window"
          : preview.action === "stop"
            ? "Request stop"
            : "Close channel"}
      </h2>
      <p>
        {preview.serverName} · {preview.endpoint}
      </p>
      <code>{preview.path}</code>
      <p>
        {preview.action === "close_window"
          ? "Closing this window keeps the program running and capturing output. Reopen its output from Tasks."
          : preview.action === "stop"
            ? "Send one TERM signal. The remote program may ignore it. No KILL signal will be sent automatically."
            : "Close the local channel. The remote program and its children may keep running. Without exit information, the outcome stays unknown."}
      </p>
      {error && (
        <ErrorPanel error={error} phase={preview.phase} target={preview.path} />
      )}
      {preview.action === "close_window" ? (
        <>
          <button
            disabled={busy}
            onClick={() => {
              void apply("hide");
            }}
          >
            Close window and keep running
          </button>
          <button
            disabled={busy || !preview.canStop}
            onClick={() => {
              void apply("stop");
            }}
          >
            Request stop
          </button>
          <button disabled={busy} onClick={close}>
            Keep window open
          </button>
        </>
      ) : (
        <>
          <button
            disabled={busy}
            onClick={() => {
              void apply();
            }}
          >
            {preview.action === "stop" ? "Send TERM" : "Close channel"}
          </button>
          <button disabled={busy} onClick={close}>
            Cancel
          </button>
        </>
      )}
    </dialog>
  );
}
