import { useId, useState } from "react";
import type { ProfileView } from "../../../shared/models";
import type { SessionView } from "../../../shared/session-contracts";
import { ErrorPanel } from "../../ErrorPanel";
import { userMessage } from "../../../shared/errors";
import { connectionStatusLabel, hasLiveConnection } from "./connection-status";
import { useRelayDropTarget } from "../transfers/RelayWorkspace";

export function ProfileCard({
  profile,
  session,
  disabled,
  connect,
  disconnect,
  open,
  edit,
  remove,
  confirmOS,
  restore,
}: {
  profile: ProfileView;
  session: SessionView | undefined;
  disabled: boolean;
  connect(): void;
  disconnect(): void;
  open(): void;
  edit(): void;
  remove(): void;
  confirmOS(): void;
  restore(): void;
}) {
  const active = hasLiveConnection(session?.status);
  const connected = session?.status === "connected";
  const endpoint = `${profile.username}@${profile.host}:${profile.port}`;
  const needsConfirmation =
    connected && session.os === "unknown" && !session.osConfirmed;
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const target = useRelayDropTarget(session);
  return (
    <article
      className="profile-card"
      data-profile-id={profile.id}
      data-state={session?.status ?? "idle"}
      aria-label={profile.name}
      {...(session ? target : {})}
    >
      <div className="profile-card-top">
        <h3 title={profile.name}>{profile.name}</h3>
        {profile.hiddenFromSidebar && (
          <button className="profile-restore" disabled={disabled} onClick={restore}
            title="Show in sidebar" aria-label="Show in sidebar">
            <svg viewBox="0 0 20 20" width="16" height="16" fill="none"
              stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M2 10Q10-2 18 10Q10 22 2 10ZM3 3l14 14" />
            </svg>
          </button>
        )}
        <span className="connection-badge">
          <i className="connection-dot" />
          {session && target["data-relay-ready"]
            ? "Copy here"
            : !session && !profile.lastConnectedAt ? "Not connected"
            : connectionStatusLabel(session?.status)}
        </span>
      </div>
      <div className="profile-endpoint" title={endpoint}>
        {endpoint}
      </div>
      <div className="profile-card-footer">
        <button
          className="primary profile-card-connect"
          disabled={disabled || (active && !connected)}
          onClick={connected ? open : connect}
          aria-label={
            connected
              ? "Open workspace"
              : active
                ? connectionStatusLabel(session?.status)
                : "Connect"
          }
          title={
            connected
              ? "Open workspace"
              : active
                ? connectionStatusLabel(session?.status)
                : "Connect to server"
          }
        >
          {connected ? "Open" : active ? "Waiting" : "Connect"}
        </button>
        <button
          className="profile-card-icon"
          aria-label="Edit"
          title="Edit connection"
          disabled={disabled}
          onClick={edit}
        >
          <ActionIcon kind="edit" />
        </button>
        <button
          className="profile-card-icon profile-card-delete"
          aria-label="Delete"
          title={
            active ? "Disconnect before deleting" : "Delete local profile"
          }
          disabled={disabled || active}
          onClick={remove}
        >
          <ActionIcon kind="delete" />
        </button>
        <button
          className="profile-card-expand"
          aria-expanded={expanded}
          aria-controls={detailsId}
          aria-label={
            session?.errorCode
              ? "Error and server details"
              : needsConfirmation
                ? "OS confirmation and server details"
                : "Server details"
          }
          onClick={() => setExpanded(!expanded)}
        >
          {session?.errorCode ? "Error" : needsConfirmation ? "Confirm" : "Details"}
        </button>
      </div>
      <div className="profile-card-extra" id={detailsId} hidden={!expanded}>
        <div className="profile-card-details">
          <span>
            {profile.authentication === "key" ? "SSH private key" : "Password authentication"}
          </span>
          <span>
            {profile.hasSavedSecret ? "Credentials saved" : "Authenticate on connection"}
          </span>
        </div>
        {connected && (
          <p className="profile-capabilities">
            {session.os === "supported"
              ? "Ubuntu 24.04"
              : session.os === "unsupported"
                ? "Unsupported server OS"
                : session.osConfirmed
                  ? "Unknown OS · Confirmed by user"
                  : "Unknown OS"}{" "}
            ·{" "}
            {session.sftp === "available"
              ? "SFTP available"
              : session.sftp === "unavailable"
                ? "SFTP unavailable"
                : "Checking capabilities"}
          </p>
        )}
        {needsConfirmation && (
          <button disabled={disabled} onClick={confirmOS}>
            Confirm this server runs Ubuntu 24.04
          </button>
        )}
        {session?.errorCode && (
          <>
            <p className="profile-card-error" role="status">
              {userMessage(session.errorCode)}
            </p>
            <details className="profile-card-error-details">
              <summary>Error details</summary>
              <ErrorPanel
                error={session.errorCode}
                phase={session.status}
                target={endpoint}
              />
            </details>
          </>
        )}
        {active && (
          <button
            className="profile-card-disconnect"
            disabled={disabled}
            onClick={disconnect}
          >
            Disconnect
          </button>
        )}
      </div>
    </article>
  );
}
function ActionIcon({ kind }: { kind: "edit" | "delete" }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
      {kind === "edit" ? (
        <path d="m12.5 3.5 4 4M3 17l4.5-1 9-9a2.8 2.8 0 0 0-4-4l-9 9L3 17Z" />
      ) : (
        <>
          <path d="M3 5h14M8 2h4M7 8v7m6-7v7M5 5l1 13h8l1-13" />
        </>
      )}
    </svg>
  );
}
