import { useEffect, useRef, useState } from "react";
import { errorCodeOf, userMessage } from "../../../shared/errors";
import { remotePathSchema, validName } from "../../../shared/files";
import type {
  RelayEndpoint,
  RelayPreview,
  RelayView,
} from "../../../shared/relay";
import type { SessionView } from "../../../shared/session-contracts";
import { canRelay, joinRemotePath, type RelaySource } from "./relay-input";

export type RelayIntent =
  | { kind: "copy"; source: RelaySource; destination: SessionView | null }
  | { kind: "retry"; job: RelayView };

const bytes = (value: string | number) =>
  BigInt(value).toLocaleString("en-US") + " B";
const directoryOf = (path: string) =>
  path.slice(0, path.lastIndexOf("/")) || "/";

export function RelayEndpointLabel({
  label,
  endpoint,
}: {
  label: string;
  endpoint: RelayEndpoint;
}) {
  return (
    <div className="relay-endpoint">
      <small>{label}</small>
      <strong>
        {endpoint.name} · {endpoint.username}@{endpoint.endpoint}
      </strong>
      <code>{endpoint.path}</code>
    </div>
  );
}

function SpaceEstimate({
  preview,
  retained,
}: {
  preview: RelayPreview;
  retained: boolean;
}) {
  const disk = preview.disk;
  return (
    <section aria-label="Storage" className="relay-space">
      <strong>Storage</strong>
      <dl>
        <dt>File size</dt>
        <dd>{bytes(preview.size)}</dd>
        {disk ? (
          <>
            <dt>Local staging space · 10% reserve</dt>
            <dd>{bytes(disk.marginBytes)}</dd>
            <dt>Minimum local space required</dt>
            <dd>{bytes(disk.requiredBytes)}</dd>
            <dt>Available local space</dt>
            <dd>{bytes(disk.effectiveBytes)}</dd>
            <dt>Local staging volume ID</dt>
            <dd>{disk.volumeId}</dd>
          </>
        ) : (
          <>
            <dt>Local staging volume</dt>
            <dd>
              {retained
                ? "Reuse the verified staging file."
                : "Could not determine available space."}
            </dd>
          </>
        )}
        <dt>Available destination space</dt>
        <dd>
          {preview.remoteAvailableBytes === null
            ? "Unknown · The destination may run out of space during the write."
            : bytes(preview.remoteAvailableBytes)}
        </dd>
      </dl>
      {disk && disk.shortfallBytes > 0 && (
        <p role="alert">
          Cannot start the copy. Additional local staging space required:{" "}
          {bytes(disk.shortfallBytes)}.
        </p>
      )}
    </section>
  );
}

