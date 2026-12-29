import type { ProfileView } from "../../../shared/models";
import type { PowerTarget } from "./use-server-connections";
import type { ServerLibrary } from "./ProfileManager";
import { ServerMenu } from "./ServerMenu";
import { ShellIcon } from "../desktop/ShellIcon";
import { sidebarProfiles } from "./server-order";
import { useEffect, useRef, useState, type Ref } from "react";
import type { SessionView } from "../../../shared/session-contracts";
import { connectionStatusLabel, hasLiveConnection } from "./connection-status";
import "./connections.css";
import { useRelayDropTarget } from "../transfers/RelayWorkspace";

export function ServerWorkspaces({
  library, manage, managing,
  selectedId,
  select,
  power,
  starting,
}: {
  library: ServerLibrary;
  manage(): void;
  managing: boolean;
  selectedId: string | null;
  select(id: string | null): void;
  power(row: PowerTarget): Promise<void>;
  starting: ReadonlySet<string>;
}) {
  const { profiles, sessions } = library;
  const [query, setQuery] = useState("");
  const current = useRef<HTMLButtonElement>(null);
  const visible = sidebarProfiles(profiles, query);
  const count = sessions.filter((s) => s.status === "connected" && s.sessionToken).length;
  const firstId = visible[0]?.id;
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [selectedId, firstId]);
  return (
    <section
      className="server-workspaces"
      aria-label="Server workspaces"
      data-selected-server={selectedId ?? ""}
    >
      <div className="server-workspaces-heading">
        <button className="server-library-link" onClick={manage} aria-label="Servers"
          aria-current={managing ? "page" : undefined} title="Manage servers">
          <ShellIcon name="connections" /> Servers
        </button>
        <span className="server-count" title="Connected / saved servers">{count}/{profiles.length}</span>
        <button className="server-tool" aria-label="Add server from sidebar"
          disabled={library.disabled || profiles.length >= 10}
          onClick={() => { setQuery(""); library.add(); }}>
          <span aria-hidden="true">＋</span>
          <span className="workspace-hint">Add server</span>
        </button>
        <button className="server-tool" aria-label="Manage servers" onClick={manage}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none"
            stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M2 6V2h4m4 0h4v4m0 4v4h-4m-4 0H2v-4" />
          </svg>
          <span className="workspace-hint">Manage servers</span>
        </button>
      </div>
      <div className="server-filter">
        <input type="search" aria-label="Search servers" placeholder="Search servers"
          value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.stopPropagation();
              setQuery("");
            }
          }} />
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
      {visible.length === 0 ? (
        <p className="workspace-list-empty">
          {query ? "No matching servers." : profiles.length
            ? "Open Servers to show hidden entries." : "Use + to add a server."}
        </p>
      ) : (
        <div className="server-workspaces-list">
          {visible.map((profile) => (
            <WorkspaceButton
              key={profile.id}
              library={library}
              profile={profile}
              session={sessions.find((s) => s.serverId === profile.id)}
              selected={profile.id === selectedId}
              buttonRef={profile.id === selectedId ? current : null}
              select={select}
              power={power}
              starting={starting.has(profile.id)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function WorkspaceButton({
  library, profile, session,
  selected,
  buttonRef,
  select,
  power,
  starting,
}: {
  library: ServerLibrary;
  profile: ProfileView;
  session: SessionView | undefined;
  selected: boolean;
  buttonRef: Ref<HTMLButtonElement>;
  select(id: string): void;
  power(row: PowerTarget): Promise<void>;
  starting: boolean;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const row = session ?? {
    serverId: profile.id, serverName: profile.name, host: profile.host,
    port: profile.port, username: profile.username, status: "idle" as const,
    sessionToken: null,
  };
  const endpoint = `${row.username}@${row.host}:${row.port}`;
  const target = useRelayDropTarget(session);
  const [pending, setPending] = useState<"starting" | "stopping" | null>(null);
  const live = hasLiveConnection(row.status);
  const on = row.status === "connected" && row.sessionToken !== null;
  const stopping = pending === "stopping" || row.status === "disconnecting";
  const opening = !on && (live || starting || pending === "starting");
  const state = stopping ? "stopping" : on ? "on" : opening ? "starting"
    : row.status === "failed" ? "failed" : "off";
  const busy = !!pending || stopping || (opening && !live);
  const label = live ? "Disconnect" : profile.lastConnectedAt ? "Reconnect" : "Connect";
  const hint = stopping ? "Disconnecting…" : opening && busy ? "Connecting…" : label;
  const status = stopping ? "Disconnecting"
    : opening && (!live || row.status === "connected") ? "Connecting"
    : row.status === "idle" && !profile.lastConnectedAt ? "Not connected"
    : connectionStatusLabel(row.status);
  const toggle = async () => {
    if (busy) return;
    setPending(live ? "stopping" : "starting");
    try {
      await power(row);
    } finally {
      setPending(null);
    }
  };
  return (
    <div className="workspace-row"
      onContextMenu={(e) => {
        e.preventDefault();
        e.currentTarget.querySelector("button")?.focus();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
      onKeyDown={(e) => {
        if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
          e.preventDefault();
          const bounds = e.currentTarget.getBoundingClientRect();
          setMenu({ x: bounds.right - 16, y: bounds.top + 12 });
        }
      }}>
      <button
        ref={buttonRef}
        {...(session ? target : {})}
        className="server-workspace"
        data-server-id={row.serverId}
        data-state={row.status}
        aria-pressed={selected}
        aria-label={`${row.serverName} · ${endpoint} workspace`}
        title={`${row.serverName}\n${endpoint}\n${status}`}
        aria-haspopup="dialog"
        onClick={() => select(row.serverId)}
        onDoubleClick={() => { if (!live) void toggle(); }}
      >
        <span className="workspace-server-copy">
          <strong>{row.serverName}</strong>
          <small className="server-endpoint" title={endpoint}>{endpoint}</small>
          <small>
            <i className="connection-dot" />
            {session && target["data-relay-ready"]
              ? "Copy here"
              : status}
          </small>
        </span>
      </button>
      <button
        type="button"
        className="workspace-power"
        data-power={state}
        aria-label={`${label} ${live ? "from" : "to"} ${row.serverName} · ${endpoint}`}
        aria-description={status}
        aria-pressed={on}
        aria-disabled={busy}
        aria-busy={stopping || opening}
        onKeyDown={(event) => {
          if (event.repeat && (event.key === "Enter" || event.key === " "))
            event.preventDefault();
        }}
        onClick={(event) => { if (event.detail <= 1) void toggle(); }}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"
          fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
          <path d="M12 2v10M6.5 5.5a9 9 0 1 0 11 0" />
        </svg>
        <span className="workspace-hint" aria-hidden="true">{hint}</span>
      </button>
      {menu && (
        <ServerMenu {...menu} close={() => setMenu(undefined)} actions={[
          { label: "Open", disabled: !on, run: () => select(profile.id) },
          { label, disabled: busy, run: () => void toggle() },
          { label: "Edit", disabled: library.disabled, run: () => library.edit(profile) },
          { label: "Duplicate", disabled: library.disabled || library.profiles.length >= 10,
            run: () => library.duplicate(profile) },
          { label: "Hide from sidebar", disabled: live || busy || library.disabled,
            run: () => library.setHidden(profile, true) },
          { label: "Delete server", disabled: live || busy || library.disabled,
            run: () => library.remove(profile) },
        ]} />
      )}
    </div>
  );
}
