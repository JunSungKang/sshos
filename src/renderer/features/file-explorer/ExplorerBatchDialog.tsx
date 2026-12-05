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
  const dialog = useRef<HTMLDialogElement>(null),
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
      ? "붙여넣기"
      : action.kind === "delete"
        ? "여러 항목 영구 삭제"
        : "선택 항목 속성";
  useEffect(() => {
    alive.current = true;
    dialog.current?.showModal();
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
        refresh(`${completed}개 작업 완료`);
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
      refresh(`${progress}개 완료 · 현재 폴더의 항목을 다시 조회했습니다.`);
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
      <p>{rows.length}개 항목</p>
      <ul>
        {rows.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
      {action.kind === "delete" && (
        <p>선택한 항목과 하위 파일을 영구 삭제합니다.</p>
      )}
      {action.kind === "paste" && (
        <p>
          {action.preview.mode === "cut" ? "이동" : "복사"} 대상 폴더와 항목을
          확인하세요.
        </p>
      )}
      {action.kind === "properties" && (
        <p>
          폴더 {action.rows.filter((r) => r.type === "directory").length}개 ·
          선택한 파일 용량 합계{" "}
          {action.rows
            .reduce((n, r) => n + (r.type === "file" ? (r.size ?? 0) : 0), 0)
            .toLocaleString()}{" "}
          B
        </p>
      )}
      {busy && <p role="status">서버에서 작업 중…</p>}
      {action.kind === "delete" && !deletion && !error && (
        <p role="status">서버에서 삭제 대상 확인 중…</p>
      )}
      {error && (
        <>
          <p>
            {progress} / {rows.length}개 완료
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
          확인하고 작업 시작
        </button>
      )}
      <button type="button" disabled={busy} onClick={exit}>
        {action.kind === "properties" || error ? "닫기" : "취소"}
      </button>
    </dialog>
  );
}
