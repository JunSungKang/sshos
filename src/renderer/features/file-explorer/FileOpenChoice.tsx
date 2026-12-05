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
      aria-label="파일 열기 형식 선택"
      onCancel={close}
    >
      <h2>{name}</h2>
      <p>{server}</p>
      <code>{path}</code>
      <p>
        파일 형식을 선택하세요. UTF-8 텍스트는 처음 256 KiB까지 바로 읽을 수
        있습니다. 큰 파일은 다음 부분을 이어서 볼 수 있고, 전체 크기가 2 MiB
        이하이면 편집할 수 있습니다.
      </p>
      <button onClick={openText}>텍스트로 열기</button>
      <button disabled={!downloadEnabled} onClick={download}>
        다운로드
      </button>
      <button onClick={close}>취소</button>
    </dialog>
  );
}
