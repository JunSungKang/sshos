import { useEffect, useRef, useState, type Ref } from "react";
import type { SessionView } from "../../../shared/session-contracts";
import { connectionStatusLabel, hasLiveConnection } from "./connection-status";
import "./connections.css";
import { useRelayDropTarget } from "../transfers/RelayWorkspace";

export function ServerWorkspaces({
  sessions,
  selectedId,
  select,
  power,
  starting,
}: {
  sessions: SessionView[];
  selectedId: string | null;
  select(id: string | null): void;
  power(row: SessionView): Promise<void>;
  starting: ReadonlySet<string>;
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
        <h2>Server sessions</h2>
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
              power={power}
              starting={starting.has(row.serverId)}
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
  power,
  starting,
}: {
  row: SessionView;
  selected: boolean;
  buttonRef: Ref<HTMLButtonElement>;
  select(id: string): void;
  power(row: SessionView): Promise<void>;
  starting: boolean;
}) {
  const endpoint = `${row.username}@${row.host}:${row.port}`;
  const target = useRelayDropTarget(row);
  const [pending, setPending] = useState<"starting" | "stopping" | null>(null);
  const live = hasLiveConnection(row.status);
  const on = row.status === "connected" && row.sessionToken !== null;
  const stopping = pending === "stopping" || row.status === "disconnecting";
  const opening = !on && (live || starting || pending === "starting");
  const state = stopping ? "stopping" : on ? "on" : opening ? "starting"
    : row.status === "failed" ? "failed" : "off";
  const busy = !!pending || stopping || (opening && !live);
  const label = live ? "Disconnect" : "Reconnect";
  const hint = stopping ? "Disconnecting…" : opening && busy ? "Connecting…" : label;
  const status = stopping ? "Disconnecting"
    : opening && (!live || row.status === "connected") ? "Connecting"
    : connectionStatusLabel(row.status);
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
        title={`${row.serverName}\n${endpoint}\n${status}`}
        onClick={() => select(row.serverId)}
      >
        <span className="workspace-server-copy">
          <strong>{row.serverName}</strong>
          <small className="server-endpoint" title={endpoint}>{endpoint}</small>
          <small>
            <i className="connection-dot" />
            {target["data-relay-ready"]
              ? "Copy here"
              : status}
          </small>
        </span>
      </button>
      <button
        type="button"
        className="workspace-power"
        data-power={state}
        aria-label={`${live ? "Disconnect from" : "Reconnect to"} ${row.serverName} · ${endpoint}`}
        aria-description={status}
        aria-pressed={on}
        aria-disabled={busy}
        aria-busy={stopping || opening}
        onKeyDown={(event) => {
          if (event.repeat && (event.key === "Enter" || event.key === " "))
            event.preventDefault();
        }}
        onClick={async (event) => {
          if (busy || event.detail > 1) return;
          setPending(live ? "stopping" : "starting");
          try {
            await power(row);
          } finally {
            setPending(null);
          }
        }}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"
          fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
          <path d="M12 2v10M6.5 5.5a9 9 0 1 0 11 0" />
        </svg>
        <span className="workspace-hint" aria-hidden="true">{hint}</span>
      </button>
    </div>
  );
}
