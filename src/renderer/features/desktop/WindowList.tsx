import { useEffect, useRef } from "react";
import type { WindowModel } from "../../../shared/windows";
export function WindowList({
  rows,
  title,
  select,
  closeWindow,
  dismiss,
}: {
  rows: WindowModel[];
  title(row: WindowModel): string;
  select(id: string): void;
  closeWindow(row: WindowModel): void;
  dismiss(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="window-list-dialog"
      aria-label="Open windows"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <h2>Window limit reached</h2>
      <p>
        You can open 12 windows in total, including up to 6 file windows and 4 viewers. Select an open window or close one and try again.
      </p>
      <ul>
        {rows.map((row) => (
          <li key={row.windowId}>
            <span>
              {title(row)}
              {row.mode === "minimized" ? " · Minimized" : ""}
            </span>
            <button onClick={() => select(row.windowId)}>Go to window</button>
            <button onClick={() => closeWindow(row)}>Close this window</button>
          </li>
        ))}
      </ul>
      <button onClick={dismiss}>Close list</button>
    </dialog>
  );
}
