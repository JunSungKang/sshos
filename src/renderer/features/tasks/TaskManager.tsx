import { errorCodeOf } from "../../../shared/errors";
import { ErrorPanel } from "../../ErrorPanel";
import { useEffect, useRef, useState } from "react";
import { TransferProgress } from "../transfers/TransferShelf";
import type { FileReceipt } from "../../../shared/receipts";
import type { RecordActionPreview, TaskPage } from "../../../shared/mutations";
import { RelayTaskList } from "../transfers/RelayTasks";
import { useRelayJobs } from "../transfers/RelayWorkspace";
const phaseLabels: Record<string, string> = {
  prepared: "Pending",
  dispatched: "Processing change",
  completed: "Complete",
  failed: "Failed",
  partial: "Partially complete · Review required",
  result_unknown: "Outcome needs review",
  queued: "Transfer queued",
  preparing: "Preparing transfer",
  transferring: "Transferring file",
  verifying: "Verifying content",
  finalize_intent_pending: "Finalizing destination file",
  finalizing: "Finalizing destination file",
  cancel_requested: "Canceling",
  interrupted: "Stopped",
  cancelled: "Canceled",
  skipped: "Skipped",
  dispatching: "Requesting execution",
  running: "Execution request accepted",
  stop_requested: "Stop request sent",
  stop_unconfirmed: "Stop outcome unconfirmed",
  exited: "Exit information and channel closure confirmed",
  cancelled_not_sent: "Canceled before execution",
  rejected: "Execution request rejected",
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
    <section className="task-manager" aria-label="Task manager">
      <h2>Task history</h2>
      {error && (
        <ErrorPanel error={error} phase={null} target={"Local task history"} />
      )}
      {page.rows.length === 0 && !jobs.length && <p>No tasks to display.</p>}
      <RelayTaskList />
      {page.rows.map((row) => (
        <article key={row.taskId}>
          <strong>
            {
              {
                mkdir: "Create folder",
                extract: "Extract archive",
                rename: "Rename",
                copy: "Copy",
                move: "Move",
                edit: "Save text",
                delete: "Delete",
                upload: "Upload",
                download: "Download",
                exec: "Run program",
                pty: "Terminal",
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
                Temporary file{" "}
                {row.cleanupState === "needed"
                  ? "Cleanup required"
                  : "Removal needs verification"}
              </p>
            )}
          {row.operation === "extract" && (row.phase === "partial" || row.phase === "result_unknown") && (
            <p>Some files may already exist in the destination. Check the folder contents.</p>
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
              Could not save the record. The observed outcome may differ from the saved record. New changes are locked.
            </p>
          )}
          {row.registering && (
            <p>Registering transfers. Cancellation is available once the batch is ready.</p>
          )}
          {row.cleanupPending && (
            <p className="file-warning">Awaiting connection cleanup · Slot reserved</p>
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
              Cancel transfer
            </button>
          )}
          {row.kind === "gui_exec" && (
            <button onClick={() => openExecution(row.taskId)}>
              Open output window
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
            Details
          </button>
          {row.unresolved ? (
            <button onClick={() => preview(row.taskId, "acknowledge")}>
              Acknowledge and close record
            </button>
          ) : row.terminal ? (
            <button onClick={() => preview(row.taskId, "forget")}>
              Delete local record
            </button>
          ) : null}
          {row.acknowledgedAt && (
            <small>Acknowledged · Original outcome preserved</small>
          )}
        </article>
      ))}
      {page.damagedIds.map((id) => (
        <article key={id}>
          <strong>Corrupt record</strong>
          <p>{id}</p>
          <button onClick={() => preview(id, "forget")}>
            Delete corrupt local record
          </button>
        </article>
      ))}
      <div className="task-pagination">
        <button
          disabled={previousOffsets.current.length === 0}
          onClick={() => setOffset(previousOffsets.current.pop() ?? 0)}
        >
          Previous page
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
          Next page
        </button>
      </div>
      {detail && (
        <dialog
          ref={detailModal}
          className="connection-dialog"
          aria-label="Task details"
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
                Temporary file {detail.tempPath}
                <br />
                Recorded phase {detail.stage}
                <br />
              </>
            )}
            Source {detail.source ?? "None"}
            <br />
            Destination {detail.destination ?? "None"}
          </p>
          <p>
            Last confirmed step: {detail.lastConfirmedPhase}
            {"exitObserved" in detail ? (
              <>
                <br />
                Working directory {detail.cwd ?? "Login shell default directory"}
                <br />
                Channel request {detail.channelAccepted ? "Accepted" : "Unconfirmed"} · Channel closure {detail.channelClosed ? "Confirmed" : "Unconfirmed"}
                <br />
                {detail.exitObserved
                  ? detail.exitCode !== null
                    ? `Exit code ${detail.exitCode}`
                    : `Exit signal ${detail.exitSignal}`
                  : "Exit information unconfirmed"}
              </>
            ) : (
              <>
                <br />
                {detail.kind === "file_mutation" && detail.operation === "edit"
                  ? "Temporary file check: "
                  : "Destination creation response: "}
                {detail.destinationCreated ? "Confirmed" : "Unconfirmed"}
                {detail.kind === "file_mutation" ? (
                  <>
                    <br />
                    {detail.operation === "extract"
                      ? "Operation preserves the original archive"
                      : (detail.operation === "edit" ? "Source replacement response: " : "Source removal response: ") +
                        (detail.sourceRemovalConfirmed ? "Confirmed" : "Unconfirmed")}
                  </>
                ) : (
                  <>
                    <br />
                    Transfer {detail.transferredBytes} / {detail.totalBytes} B
                    <br />
                    Verify content {detail.verifiedBytes} / {detail.totalBytes} B
                    <br />
                    Temporary file:{" "}
                    {
                      {
                        none: "Creation unconfirmed",
                        confirmed: "Removal confirmed",
                        needed: "Cleanup required",
                        unknown: "Removal needs verification",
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
                <p>Success acknowledged after timeout. The original outcome is retained.</p>
                <ul>
                  {detail.lateObservations!.map((row) => (
                    <li key={row.stage}>
                      {
                        {
                          mkdir_ack: "Folder creation response",
                          delete_ack: "Deletion response",
                          link_ack: "New name creation response",
                          source_removed: "Original name removal response",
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
            <p>Read from a recovery copy. The current state is unconfirmed.</p>
          )}
          <button onClick={() => setDetail(null)}>Close</button>
        </dialog>
      )}
      {confirmation && (
        <dialog
          ref={modal}
          className="connection-dialog"
          aria-label="Confirm record change"
          onCancel={() => setConfirmation(null)}
        >
          <h2>
            {confirmation.action === "acknowledge"
              ? "Acknowledge and close record"
              : "Delete local record"}
          </h2>
          <p>
            {confirmation.source}
            <br />
            {confirmation.destination}
          </p>
          <p>
            {confirmation.action === "acknowledge"
              ? "Check the remote and local files first. This releases restrictions on the path and preserves the original outcome and cleanup status."
              : "Delete the selected local task record. Remote files are preserved."}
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
            Confirm
          </button>
          <button onClick={() => setConfirmation(null)}>Cancel</button>
        </dialog>
      )}
    </section>
  );
}
