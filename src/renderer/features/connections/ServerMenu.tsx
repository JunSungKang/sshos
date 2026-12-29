import { useLayoutEffect } from "react";
import { useModalDialog } from "../../use-modal-dialog";

export type MenuAction = { label: string; run(): void; disabled?: boolean };

export function ServerMenu({ x, y, actions, close }: {
  x: number;
  y: number;
  actions: MenuAction[];
  close(): void;
}) {
  const box = useModalDialog();
  useLayoutEffect(() => {
    const node = box.current!;
    node.style.left = Math.max(6, Math.min(x, innerWidth - node.offsetWidth - 6)) + "px";
    node.style.top = Math.max(6, Math.min(y, innerHeight - node.offsetHeight - 6)) + "px";
  }, [box, x, y]);
  return (
    <dialog ref={box} aria-label="Server actions" className="server-actions-menu"
      onCancel={(e) => { e.preventDefault(); close(); }}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && e.repeat) e.preventDefault();
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1
          : e.key === "ArrowDown" ? (index + 1) % items.length
          : e.key === "ArrowUp" ? (index + items.length - 1) % items.length : null;
        if (next !== null) {
          e.preventDefault();
          items[next]?.focus();
        }
      }}
    >
      {actions.map((item) => (
        <button key={item.label} disabled={item.disabled} onClick={() => {
          close();
          item.run();
        }}>{item.label}</button>
      ))}
    </dialog>
  );
}