export function RelayDialog({
  intent,
  sessions,
  close,
}: {
  intent: RelayIntent;
  sessions: SessionView[];
  close(): void;
}) {
  const retry = intent.kind === "retry" ? intent.job : null;
  const origin = intent.kind === "copy" ? intent.source : intent.job.source;
  const choices = sessions.filter(
    (session) =>
      canRelay(session) &&
      session.serverId !== origin.serverId &&
      (!retry || session.serverId === retry.destination.serverId),
  );
  const initial =
    intent.kind === "copy"
      ? intent.destination
      : choices.find((row) => row.serverId === intent.job.destination.serverId);
  const [targetToken, setTargetToken] = useState(initial?.sessionToken ?? "");
  const target = choices.find((row) => row.sessionToken === targetToken);
  const [directory, setDirectory] = useState(
    retry
      ? directoryOf(retry.destination.path)
      : (initial?.homePath ?? initial?.initialPath ?? "/"),
  );
  const [name, setName] = useState(
    intent.kind === "copy"
      ? intent.source.name
      : (intent.job.destination.path.split("/").at(-1) ?? ""),
  );
  const [folders, setFolders] = useState<{
    path: string;
    directories: string[];
    nextOffset: number | null;
    partial: boolean;
    previousOffsets: number[];
  } | null>(null);
  const [preview, setPreview] = useState<RelayPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const sourceLive =
    (retry && retry.phase !== "waiting_for_space") ||
    sessions.some(
      (row) =>
        canRelay(row) &&
        row.serverId === origin.serverId &&
        row.generation === origin.generation,
    );
  const revision = useRef(0);
  const ownedToken = useRef<string | null>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const activeStart = useRef(false);
  function release(token: string | null) {
    if (token) void window.sshOS.relay.releasePreview(token).catch(() => {});
  }
  function reset() {
    revision.current++;
    release(ownedToken.current);
    ownedToken.current = null;
    setPreview(null);
    setBusy(false);
    setError("");
  }
  useEffect(() => {
    modal.current?.showModal();
    return () => {
      revision.current++;
      release(ownedToken.current);
    };
  }, []);
  const authority = Boolean(target && sourceLive);
  useEffect(() => {
    if (!authority) {
      reset();
      setFolders(null);
    }
  }, [authority]);
  function editFolder(path: string) {
    reset();
    setDirectory(path);
    setFolders(null);
  }
  async function browse(
    path: string,
    offset = 0,
    previousOffsets: number[] = [],
  ) {
    if (!authority || !remotePathSchema.safeParse(path).success) return;
    reset();
    setBusy(true);
    const request = revision.current;
    try {
      const result = await window.sshOS.relay.folders(
        targetToken,
        path,
        offset,
      );
      if (request !== revision.current) return;
      setDirectory(result.path);
      setFolders({ ...result, previousOffsets });
    } catch (failure) {
      if (request === revision.current) setError(userMessage(failure));
    } finally {
      if (request === revision.current) setBusy(false);
    }
  }
  async function check() {
    if (!authority || activeStart.current || uncertain) return;
    reset();
    setBusy(true);
    const request = revision.current;
    try {
      const destination = {
        destinationSessionToken: targetToken,
        directory,
        name,
      };
      const result =
        intent.kind === "retry"
          ? await window.sshOS.relay.retryPreview({
              ...destination,
              parentId: intent.job.id,
            })
          : await window.sshOS.relay.preview({
              ...destination,
              entryToken: intent.source.entryToken,
            });
      if (request !== revision.current) {
        release(result.confirmationToken);
        return;
      }
      ownedToken.current = result.confirmationToken;
      setPreview(result);
    } catch (failure) {
      if (request === revision.current) setError(userMessage(failure));
    } finally {
      if (request === revision.current) setBusy(false);
    }
  }
  async function start() {
    const token = ownedToken.current;
    if (
      activeStart.current ||
      !authority ||
      !token ||
      !preview ||
      preview.errorCode ||
      Date.parse(preview.expiresAt) <= Date.now()
    )
      return;
    activeStart.current = true;
    ownedToken.current = null;
    setStarting(true);
    try {
      await window.sshOS.relay.start(token);
      close();
    } catch (failure) {
      const code = errorCodeOf(failure);
      const unknown = [
        "INTERNAL_ERROR",
        "RESULT_UNKNOWN",
        "IO_TIMEOUT",
        "ENGINE_STOPPED",
        "STORAGE_FAILED",
      ].includes(code);
      setUncertain(unknown);
      setError(
        unknown
          ? "Could not confirm whether the request was accepted. Close this window and check Tasks."
          : userMessage(code),
      );
      setPreview(null);
      setStarting(false);
    } finally {
      activeStart.current = false;
    }
  }
  const valid =
    authority &&
    validName(name) &&
    remotePathSchema.safeParse(directory).success;
  const expired = Boolean(
    preview && Date.parse(preview.expiresAt) <= Date.now(),
  );
  return (
    <dialog
      ref={modal}
      className="connection-dialog relay-dialog"
      aria-label="Copy to another server"
      onCancel={(event) => {
        if (activeStart.current) event.preventDefault();
        else close();
      }}
    >
      <h2>
        {retry
          ? retry.phase === "waiting_for_space"
            ? "Recheck copy space"
            : "Resend to destination"
          : "Copy to another server"}
      </h2>
      {!preview && (
        <div className="relay-endpoint">
          <small>Source</small>
          <strong>
            {sessions.find((row) => row.serverId === origin.serverId)
              ?.serverName ?? retry?.source.name}
          </strong>
          <code>{origin.path}</code>
        </div>
      )}
      <fieldset disabled={starting || uncertain}>
        <label>
          Destination server
          <select
            value={target?.sessionToken ?? ""}
            onChange={(event) => {
              const selected = choices.find(
                (row) => row.sessionToken === event.target.value,
              );
              setTargetToken(event.target.value);
              editFolder(
                retry
                  ? directoryOf(retry.destination.path)
                  : (selected?.homePath ?? selected?.initialPath ?? "/"),
              );
            }}
          >
            <option value="">Select a connected server</option>
            {choices.map((row) => (
              <option key={row.sessionToken} value={row.sessionToken!}>
                {row.serverName} · {row.username}@{row.host}:{row.port}
              </option>
            ))}
          </select>
        </label>
        {!choices.length && (
          <p>Connect another server and check that SFTP is available.</p>
        )}
        {!sourceLive && (
          <p role="alert">
            The source connection changed. Reconnect and select the file again.
          </p>
        )}
        <label>
          Destination folder · Absolute path
          <input
            value={directory}
            onChange={(event) => editFolder(event.target.value)}
          />
        </label>
        <div>
          <button
            disabled={
              !authority ||
              busy ||
              !remotePathSchema.safeParse(directory).success
            }
            onClick={() => void browse(directory)}
          >
            Browse folders
          </button>
        </div>
        {folders && (
          <section className="relay-folders" aria-label="Browse destination folders">
            <strong>{folders.path}</strong>
            {folders.path !== "/" && (
              <button
                disabled={busy}
                onClick={() => void browse(directoryOf(folders.path))}
              >
                Parent folder
              </button>
            )}
            {folders.directories.map((folder) => (
              <button
                disabled={busy}
                key={folder}
                onClick={() =>
                  void browse(joinRemotePath(folders.path, folder))
                }
              >
                {folder} /
              </button>
            ))}
            {!folders.directories.length && (
              <span>No subfolders on this page.</span>
            )}
            {folders.partial && (
              <span>
                Showing a partial list. You can enter the absolute path to another folder.
              </span>
            )}
            {folders.previousOffsets.length > 0 && (
              <button
                disabled={busy}
                onClick={() =>
                  void browse(
                    folders.path,
                    folders.previousOffsets.at(-1)!,
                    folders.previousOffsets.slice(0, -1),
                  )
                }
              >
                Previous folders
              </button>
            )}
            {folders.nextOffset !== null && (
              <button
                disabled={busy}
                onClick={() =>
                  void browse(folders.path, folders.nextOffset!, [
                    ...folders.previousOffsets,
                    folders.nextOffset! - folders.directories.length,
                  ])
                }
              >
                Next folders
              </button>
            )}
          </section>
        )}
        <label>
          Destination filename
          <input
            value={name}
            onChange={(event) => {
              reset();
              setName(event.target.value);
            }}
          />
        </label>
      </fieldset>
      {preview && (
        <>
          <RelayEndpointLabel label="Source server" endpoint={preview.source} />
          <RelayEndpointLabel
            label="Destination server"
            endpoint={preview.destination}
          />
          <SpaceEstimate
            preview={preview}
            retained={Boolean(retry && retry.phase !== "waiting_for_space")}
          />
          {preview.errorCode && (
            <p role="alert">{userMessage(preview.errorCode)}</p>
          )}
          {expired && (
            <p role="alert">
              Preview expired. Recheck the available space and destination.
            </p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="relay-actions">
        <button disabled={starting} onClick={close}>
          Close
        </button>
        <button
          disabled={!valid || busy || starting || uncertain}
          onClick={() => void check()}
        >
          {busy
            ? "Checking…"
            : preview || error
              ? "Recheck space"
              : "Preview copy"}
        </button>
        <button
          className="primary"
          disabled={
            !authority ||
            !preview?.confirmationToken ||
            Boolean(preview.errorCode) ||
            expired ||
            busy ||
            starting ||
            uncertain
          }
          onClick={() => void start()}
        >
          {starting ? "Submitting…" : "Start copy"}
        </button>
      </div>
    </dialog>
  );
}
