import { errorCodeOf } from "../../../shared/errors";
import { ErrorPanel } from "../../ErrorPanel";
import { useEffect, useRef, useState } from "react";
import { TransferProgress } from "../transfers/TransferShelf";
import type { FileReceipt } from "../../../shared/receipts";
import type { RecordActionPreview, TaskPage } from "../../../shared/mutations";
import { RelayTaskList } from "../transfers/RelayTasks";
import { useRelayJobs } from "../transfers/RelayWorkspace";
const phaseLabels: Record<string, string> = {
  prepared: "대기·준비",
  dispatched: "변경 요청 처리 중",
  completed: "완료",
  failed: "실패",
  partial: "일부 처리 · 확인 필요",
  result_unknown: "결과 확인 필요",
  queued: "전송 대기",
  preparing: "전송 준비 중",
  transferring: "파일 전송 중",
  verifying: "내용 확인 중",
  finalize_intent_pending: "최종 파일 생성 준비·처리 중",
  finalizing: "최종 파일 생성 준비·처리 중",
  cancel_requested: "취소 처리 중",
  interrupted: "중단됨",
  cancelled: "취소됨",
  skipped: "건너뜀",
  dispatching: "실행 요청 중",
  running: "실행 요청 수락",
  stop_requested: "중지 요청 전송",
  stop_unconfirmed: "중지 결과 확인 못함",
  exited: "종료정보 및 채널 종료 확인",
  cancelled_not_sent: "실행 전 취소",
  rejected: "실행 요청 거절",
};
export function TaskManager({
  openExecution,
}: {
  openExecution(id: string): void;
}) {
  const { jobs } = useRelayJobs();
  const [page, setPage] = useState<TaskPage>({
    rows: [],
    nextOffset: null,
    damagedIds: [],
  });
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<
    | (Exclude<FileReceipt, { kind: "server_relay" }> & {
        recordError?: boolean;
      })
    | null
  >(null);
  const [confirmation, setConfirmation] = useState<RecordActionPreview | null>(
    null,
  );
  const modal = useRef<HTMLDialogElement>(null);
  const detailModal = useRef<HTMLDialogElement>(null);
  const previousOffsets = useRef<number[]>([]);
  const refresh = () =>
    window.sshOS.task
      .list(offset)
      .then(setPage)
      .catch((failure) => setError(errorCodeOf(failure)));
  useEffect(() => {
    let alive = true;
    const update = () => {
      void window.sshOS.task
        .list(offset)
        .then((value) => {
          if (alive) setPage(value);
        })
        .catch((failure) => {
          if (alive) setError(errorCodeOf(failure));
        });
    };
    update();
    const timer = setInterval(update, 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [offset]);
  useEffect(() => {
    if (confirmation) modal.current?.showModal();
  }, [confirmation]);
  useEffect(() => {
    if (detail) detailModal.current?.showModal();
  }, [detail]);
  const preview = (id: string, action: "acknowledge" | "forget") => {
    void window.sshOS.task
      .previewRecordAction(id, action)
      .then(setConfirmation)
      .catch((failure) => setError(errorCodeOf(failure)));
  };
  return (
    <section className="task-manager" aria-label="작업 관리자">
      <h2>작업 기록</h2>
      {error && (
        <ErrorPanel error={error} phase={null} target={"로컬 작업 기록"} />
      )}
      {page.rows.length === 0 && !jobs.length && <p>표시할 작업이 없습니다.</p>}
      <RelayTaskList />
      {page.rows.map((row) => (
        <article key={row.taskId}>
          <strong>
            {
              {
                mkdir: "폴더 생성",
                extract: "압축 해제",
                rename: "이름 변경",
                copy: "복사",
                move: "이동",
                edit: "텍스트 저장",
                delete: "삭제",
                upload: "업로드",
                download: "다운로드",
                exec: "프로그램 실행",
                pty: "터미널",
              }[row.operation]
            }{" "}
            · {row.serverName}
          </strong>
          <span className="task-phase">{phaseLabels[row.phase]}</span>
          {row.kind === "file_transfer" && (
            <TransferProgress
              phase={row.phase}
              total={row.totalBytes!}
              transferred={row.transferredBytes!}
              verified={row.verifiedBytes!}
              speed={row.bytesPerSecond}
            />
          )}
          <p>
            {row.source ?? row.destination}
            {row.source && row.destination ? ` → ${row.destination}` : ""}
          </p>
          {row.cleanupState &&
            ["needed", "unknown"].includes(row.cleanupState) && (
              <p className="file-warning">
                임시 파일{" "}
                {row.cleanupState === "needed"
                  ? "정리 필요"
                  : "제거 결과 확인 필요"}
              </p>
            )}
          {row.operation === "extract" && (row.phase === "partial" || row.phase === "result_unknown") && (
            <p>대상 폴더에 일부 파일이 있을 수 있습니다. 폴더의 내용을 확인하세요.</p>
          )}
          {row.errorCode && (
            <ErrorPanel
              error={row.errorCode}
              download={row.operation === "download"}
              phase={row.lastConfirmedPhase}
              target={
                row.source && row.destination
                  ? `${row.source} -> ${row.destination}`
                  : (row.source ?? row.destination)
              }
              {...(row.phase === "result_unknown"
                ? { outcome: "unknown" as const }
                : row.kind === "file_mutation" &&
                    row.operation === "rename" &&
                    row.phase === "partial"
                  ? { outcome: "partial_rename" as const }
                  : {})}
            />
          )}
          {row.recordError && (
            <p className="file-warning">
              기록 저장 실패 · 관측한 결과와 디스크 기록이 다를 수 있습니다. 새
              변경 작업은 잠겼습니다.
            </p>
          )}
          {row.registering && (
            <p>등록 중 · 전송 묶음 준비가 끝나면 취소할 수 있습니다.</p>
          )}
          {row.cleanupPending && (
            <p className="file-warning">연결 정리 확인 대기 · 슬롯 유지</p>
          )}
          {row.cancelable && (
            <button
              onClick={() => {
                void window.sshOS.transfer
                  .cancel(row.taskId)
                  .then(refresh)
                  .catch((failure) => setError(errorCodeOf(failure)));
              }}
            >
              전송 취소
            </button>
          )}
          {row.kind === "gui_exec" && (
            <button onClick={() => openExecution(row.taskId)}>
              출력 창 열기
            </button>
          )}
          <button
            onClick={() => {
              void window.sshOS.task
                .inspect(row.taskId)
                .then((receipt) => {
                  if (receipt.kind !== "server_relay") setDetail(receipt);
                })
                .catch((failure) => setError(errorCodeOf(failure)));
            }}
          >
            상세
          </button>
          {row.unresolved ? (
            <button onClick={() => preview(row.taskId, "acknowledge")}>
              확인 후 기록 닫기
            </button>
          ) : row.terminal ? (
            <button onClick={() => preview(row.taskId, "forget")}>
              로컬 기록 삭제
            </button>
          ) : null}
          {row.acknowledgedAt && (
            <small>사용자 확인됨 · 원래 결과 상태 보존</small>
          )}
        </article>
      ))}
      {page.damagedIds.map((id) => (
        <article key={id}>
          <strong>기록 손상</strong>
          <p>{id}</p>
          <button onClick={() => preview(id, "forget")}>
            손상된 로컬 기록 삭제
          </button>
        </article>
      ))}
      <div className="task-pagination">
        <button
          disabled={previousOffsets.current.length === 0}
          onClick={() => setOffset(previousOffsets.current.pop() ?? 0)}
        >
          이전 페이지
        </button>
        <button
          disabled={page.nextOffset === null}
          onClick={() => {
            if (page.nextOffset !== null) {
              previousOffsets.current.push(offset);
              setOffset(page.nextOffset);
            }
          }}
        >
          다음 페이지
        </button>
      </div>
      {detail && (
        <dialog
          ref={detailModal}
          className="connection-dialog"
          aria-label="작업 상세"
          onCancel={() => setDetail(null)}
        >
          <h2>{phaseLabels[detail.phase]}</h2>
          <p>
            {detail.endpointSnapshot.name} · {detail.endpointSnapshot.username}@
            {detail.endpointSnapshot.endpoint}
          </p>
          <code>{detail.hostKeyFingerprint}</code>
          <p>
            {detail.kind === "file_mutation" && detail.operation === "edit" && (
              <>
                임시 파일 {detail.tempPath}
                <br />
                저장 단계 {detail.stage}
                <br />
              </>
            )}
            원본 {detail.source ?? "없음"}
            <br />
            대상 {detail.destination ?? "없음"}
          </p>
          <p>
            마지막 확인 단계: {detail.lastConfirmedPhase}
            {"exitObserved" in detail ? (
              <>
                <br />
                실행 위치 {detail.cwd ?? "로그인 셸 기본 위치"}
                <br />
                채널 요청 {detail.channelAccepted ? "수락됨" : "미확인"} · 채널
                종료 {detail.channelClosed ? "확인" : "미확인"}
                <br />
                {detail.exitObserved
                  ? detail.exitCode !== null
                    ? `종료 코드 ${detail.exitCode}`
                    : `종료 신호 ${detail.exitSignal}`
                  : "종료 정보 미확인"}
              </>
            ) : (
              <>
                <br />
                {detail.kind === "file_mutation" && detail.operation === "edit"
                  ? "임시 파일 확인: "
                  : "대상 생성 응답: "}
                {detail.destinationCreated ? "확인" : "미확인"}
                {detail.kind === "file_mutation" ? (
                  <>
                    <br />
                    {detail.operation === "extract"
                      ? "원본 압축 파일 보존 작업"
                      : (detail.operation === "edit" ? "원본 교체 응답: " : "원본 제거 응답: ") +
                        (detail.sourceRemovalConfirmed ? "확인" : "미확인")}
                  </>
                ) : (
                  <>
                    <br />
                    전송 {detail.transferredBytes} / {detail.totalBytes} byte
                    <br />
                    내용 확인 {detail.verifiedBytes} / {detail.totalBytes} byte
                    <br />
                    임시 파일:{" "}
                    {
                      {
                        none: "생성 확인 없음",
                        confirmed: "제거 확인",
                        needed: "정리 필요",
                        unknown: "제거 결과 확인 필요",
                      }[detail.cleanupState]
                    }
                  </>
                )}
              </>
            )}
          </p>
          {detail.kind === "file_mutation" &&
            Boolean(detail.lateObservations?.length) && (
              <div className="file-warning">
                <p>시간 초과 후 성공 ACK 관측 · 원래 결과 상태를 유지합니다.</p>
                <ul>
                  {detail.lateObservations!.map((row) => (
                    <li key={row.stage}>
                      {
                        {
                          mkdir_ack: "폴더 생성 응답",
                          delete_ack: "삭제 응답",
                          link_ack: "새 이름 생성 응답",
                          source_removed: "원본 이름 제거 응답",
                        }[row.stage]
                      }{" "}
                      · {row.at}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          {detail.errorCode && (
            <ErrorPanel
              error={detail.errorCode}
              download={
                detail.kind === "file_transfer" &&
                detail.direction === "download"
              }
              phase={detail.lastConfirmedPhase}
              target={
                detail.source && detail.destination
                  ? `${detail.source} -> ${detail.destination}`
                  : (detail.source ?? detail.destination)
              }
              {...(detail.phase === "result_unknown"
                ? { outcome: "unknown" as const }
                : detail.kind === "file_mutation" &&
                    detail.operation === "rename" &&
                    detail.phase === "partial"
                  ? { outcome: "partial_rename" as const }
                  : {})}
            />
          )}
          {detail.recoveryUncertain && (
            <p>복구본에서 읽어 최신 상태를 확정할 수 없습니다.</p>
          )}
          <button onClick={() => setDetail(null)}>닫기</button>
        </dialog>
      )}
      {confirmation && (
        <dialog
          ref={modal}
          className="connection-dialog"
          aria-label="기록 변경 확인"
          onCancel={() => setConfirmation(null)}
        >
          <h2>
            {confirmation.action === "acknowledge"
              ? "확인 후 기록 닫기"
              : "로컬 기록 삭제"}
          </h2>
          <p>
            {confirmation.source}
            <br />
            {confirmation.destination}
          </p>
          <p>
            {confirmation.action === "acknowledge"
              ? "원격·로컬 파일의 실제 상태를 확인한 후 진행하세요. 원래 작업 결과와 정리 상태를 보존하며 해당 경로의 새 작업 제한을 해제합니다."
              : "선택한 로컬 작업 기록을 삭제합니다. 원격 파일은 삭제하지 않습니다."}
          </p>
          <button
            onClick={() => {
              const token = confirmation.confirmationToken;
              setConfirmation(null);
              void window.sshOS.task
                .applyRecordAction(token)
                .then(refresh)
                .catch((failure) => setError(errorCodeOf(failure)));
            }}
          >
            확인
          </button>
          <button onClick={() => setConfirmation(null)}>취소</button>
        </dialog>
      )}
    </section>
  );
}
