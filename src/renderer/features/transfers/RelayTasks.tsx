import { useEffect, useRef, useState } from "react";
import { userMessage } from "../../../shared/errors";
import type { RelayView } from "../../../shared/relay";
import { RelayEndpointLabel } from "./RelayDialog";
import { useRelayActions, useRelayJobs } from "./RelayWorkspace";
import { TransferMeter } from "./TransferMeter";

const phaseLabel: Record<RelayView["phase"], string> = {
  queued: "Transfer queued",
  receiving: "Downloading from source",
  verifying_local: "Verifying local staging file",
  waiting_to_send: "Waiting to upload",
  sending: "Uploading to destination",
  verifying_remote: "Reading back and verifying at destination",
  publishing: "Creating final file at destination",
  completed: "Copy complete",
  failed: "Failed",
  interrupted: "Stopped",
  result_unknown: "Outcome needs review",
  cancelled: "Canceled",
  waiting_for_space: "Recheck local staging space",
};
const cleanupLabel: Record<RelayView["localCleanup"], string> = {
  none: "No confirmed cleanup target",
  needed: "Cleanup required",
  unknown: "Cleanup needs verification",
  confirmed: "Cleanup complete",
};
const confirmedLabels: Record<string, string> = {
  ...phaseLabel,
  accepted: "Copy request accepted",
  temp_created: "Temporary file creation confirmed",
  bytes_and_handles_closed: "Byte transfer and file closure confirmed",
  content_verified: "File contents verified",
  local_stage_verified: "Local staging file verified",
  destination_confirmed: "Destination creation confirmed",
  temp_removed: "Temporary file removal confirmed",
};
const locationLabels = {
  source: "Source server",
  pc: "This computer",
  destination: "Destination server",
};
export function relayInFlight(job: RelayView) {
  return ![
    "completed",
    "failed",
    "interrupted",
    "result_unknown",
    "cancelled",
    "waiting_for_space",
  ].includes(job.phase);
}
function RelayProgress({
  job, compact = false,
}: {
  job: RelayView;
  compact?: boolean;
}) {
  const moving = [
    "receiving",
    "verifying_local",
    "sending",
    "verifying_remote",
  ].includes(job.phase);
  if (!moving && !compact) return <span>{phaseLabel[job.phase]}</span>;
  return (
    <TransferMeter
      label={phaseLabel[job.phase]}
      count={job.bytes}
      total={job.size}
      speed={job.rate}
      compact={compact}
      measuring={moving}
    />
  );
}

export function RelayShelfCard({
  job, onError,
}: {
  job: RelayView;
  onError(message: string): void;
}) {
  return (
    <div className="shelf-task" aria-label="Server-to-server copy">
      <strong
        title={`${job.source.name} · ${job.source.path} → ${job.destination.name} · ${job.destination.path}`}
      >
        {job.source.name} → {job.destination.name} ·{" "}
        {job.destination.path.split("/").at(-1)}
      </strong>
      <RelayProgress job={job} compact />
      {job.cancelable && (
        <button
          onClick={() =>
            void window.sshOS.relay
              .cancel(job.id)
              .catch((failure) => onError(userMessage(failure)))
          }
        >
          Cancel
        </button>
      )}
    </div>
  );
}

export function RelayTaskList() {
  const { jobs, listError } = useRelayJobs();
  return (
    <>
      {listError && <p role="alert">Could not read server-to-server copy records.</p>}
      {jobs.map((job) => (
        <RelayTaskCard key={job.id} job={job} />
      ))}
    </>
  );
}

