import { errorCodeOf } from "../../../shared/errors";
import { ErrorPanel } from "../../ErrorPanel";
import { useEffect, useRef, useState } from "react";
import type { TerminalPastePreview } from "../../../shared/terminal-ui";
import { visibleFilePaste, visiblePaste } from "../../terminal-clipboard";
export function TerminalPasteDialog({
  preview,
  confirm,
  cancel,
}: {
  preview: TerminalPastePreview;
  confirm(): Promise<void>;
  cancel(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const file = preview.fileBracketed !== null;
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
    if (file) cancelButton.current?.focus();
  }, [file]);
  return (
    <dialog
      ref={dialog}
      className="connection-dialog terminal-paste-dialog"
      aria-label="Confirm terminal paste"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) cancel();
      }}
    >
      <h2>
        {file ? "Insert text file into" : "Paste into"} {preview.terminalName}
      </h2>
      <p>
        {preview.serverName} · {preview.endpoint}
      </p>
      <p>
        {preview.byteLength.toLocaleString("en-US")} UTF-8 bytes · ␍=CR, ␊=LF, ␉=TAB. Text is sent as shown without adding a newline.
      </p>
      {file && (
        <p>
          {preview.text.split("\n").length -
            Number(preview.text.endsWith("\n"))}
          lines · Final newline {preview.text.endsWith("\n") ? "Present" : "None"} · Bracketed paste {preview.fileBracketed ? "On" : "Off"} · ␠=space
        </p>
      )}
      {file && (
        <p>
          Literal marker characters and other whitespace are shown as Unicode code points. Backslashes are doubled.
        </p>
      )}
      <pre>
        {file ? visibleFilePaste(preview.text) : visiblePaste(preview.text)}
      </pre>
      <p>
        This paste is tied to this server and terminal. Pasting into a remote shell may run commands.
      </p>
      {error && (
        <ErrorPanel error={error} phase={null} target={preview.terminalName} />
      )}
      <button
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void confirm()
            .catch((failure) => {
              setError(errorCodeOf(failure));
            })
            .finally(() => setBusy(false));
        }}
      >
        {busy
          ? "Waiting to send input…"
          : file
            ? "Send to this terminal"
            : "Confirm and paste"}
      </button>
      <button ref={cancelButton} disabled={busy} onClick={cancel}>
        Cancel
      </button>
    </dialog>
  );
}
