import { useLayoutEffect, useRef } from "react";

// Close while the native dialog is still mounted so Chromium can restore
// focus to its opener. Removing an open dialog strands focus on the body.
export function useModalDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return dialog;
}