function RelayTaskCard({ job }: { job: RelayView }) {
  const actions = useRelayActions();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [inspected, setInspected] = useState<{
    present: boolean | null;
    size: number | null;
    path: string;
    phase: RelayView["phase"];
    at: number;
  } | null>(null);
  const [confirmation, setConfirmation] = useState<
    "discard" | "acknowledge" | null
  >(null);
  const modal = useRef<HTMLDialogElement>(null);
  const running = useRef(false);
  useEffect(() => {
    if (confirmation) modal.current?.showModal();
  }, [confirmation]);
  async function action(
    kind: "cancel" | "inspect" | "discard" | "acknowledge",
  ) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setInspected(null);
    try {
      if (kind === "inspect") {
        const evidence = await window.sshOS.relay.inspect(job.id);
        setInspected({
          ...evidence,
          path: job.destination.path,
          phase: job.phase,
          at: Date.now(),
        });
      } else if (kind === "discard") {
        await window.sshOS.relay.discard(job.id);
      } else if (kind === "acknowledge") {
        await window.sshOS.relay.acknowledge(job.id);
      } else await window.sshOS.relay.cancel(job.id);
    } catch (failure) {
      setError(userMessage(failure));
    } finally {
      running.current = false;
      setBusy(false);
      setConfirmation(null);
    }
  }
  const cleanupPending = [job.localCleanup, job.remoteCleanup].some(
    (value) => value === "needed" || value === "unknown",
  );
  return (
    <article className="relay-task" aria-label="Server-to-server copy">
      <strong>
        Server-to-server copy · {job.source.name} → {job.destination.name}
      </strong>
      <span className="task-phase">
        {phaseLabel[job.phase]}
        {job.publication === "confirmed" && cleanupPending
          ? " · Temporary file cleanup needed"
          : ""}
      </span>
      <div className="relay-route">
        <RelayEndpointLabel label="Source server" endpoint={job.source} />
        <RelayEndpointLabel label="Destination server" endpoint={job.destination} />
      </div>
      {relayInFlight(job) && <RelayProgress job={job} />}
      <p>
        File size {job.size.toLocaleString("en-US")} bytes · Last confirmed step{" "}
        {confirmedLabels[job.lastConfirmedPhase] ?? job.lastConfirmedPhase}
      </p>
      <p>
        Final destination file ·{" "}
        {
          {
            none: "Creation unconfirmed",
            unknown: "Creation needs verification",
            confirmed: "Creation confirmed",
          }[job.publication]
        }
      </p>
      <p>
        Local staging file · {cleanupLabel[job.localCleanup]}
        <br />
        Destination temporary file · {cleanupLabel[job.remoteCleanup]}
      </p>
      {job.localStagePath && (
        <div className="relay-endpoint">
          <small>
            Local working path
            {job.localStageBytes !== null && (
              <> · Confirmed size {job.localStageBytes.toLocaleString("en-US")} B</>
            )}
          </small>
          <code>{job.localStagePath}</code>
        </div>
      )}
      {job.remoteTempPath && (
        <div className="relay-endpoint">
          <small>Destination temporary file path</small>
          <code>{job.remoteTempPath}</code>
        </div>
      )}
      {job.errorCode && (
        <p role="status">
          {job.failureLocation && (
            <strong>{locationLabels[job.failureLocation]} · </strong>
          )}
          {userMessage(job.errorCode)}
        </p>
      )}
      {job.publication === "unknown" && (
        <p>
          Inspect the destination path. Its current contents alone cannot confirm the outcome of an earlier copy.
        </p>
      )}
      <div className="relay-actions">
        {job.cancelable && (
          <button disabled={busy} onClick={() => void action("cancel")}>
            Cancel copy
          </button>
        )}
        <button disabled={busy} onClick={() => void action("inspect")}>
          Inspect destination
        </button>
        {job.retryable && (
          <button disabled={busy} onClick={() => actions?.retry(job)}>
            {job.phase === "waiting_for_space"
              ? "Recheck space"
              : "Preview resend"}
          </button>
        )}
        {job.discardable && (
          <button disabled={busy} onClick={() => setConfirmation("discard")}>
            Clean up local staging file
          </button>
        )}
        {job.acknowledgeable && (
          <button
            disabled={busy}
            onClick={() => setConfirmation("acknowledge")}
          >
            Acknowledge and close record
          </button>
        )}
      </div>
      {inspected &&
        inspected.path === job.destination.path &&
        inspected.phase === job.phase && (
          <p role="status">
            Destination at time of inspection ·{" "}
            {new Date(inspected.at).toLocaleTimeString("en-US")} ·{" "}
            {inspected.present === null
              ? "State unknown"
              : inspected.present
                ? "File exists"
                : "File absent"}
            {inspected.size !== null && (
              <> · {inspected.size.toLocaleString("en-US")} B</>
            )}
          </p>
        )}
      {error && <p role="alert">{error}</p>}
      {confirmation && (
        <dialog
          ref={modal}
          className="connection-dialog"
          aria-label="Confirm copy action"
          onCancel={(event) => {
            if (running.current) event.preventDefault();
            else setConfirmation(null);
          }}
        >
          <h2>
            {confirmation === "discard"
              ? "Clean up local staging file"
              : "Acknowledge and close record"}
          </h2>
          <p>
            {job.source.name} · {job.source.path} → {job.destination.name} ·{" "}
            {job.destination.path}
          </p>
          <p>
            {confirmation === "discard"
              ? "Delete the local staging file for this copy. After deletion, a new copy must be downloaded from the source."
              : "Have you inspected the destination and temporary files? This releases the task restrictions and preserves the original outcome."}
          </p>
          <button
            autoFocus
            disabled={busy}
            onClick={() => setConfirmation(null)}
          >
            Close
          </button>
          <button
            disabled={
              busy ||
              (confirmation === "discard"
                ? !job.discardable
                : !job.acknowledgeable)
            }
            onClick={() => void action(confirmation)}
          >
            {confirmation === "discard" ? "Delete staging file" : "Mark as reviewed"}
          </button>
        </dialog>
      )}
    </article>
  );
}
