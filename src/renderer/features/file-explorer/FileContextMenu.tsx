import { useLayoutEffect, useRef } from "react";
export function FileContextMenu({
  x,
  y,
  close,
  actions,
}: {
  x: number;
  y: number;
  close(): void;
  actions: { label: string; disabled?: boolean; run(): void }[];
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = menu.current!;
    const previousFocus = document.activeElement;
    node.showPopover();
    node.style.left = `${Math.max(8, Math.min(x, window.innerWidth - node.offsetWidth - 8))}px`;
    node.style.top = `${Math.max(8, Math.min(y, window.innerHeight - node.offsetHeight - 8))}px`;
    node.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const outside = (e: PointerEvent) => {
      if (!node.contains(e.target as Node)) close();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", close);
    return () => {
      const returnFocus = node.contains(document.activeElement);
      node.hidePopover();
      if (
        returnFocus &&
        previousFocus instanceof HTMLElement &&
        previousFocus.isConnected
      )
        previousFocus.focus({ preventScroll: true });
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", close);
    };
  }, []);
  const invoke = (fn: () => void) => () => {
    close();
    fn();
  };
  return (
    <div
      ref={menu}
      popover="manual"
      role="menu"
      aria-label="File operations"
      className="file-context-menu"
      style={{
        inset: "auto",
        left: x,
        top: y,
        margin: 0,
        maxHeight: "calc(100dvh - 16px)",
        overflowY: "auto",
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const buttons = [
            ...menu.current!.querySelectorAll<HTMLButtonElement>(
              "button:not(:disabled)",
            ),
          ];
          const index = buttons.indexOf(
            document.activeElement as HTMLButtonElement,
          );
          buttons[
            (index + (e.key === "ArrowDown" ? 1 : buttons.length - 1)) %
              buttons.length
          ]?.focus();
        }
      }}
    >
      {actions.map((action) => (
        <button
          key={action.label}
          role="menuitem"
          disabled={action.disabled}
          onClick={invoke(action.run)}
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}
