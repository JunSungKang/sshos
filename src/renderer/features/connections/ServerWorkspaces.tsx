import { useEffect, useRef, useState, type Ref } from "react";
import type { SessionView } from "../../../shared/session-contracts";
import { connectionStatusLabel, hasLiveConnection } from "./connection-status";
import "./connections.css";
import { useRelayDropTarget } from "../transfers/RelayWorkspace";

export function ServerWorkspaces({
  sessions,
  selectedId,
  select,
  disconnect,
}: {
  sessions: SessionView[];
  selectedId: string | null;
  select(id: string | null): void;
  disconnect(id: string): Promise<void>;
}) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);
  return (
    <section
      className="server-workspaces"
      aria-label="Server workspaces"
      data-selected-server={selectedId ?? ""}
    >
      <div className="server-workspaces-heading">
        <h2>Connected servers</h2>
        <button
          className="workspace-clear"
          aria-label="Deselect server"
          aria-description="Stay connected without selecting a server"
          disabled={!selectedId}
          onClick={() => select(null)}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
            <rect x="3" y="3" width="18" height="18" rx="4" strokeDasharray="4 2" />
            <path d="M7 12h10" />
          </svg>
          <span className="workspace-hint">Deselect server</span>
        </button>
      </div>
      {sessions.length === 0 ? (
        <p className="workspace-list-empty">
          Connected servers appear here.
        </p>
      ) : (
        <div className="server-workspaces-list">
          {sessions.map((row) => (
            <WorkspaceButton
              key={row.serverId}
              row={row}
              selected={row.serverId === selectedId}
              buttonRef={row.serverId === selectedId ? current : null}
              select={select}
              disconnect={disconnect}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function WorkspaceButton({
  row,
  selected,
  buttonRef,
  select,
  disconnect,
}: {
  row: SessionView;
  selected: boolean;
  buttonRef: Ref<HTMLButtonElement>;
  select(id: string): void;
  disconnect(id: string): Promise<void>;
}) {
  const endpoint = `${row.username}@${row.host}:${row.port}`;
  const target = useRelayDropTarget(row);
  const [pending, setPending] = useState(false);
  const live = hasLiveConnection(row.status);
  const busy = pending || row.status === "disconnecting";
  return (
    <div className="workspace-row">
      <button
        ref={buttonRef}
        {...target}
        className="server-workspace"
        data-server-id={row.serverId}
        data-state={row.status}
        aria-pressed={selected}
        aria-label={`${row.serverName} · ${endpoint} workspace`}
        title={`${row.serverName}\n${endpoint}\n${connectionStatusLabel(row.status)}`}
        onClick={() => select(row.serverId)}
      >
        <span className="workspace-server-copy">
          <strong>{row.serverName}</strong>
          <small className="server-endpoint" title={endpoint}>{endpoint}</small>
          <small>
            <i className="connection-dot" />
            {target["data-relay-ready"]
              ? "Copy here"
              : connectionStatusLabel(row.status)}
          </small>
        </span>
      </button>
      {live && (
        <button
          type="button"
          className="workspace-disconnect"
          aria-label={`Disconnect from ${row.serverName} · ${endpoint}`}
          disabled={busy}
          aria-busy={busy}
          onClick={async () => {
            if (busy) return;
            setPending(true);
            try {
              await disconnect(row.serverId);
            } finally {
              setPending(false);
            }
          }}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M12 2v10M6.5 5.5a9 9 0 1 0 11 0" />
          </svg>
          <span className="workspace-hint">{busy ? "Disconnecting…" : "Disconnect"}</span>
        </button>
      )}
    </div>
  );
}
