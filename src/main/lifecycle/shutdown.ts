import { displayName } from "../../shared/files";
import { errorCodeOf, type ErrorCode } from "../../shared/errors";
import {
  receiptUnresolved,
  type OperationReceipt,
} from "../../shared/receipts";
export type ShutdownScope = { serverId: string; generation: number } | null;
export const inShutdownScope = (
  row: OperationReceipt,
  scope: ShutdownScope,
): boolean =>
  !scope ||
  (row.serverId === scope.serverId && row.generation === scope.generation) ||
  (row.kind === "server_relay" &&
    row.target.serverId === scope.serverId &&
    row.target.generation === scope.generation);

export function hasActiveWork(
  rows: OperationReceipt[],
  active: (id: string) => boolean,
  scope: ShutdownScope,
): boolean {
  return rows.some((row) => inShutdownScope(row, scope) && active(row.taskId));
}

// A retryable copy has no running I/O. RelayController.cancelForShutdown
// still cancels it by endpoint ID, even after a session generation changes.
function waitingCopy(row: OperationReceipt, scope: ShutdownScope): boolean {
  return row.kind === "server_relay" &&
    row.phase === "waiting_for_space" &&
    (!scope || row.target.serverId === scope.serverId ||
      (row.serverId === scope.serverId && !row.stageStat));
}

export function hasWorkAtRisk(
  rows: OperationReceipt[],
  active: (id: string) => boolean,
  scope: ShutdownScope,
): boolean {
  return hasActiveWork(rows, active, scope) || rows.some((row) => waitingCopy(row, scope));
}

export function relayQuitInventory(
  rows: OperationReceipt[],
  canDiscard: (id: string) => boolean,
) {
  const children = new Map(
    rows.flatMap((row) =>
      row.kind === "file_transfer" && row.relayParentId
        ? [[row.taskId, row] as const]
        : [],
    ),
  );
  let verified = 0,
    verifiedBytes = 0,
    partial = 0,
    recordedTransfers = 0,
    recordedBytes = 0;
  const candidates = new Map<string, string>();
  for (const row of rows) {
    if (row.kind !== "server_relay" || !row.stageArea) continue;
    const child = children.get(row.downloadId);
    const download =
      child?.relayParentId === row.taskId && child.direction === "download"
        ? child
        : undefined;
    const verifiedStage =
      row.stageStat &&
      row.digest &&
      row.stageStat.size === row.size &&
      !row.recoveryUncertain;
    if (verifiedStage) {
      verified++;
      verifiedBytes += row.size;
    } else {
      partial++;
      if (download?.localTempIdentity) {
        recordedTransfers++;
        recordedBytes += download.transferredBytes;
      }
    }
    if (
      row.recoveryUncertain ||
      row.publication === "unknown" ||
      !canDiscard(row.taskId) ||
      !(
        verifiedStage ||
        download?.localTempIdentity ||
        row.stageArea.probeIdentity
      )
    )
      continue;
    // Freeze the exact job, attempt and owned objects shown in the dialog.
    candidates.set(
      row.taskId,
      JSON.stringify([
        row.updatedAt,
        row.stageArea,
        row.stageStat,
        row.digest,
        row.downloadId,
        row.uploadId,
        download?.localTempIdentity,
        row.phase,
      ]),
    );
  }
  const parts: string[] = [];
  if (verified)
    parts.push(
      `Verified copies on this computer: ${verified} · Total size: ${verifiedBytes.toLocaleString("en-US")} B`,
    );
  if (partial)
    parts.push(
      `Partial files or unknown outcomes: ${partial} · Actual size unknown` +
        (recordedTransfers
          ? ` (including ${recordedTransfers} transfer records totaling ${recordedBytes.toLocaleString("en-US")} B)`
          : ""),
    );
  return { count: verified + partial, candidates, detail: parts.join("\n") };
}

