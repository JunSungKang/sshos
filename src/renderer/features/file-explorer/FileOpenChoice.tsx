import { useEffect, useRef } from "react";
export function FileOpenChoice({
  name,
  path,
  server,
  openText,
  download,
  downloadEnabled,
  close,
}: {
  name: string;
  path: string;
  server: string;
  openText(): void;
  download(): void;
  downloadEnabled: boolean;
  close(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="connection-dialog"
      aria-label="Choose how to open this file"
      onCancel={close}
    >
      <h2>{name}</h2>
      <p>{server}</p>
      <code>{path}</code>
      <p>
        Choose a file type. Read UTF-8 text in 256 KiB pages. Files up to 2 MiB can be opened in full for editing.
      </p>
      <button onClick={openText}>Open as text</button>
      <button disabled={!downloadEnabled} onClick={download}>
        Download
      </button>
      <button onClick={close}>Cancel</button>
    </dialog>
  );
}
