import { useEffect, useState } from "react";
import type { TransferShelf as Shelf } from "../../../shared/transfer-ui";
import { useRelayJobs } from "./RelayWorkspace";
import { RelayShelfCard, relayInFlight } from "./RelayTasks";
import { TransferMeter } from "./TransferMeter";
const transferLabels: Record<string, string> = {
  queued: "Transfer queued",
  preparing: "Preparing transfer",
  transferring: "Transferring",
  verifying: "Verifying content",
  finalize_intent_pending: "Creating final file",
  finalizing: "Creating final file",
  cancel_requested: "Canceling",
  completed: "Complete",
  failed: "Failed",
  interrupted: "Stopped",
  cancelled: "Canceled",
  result_unknown: "Outcome needs review",
  skipped: "Skipped",
};
export function TransferProgress({
  phase,
  total,
  transferred,
  verified,
  speed,
  compact = false,
  cleanupPending = false,
}: {
  phase: string;
  total: number;
  transferred: number;
  verified: number;
  speed: number | null;
  compact?: boolean;
  cleanupPending?: boolean;
}) {
  const phaseName = transferLabels[phase] ?? phase;
  return (
    <TransferMeter
      label={cleanupPending ? `${phaseName} · Waiting for connection cleanup` : phaseName}
      count={phase === "verifying" ? verified : transferred}
      total={total}
      speed={speed}
      compact={compact}
      measuring={
        phase === "transferring" ||
        phase === "verifying" ||
        (phase === "completed" && total > 0)
      }
    />
  );
}
export function TransferShelf({ openTasks }: { openTasks(): void }) {
  const { jobs, listError } = useRelayJobs();
  const relays = jobs.filter(
    (row) =>
      relayInFlight(row) && !["queued", "waiting_to_send"].includes(row.phase),
  );
  const relayQueued = jobs.filter((row) =>
    ["queued", "waiting_to_send"].includes(row.phase),
  ).length;
  const relayUnresolved = jobs.filter((row) => row.needsAttention).length;
  const relayFailed = jobs.filter((row) =>
    ["failed", "interrupted", "result_unknown"].includes(row.phase),
  ).length;
  const [snapshot, setSnapshot] = useState<Shelf>({
      active: [],
      queued: 0,
      registering: 0,
      unresolved: 0,
      failed: 0,
    }),
    [error, setError] = useState(""),
    [cancelError, setCancelError] = useState("");
  useEffect(() => {
    let alive = true,
      pending = false;
    const poll = async () => {
      if (pending) return;
      pending = true;
      try {
        const value = await window.sshOS.transfer.shelf();
        if (alive) {
          setSnapshot(value);
          setError("");
        }
      } catch {
        if (alive) setError("Could not check transfer status");
      } finally {
        pending = false;
      }
    };
    void poll();
    const timer = setInterval(() => {
      void poll();
    }, 250);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  const notice =
    cancelError || error || (listError ? "Could not check server-to-server copy status" : "");
  const idleLabel = relayQueued ? "Server-to-server copy queued" : "No active transfers";
  return (
    <aside className="transfers" aria-label="Transfer status">
      <strong>Transfer</strong>
      <div className="shelf-activity">
        {relays.slice(0, 2).map((job) => (
          <RelayShelfCard job={job} key={job.id} onError={setCancelError} />
        ))}
        {snapshot.active.length === 0 && relays.length === 0 ? (
          <span>{error || listError ? "Check the transfer list" : idleLabel}</span>
        ) : (
          snapshot.active.map((row) => (
            <div className="shelf-task" key={row.taskId}>
              <strong title={`${row.serverName} · ${row.name}`}>
                {row.serverName} · {row.name}
              </strong>
              <TransferProgress
                phase={row.phase}
                total={row.totalBytes}
                transferred={row.transferredBytes}
                verified={row.verifiedBytes}
                speed={row.bytesPerSecond}
                compact
                cleanupPending={row.cleanupPending}
              />
              <button
                disabled={!row.cancelable}
                onClick={() => {
                  void window.sshOS.transfer
                    .cancel(row.taskId)
                    .catch(() =>
                      setCancelError("Check Tasks to see whether cancellation was accepted."),
                    );
                }}
              >
                Cancel
              </button>
            </div>
          ))
        )}
      </div>
      <div className="shelf-summary">
        {notice && (
          <span role="status" title={notice}>{notice}</span>
        )}
        <span>
          Queued {snapshot.queued + relayQueued} · Registered {snapshot.registering}
        </span>
        <span>
          Failed/stopped {snapshot.failed + relayFailed} · Needs review{" "}
          {snapshot.unresolved + relayUnresolved}
        </span>
      </div>
      <button
        onClick={() => {
          setCancelError("");
          openTasks();
        }}
      >
        All tasks
      </button>
    </aside>
  );
}