/** Restrict all deletions to the native dialog's original, identity-bound selection. */
export async function discardQuitStages(
  candidates: ReadonlyMap<string, string>,
  current: () => ReadonlyMap<string, string>,
  discard: (id: string, stillAuthorized: () => boolean) => Promise<void>,
  budgetMs: number,
): Promise<{ completed: number; error: ErrorCode | null }> {
  let completed = 0,
    expired = false;
  const deadline = performance.now() + budgetMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ completed: number; error: ErrorCode }>(
    (resolve) => {
      timer = setTimeout(() => {
        expired = true;
        resolve({ completed, error: "IO_TIMEOUT" });
      }, budgetMs);
    },
  );
  const work = (async () => {
    try {
      for (const [id, version] of candidates) {
        if (expired || performance.now() >= deadline)
          throw new Error("IO_TIMEOUT");
        await discard(
          id,
          () =>
            !expired &&
            performance.now() < deadline &&
            current().get(id) === version,
        );
        completed++;
      }
      return { completed, error: null };
    } catch (error) {
      return { completed, error: errorCodeOf(error) };
    }
  })();
  try {
    return await Promise.race([work, timeout]);
  } finally {
    expired = true;
    clearTimeout(timer);
  }
}
export function shutdownSummary(
  rows: OperationReceipt[],
  active: (id: string) => boolean,
  scope: ShutdownScope,
  stageDetail?: string,
): string {
  const selected = rows.filter(
      (row) =>
        (inShutdownScope(row, scope) || waitingCopy(row, scope)) &&
        !(row.kind === "file_transfer" && row.relayParentId),
    ),
    live = selected.filter((row) => active(row.taskId) || waitingCopy(row, scope)),
    counts = { transfer: 0, queued: 0, mutation: 0, exec: 0, pty: 0 };
  for (const row of live) {
    if (row.kind === "file_transfer" || row.kind === "server_relay") {
      if (row.phase === "queued" || row.phase === "waiting_for_space") counts.queued++;
      else counts.transfer++;
    } else if (row.kind === "file_mutation") counts.mutation++;
    else if (row.kind === "gui_exec") counts.exec++;
    else counts.pty++;
  }
  const bounded = (value: string) =>
    Array.from(displayName(value)).slice(0, 160).join("");
  const lines = live
    .slice(0, 110)
    .map(
      (row) =>
        `${row.kind === "server_relay" ? `Copy between servers${row.phase === "waiting_for_space" ? " (waiting for space)" : ""} → ${bounded(row.target.name)}` : row.kind === "file_transfer" ? row.direction : row.kind === "file_mutation" ? row.operation : row.kind === "pty" ? "PTY" : "Run"} · ${bounded(row.endpointSnapshot.name)} · ${bounded(row.source ?? row.destination ?? "Interactive shell")}`,
    )
    .map((line) => Array.from(line).slice(0, 120).join(""));
  if (live.length > 110)
    lines.push(`See Tasks for the remaining ${live.length - 110} items.`);
  const stages =
    stageDetail ??
    relayQuitInventory(
      rows.filter((row) => inShutdownScope(row, scope)),
      () => false,
    ).detail;
  if (stages) lines.push(stages);
  return `Transfers: ${counts.transfer} · Queued: ${counts.queued} · File changes: ${counts.mutation} · Programs: ${counts.exec} · Terminals: ${counts.pty} · Unknown: ${selected.filter(receiptUnresolved).length}\n${lines.join("\n")}\nRemote processes may continue to run. Unconfirmed outcomes will be recorded as unknown.`;
}
export type ShutdownPorts = {
  interrupt(): Promise<void>;
  finalizing(): boolean;
  disconnect(): Promise<void>;
  active(): boolean;
  settled(): Promise<void>;
};
/** One shared monotonic budget; a delayed cancellation cannot prevent socket-close dispatch. */
export async function runShutdown(
  ports: ShutdownPorts,
  budgetMs = 10000,
): Promise<{ timedOut: boolean }> {
  let expired = false,
    disconnecting: Promise<void> | null = null;
  const deadline = performance.now() + budgetMs;
  const disconnect = () =>
    (disconnecting ??= Promise.resolve()
      .then(() => ports.disconnect())
      .catch(() => {}));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ timedOut: boolean }>((done) => {
    timer = setTimeout(() => {
      expired = true;
      void disconnect();
      done({ timedOut: true });
    }, budgetMs);
  });
  const work = (async () => {
    try {
      await ports.interrupt();
    } catch {}
    if (expired) return { timedOut: true };
    while (ports.finalizing() && performance.now() < deadline && !expired)
      await new Promise((done) => setTimeout(done, 20));
    if (expired) return { timedOut: true };
    await disconnect();
    while (ports.active() && performance.now() < deadline && !expired)
      await new Promise((done) => setTimeout(done, 20));
    if (expired) return { timedOut: true };
    await ports.settled();
    return { timedOut: false };
  })();
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
