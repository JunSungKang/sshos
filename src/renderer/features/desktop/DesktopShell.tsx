import { WebPreviewPane } from "../web-preview/WebPreviewPane";
const logo = "./sshos-icon.png";
import { reportWindowLimit, WINDOW_LIST_EVENT } from "./window-limit";
import { errorCodeOf } from "../../../shared/errors";
import { WindowList } from "./WindowList";
import { SettingsPane } from "../settings/SettingsPane";
import { usePreferences } from "../settings/preferences";
import { ShellIcon } from "./ShellIcon";
import "./shell.css";
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type KeyboardEvent,
} from "react";
import {
  WindowManager,
  windowModelSchema,
  resizeBounds,
  type ResizeEdge,
  type Bounds,
  type WindowKind,
  type WindowModel,
} from "../../../shared/windows";
import type { RuntimeSnapshot } from "../../../shared/contracts";
import type { SessionView } from "../../../shared/session-contracts";
import { ProfileManager, useServerLibrary } from "../connections/ProfileManager";
import { useServerConnections } from "../connections/use-server-connections";
import { ServerWorkspaces } from "../connections/ServerWorkspaces";
import { connectionStatusLabel } from "../connections/connection-status";
import { FileExplorer } from "../file-explorer/FileExplorer";
import { ProbeStatus } from "../connections/ProbeStatus";
import { TerminalPane } from "../console/TerminalPane";
import { TerminalCloseDialog } from "../../TerminalCloseDialog";
import type { TerminalClosePreview } from "../../../shared/terminal-ui";
import { ExecutionPane } from "../execution/ExecutionPane";
import { ExecutionActionDialog } from "../../ExecutionActionDialog";
import type { ExecutionActionPreview } from "../../../shared/execution-ui";
import { TransferShelf } from "../transfers/TransferShelf";
import { TaskManager } from "../tasks/TaskManager";
import { ViewerPane } from "../viewers/ViewerPane";
import { RemotePreviewPane } from "../viewers/RemotePreviewPane";
import { isViewerKind, type ViewerKind } from "../../../shared/viewers/preview-policy";
import {
  RelayWorkspace,
  useRelayDropTarget,
} from "../transfers/RelayWorkspace";

const labels: Record<WindowKind, string> = {
  home: "Home",
  connections: "Servers",
  files: "Files",
  text: "Text",
  image: "Image",
  log: "Log",
  media: "Image",
  archive: "Archive",
  workbook: "Spreadsheet",
  pdf: "PDF",
  web: "Web preview",
  execution: "Program output",
  terminal: "Terminal",
  tasks: "Tasks",
  settings: "Settings",
};
const icons: Record<WindowKind, string> = {
  home: "Home",
  connections: "▤",
  files: "▱",
  text: "≡",
  image: "▧",
  log: "≡",
  media: "▧",
  archive: "▣",
  workbook: "▦",
  pdf: "▤",
  web: "◎",
  execution: "▷",
  terminal: "›_",
  tasks: "⇅",
  settings: "⚙",
};
const workspaceBounds = (area: HTMLElement | null): Bounds => ({
  x: 0,
  y: 0,
  width: Math.max(1, area?.clientWidth ?? window.innerWidth),
  height: Math.max(1, area?.clientHeight ?? window.innerHeight),
});

export function DesktopShell({
  snapshot,
  error,
}: {
  snapshot: RuntimeSnapshot | null;
  error: boolean;
}) {
  const preferences = usePreferences();
  const collapsed = preferences?.sidebarCollapsed ?? false;
  const [savingSidebar, setSavingSidebar] = useState(false);
  const workspace = useRef<HTMLDivElement>(null);
  const [windowList, setWindowList] = useState(false);
  useEffect(() => {
    const show = () => setWindowList(true);
    window.addEventListener(WINDOW_LIST_EVENT, show);
    return () => window.removeEventListener(WINDOW_LIST_EVENT, show);
  }, []);
  const modeRequest = useRef(0);
  const pendingViewerOpens = useRef(0);
  const unusedViewerWindows = useRef(new Set<string>());
  const nextId = useRef("");
  const openingWindows = useRef(new Set<string>());
  const manager = useRef<WindowManager | null>(null);
  if (!manager.current)
    manager.current = new WindowManager(workspaceBounds(workspace.current), () => nextId.current);
  const [windows, setWindows] = useState<WindowModel[]>([]);
  const [titles, setTitles] = useState<
    Record<string, { name: string; serverName: string }>
  >({});
  const [activeServer, setActiveServer] = useState<string | null>(null);
  const [terminalClose, setTerminalClose] = useState<{
    preview: TerminalClosePreview;
    windowId: string;
  } | null>(null);
  const [textClose, setTextClose] = useState<WindowModel | null>(null);
  const textCloseDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (textClose) textCloseDialog.current?.showModal();
  }, [textClose]);
  const keepEditing = () => {
    if (!textClose) return;
    textCloseDialog.current?.close();
    setTextClose(null);
    document.querySelector<HTMLTextAreaElement>(
      `.internal-window[data-window-id="${textClose.windowId}"] .text-editor`,
    )?.focus({ preventScroll: true });
  };
  const [executionClose, setExecutionClose] = useState<{
    preview: ExecutionActionPreview;
    windowId: string;
  } | null>(null);
  const [engineBusy, setEngineBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const connections = useServerConnections(setNotice);
  const { sessions } = connections;
  const library = useServerLibrary(
    connections.profiles, sessions, connections.refresh,
    connections.verifying || connections.starting.size > 0 ||
      !snapshot || snapshot.storage.status === "unavailable",
    setNotice,
  );
  useEffect(() => {
    if (snapshot && snapshot.powerSequence > 0)
      setNotice("Connections were closed before sleep. Reconnect to the server.");
  }, [snapshot?.powerSequence]);
  // A saved server can be selected before its first session exists.
  const probeId = sessions.some((s) => s.serverId === activeServer && s.sessionToken)
    ? activeServer : null;
  useEffect(() => {
    let alive = true;
    void window.sshOS.session
      .selectActiveServer(probeId)
      .catch(async () => {
        if (!alive) return;
        await window.sshOS.session.selectActiveServer(null).catch(() => {});
        if (alive && probeId)
          setNotice(
            "Could not start measuring the active server's response time. Select the server again.",
          );
      });
    return () => {
      alive = false;
    };
  }, [probeId]);
  const [shellHydrated, setShellHydrated] = useState(false);
  const [preferredTerminal, setPreferredTerminal] = useState<string | null>(
    null,
  );
  const [displayMode, setDisplayMode] = useState<"desktop" | "console">(
    "desktop",
  );
  const initialSessionBatch = useRef(true);
  const [panel, setPanel] = useState<WindowKind | null>("connections");
  const [panelWindow, setPanelWindow] = useState<string | null>(null);
  const openedHomes = useRef(new Set<string>());
  useEffect(() => {
    let alive = true;
    void window.sshOS.desktop
      .getShellState()
      .then((value) => {
        if (alive) {
          setDisplayMode(value.mode);
          setActiveServer(value.selectedServerId);
          setShellHydrated(true);
        }
      })
      .catch(() => {
        if (alive) setShellHydrated(true);
      });
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (shellHydrated)
      void window.sshOS.desktop
        .updateShellState({ mode: displayMode, selectedServerId: activeServer })
        .catch(() => {});
  }, [displayMode, activeServer, shellHydrated]);
  const mirrored = useRef(new Map<string, string>());
  const update = () => {
    const rows = manager.current!.snapshot();
    setWindows(rows);
  };
  const restoreWindow = (id: string) => {
    const target = manager
      .current!.snapshot()
      .find((row) => row.windowId === id);
    if (target?.kind === "terminal") setPreferredTerminal(id);
    manager.current!.restore(id);
    update();
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(`.internal-window[data-window-id="${id}"]`)
        ?.focus(),
    );
  };
  const openFor = async (
    kind: WindowKind,
    session?: SessionView,
    newWindow = false,
  ) => {
    if (kind === "files" && newWindow) {
      setPanel(null);
      setDisplayMode("desktop");
    }
    const openingKey = `${kind}:${session?.serverId}:${session?.generation}`;
    if (openingWindows.current.has(openingKey)) return;
    openingWindows.current.add(openingKey);
    try {
      if (["files", "terminal"].includes(kind) && session && !newWindow) {
        const previous = manager
          .current!.snapshot()
          .filter(
            (row) =>
              row.kind === kind &&
              row.serverId === session.serverId &&
              row.sessionGeneration === session.generation,
          )
          .sort((a, b) => b.lastFocusedSequence - a.lastFocusedSequence)[0];
        if (previous) {
          restoreWindow(previous.windowId);
          return;
        }
      }
      const registered = windowModelSchema.parse(
        await (kind === "terminal" && session?.sessionToken
          ? window.sshOS.terminal.open(session.sessionToken)
          : window.sshOS.desktop.registerWindow(
              kind,
              session?.sessionToken ?? undefined,
            )),
      );
      if (
        manager
          .current!.snapshot()
          .some((row) => row.windowId === registered.windowId)
      )
        manager.current!.restore(registered.windowId);
      else {
        nextId.current = registered.windowId;
        manager.current!.open(
          kind,
          registered.serverId,
          registered.sessionGeneration,
          registered.resourceId,
        );
      }
      if (kind === "terminal") setPreferredTerminal(registered.windowId);
      setNotice("");
      update();
    } catch (error) {
      reportWindowLimit(error);
      setNotice(
        "Could not open the window. Check the connection and number of open windows.",
      );
    } finally {
      openingWindows.current.delete(openingKey);
    }
  };
  const openViewer = async (
    entryToken: string,
    kind: ViewerKind | "web",
    stillSelected: () => boolean = () => true,
  ) => {
    const request = modeRequest.current;
    pendingViewerOpens.current++;
    try {
      const registered = windowModelSchema.parse(
        await (kind === "web"
          ? window.sshOS.web.open(entryToken)
          : window.sshOS.viewer.open(entryToken, kind)),
      );
      unusedViewerWindows.current.add(registered.windowId);
      if (request === modeRequest.current && stillSelected()) {
        attachRegistered(registered);
        unusedViewerWindows.current.delete(registered.windowId);
      }
    } finally {
      // Concurrent opens can resolve to the same viewer, including an existing draft.
      if (--pendingViewerOpens.current === 0) {
        const unused = [...unusedViewerWindows.current];
        unusedViewerWindows.current.clear();
        const retained = new Set(manager.current!.snapshot().map(row => row.windowId));
        await Promise.all(unused.filter(id => !retained.has(id)).map(id =>
          window.sshOS.desktop.closeWindow(id).catch(() => {}),
        ));
      }
    }
  };
  const reopenExecution = (id: string) => {
    const request = ++modeRequest.current;
    void window.sshOS.execution
      .reopen(id)
      .then((row) => {
        const activate = request === modeRequest.current;
        if (activate && row.serverId) selectServer(row.serverId);
        attachRegistered(row, activate);
      })
      .catch((error) => {
        reportWindowLimit(error);
        setNotice(
          "Could not open the output window. Check the window limit and task records.",
        );
      });
  };
  const removeWindow = (id: string) => {
    manager.current!.close(id);
    mirrored.current.delete(id);
    setTitles((value) => {
      const next = { ...value };
      delete next[id];
      return next;
    });
    update();
  };
  const closeWindow = async (row: WindowModel) => {
    try {
      if (row.kind === "terminal") {
        const preview = await window.sshOS.terminal.previewClose(row.windowId);
        if (preview.active) {
          setTerminalClose({ preview, windowId: row.windowId });
          return;
        }
      }
      if (row.kind === "execution") {
        const preview = await window.sshOS.execution.previewAction(
          row.windowId,
          "close_window",
        );
        if (preview.active) {
          setExecutionClose({ preview, windowId: row.windowId });
          return;
        }
      }
      await window.sshOS.desktop.closeWindow(row.windowId);
      removeWindow(row.windowId);
    } catch (error) {
      if (errorCodeOf(error) === "TEXT_UNSAVED") {
        setTextClose(row);
        return;
      }
      setNotice("Could not close the window. Check the program status and try again.");
    }
  };
  useEffect(() => {
    let alive = true;
    void window.sshOS.desktop
      .getWindowSnapshot()
      .then((rows) => {
        if (!alive) return;
        if (rows.length) {
          manager.current!.restoreSnapshot(
            rows.map((row) => windowModelSchema.parse(row)),
          );
          update();
        } else {
          setPanel("connections");
          void openFor("connections");
        }
      })
      .catch(() => setNotice("Could not load the workspace."));
    const resized = () => {
      manager.current!.resizeArea(workspaceBounds(workspace.current));
      update();
    };
    const observer = new ResizeObserver(resized);
    if (workspace.current) observer.observe(workspace.current);
    const timer = setInterval(() => {
      const rows = manager.current!.snapshot();
      for (const row of rows) {
        const {
          kind: _kind,
          serverId: _server,
          sessionGeneration: _generation,
          resourceId: _resource,
          ...layout
        } = row;
        const serialized = JSON.stringify(layout);
        if (mirrored.current.get(row.windowId) === serialized) continue;
        mirrored.current.set(row.windowId, serialized);
        void window.sshOS.desktop.updateWindowLayout(layout).catch(() => {
          mirrored.current.delete(row.windowId);
        });
      }
    }, 250);
    return () => {
      alive = false;
      clearInterval(timer);
      observer.disconnect();
    };
  }, []);
  useEffect(() => {
    for (const session of sessions) {
      const key = `${session.serverId}:${session.generation}`;
      if (
        session.status === "connected" &&
        session.sessionToken &&
        !openedHomes.current.has(key)
      ) {
        openedHomes.current.add(key);
        for (const old of manager
          .current!.snapshot()
          .filter(
            (row) =>
              row.kind === "home" &&
              row.serverId === session.serverId &&
              row.sessionGeneration !== session.generation,
          )) {
          void window.sshOS.desktop
            .closeWindow(old.windowId)
            .then(() => removeWindow(old.windowId))
            .catch(() => {});
        }
        if (initialSessionBatch.current)
          setActiveServer((current) => current ?? session.serverId);
        else setActiveServer(session.serverId);
        setPanel((current) => (current === "connections" ? null : current));
        void openFor("home", session);
      }
    }
    if (sessions.length) initialSessionBatch.current = false;
  }, [sessions]);
  const selected = sessions.find((row) => row.serverId === activeServer);
  const selectedProfile = connections.profiles.find((p) => p.id === activeServer);
  useEffect(() => {
    // Sidebar membership does not control access to historical windows.
    if (!activeServer || !connections.loaded) return;
    if (selectedProfile && !selectedProfile.hiddenFromSidebar) return;
    const retained = windows.some((row) =>
      row.serverId === activeServer && row.kind !== "home");
    if (!retained) setActiveServer(null);
  }, [activeServer, selectedProfile, connections.loaded, windows]);
  const selectServer = (id: string | null) => {
    modeRequest.current++;
    setPreferredTerminal(null);
    setActiveServer(id);
    setPanel(null);
  };
  const currentConsole =
    windows.find(
      (row) =>
        row.kind === "terminal" &&
        row.serverId === activeServer &&
        row.windowId === preferredTerminal,
    ) ??
    windows
      .filter(
        (row) =>
          row.kind === "terminal" &&
          row.serverId === activeServer &&
          row.sessionGeneration === selected?.generation,
      )
      .sort((a, b) => b.lastFocusedSequence - a.lastFocusedSequence)[0];
  const attachRegistered = (registered: WindowModel, activate = true) => {
    if (
      manager
        .current!.snapshot()
        .some((row) => row.windowId === registered.windowId)
    )
      manager.current!.restore(registered.windowId);
    else {
      nextId.current = registered.windowId;
      manager.current!.open(
        registered.kind,
        registered.serverId,
        registered.sessionGeneration,
        registered.resourceId,
      );
    }
    if (activate) {
      setPanel(null);
      setDisplayMode("desktop");
    }
    update();
  };
  const openFolder = async (token: string) => {
    const request = modeRequest.current;
    const registered = windowModelSchema.parse(
      await window.sshOS.file.openFolder(token),
    );
    attachRegistered(registered, request === modeRequest.current);
  };
  const chooseMode = async (mode: "desktop" | "console") => {
    const request = ++modeRequest.current;
    setPanel(null);
    setDisplayMode(mode);
    if (mode !== "console") return;
    try {
      const current = await connections.refresh();
      if (request !== modeRequest.current) return;
      const available = current.filter(
        (row) => row.status === "connected" && row.sessionToken,
      );
      const latest = activeServer
        ? current.find((row) => row.serverId === activeServer)
        : available.length === 1
          ? available[0]
          : undefined;
      if (latest && !activeServer) setActiveServer(latest.serverId);
      if (latest && currentConsole?.sessionGeneration !== latest.generation)
        setPreferredTerminal(null);
      if (
        latest?.status === "connected" &&
        latest.sessionToken &&
        !manager
          .current!.snapshot()
          .some(
            (row) =>
              row.kind === "terminal" &&
              row.serverId === latest.serverId &&
              row.sessionGeneration === latest.generation,
          )
      )
        await openFor("terminal", latest);
    } catch {
      setNotice("Could not verify the terminal connection. Try again.");
    }
  };
  const openPanel = async (kind: WindowKind) => {
    modeRequest.current++;
    setPanel(kind);
    if (kind === "files") {
      if (!selected || selected.status !== "connected") return;
      await openFor(kind, selected);
      const row = manager
        .current!.snapshot()
        .filter(
          (row) =>
            row.kind === "files" &&
            row.serverId === selected.serverId &&
            row.sessionGeneration === selected.generation,
        )
        .sort((a, b) => b.lastFocusedSequence - a.lastFocusedSequence)[0];
      setPanelWindow(row?.windowId ?? null);
    } else await openFor(kind);
  };
  const isHidden = (row: WindowModel) =>
    ["connections", "settings", "tasks"].includes(row.kind)
      ? panel !== row.kind
      : row.kind === "files" &&
          panel === "files" &&
          row.windowId === panelWindow
        ? false
        : displayMode !== "desktop" || row.serverId !== activeServer;
  const foreground = windows
    .filter(
      (row) =>
        row.kind !== "home" &&
        row.kind !== "terminal" &&
        row.mode !== "minimized" &&
        !isHidden(row),
    )
    .sort((a, b) => b.lastFocusedSequence - a.lastFocusedSequence)[0]?.windowId;
  const viewerProps = (row: WindowModel) => {
    const session = sessions.find(
      (item) => item.serverId === row.serverId && item.generation === row.sessionGeneration,
    );
    return {
      windowId: row.windowId,
      ...(session ? { session } : {}),
      onName: (name: string, serverName: string) =>
        setTitles((value) => ({
          ...value,
          [row.windowId]: { name, serverName },
        })),
    };
  };
  return (
    <RelayWorkspace
      sessions={sessions}
      shellClass={`desktop mode-${displayMode}`}
    >
      <div className="shell-plane" data-sidebar-collapsed={collapsed}>
      <aside className="sidebar" id="server-sidebar" hidden={collapsed}>
        <BowDropTarget />
        <nav aria-label="Main navigation">
          {(
            [
              ["files", "sFTP"],
              ["settings", "Settings"],
            ] as const
          ).map(([kind, label]) => (
            <button
              key={kind}
              aria-pressed={panel === kind}
              disabled={kind === "files" && selected?.status !== "connected"}
              onClick={() => {
                void openPanel(kind);
              }}
            >
              <ShellIcon name={kind} />{label}
            </button>
          ))}
        </nav>
        <ServerWorkspaces
          library={library}
          manage={() => void openPanel("connections")}
          managing={panel === "connections"}
          selectedId={activeServer}
          select={selectServer}
          power={connections.power}
          starting={connections.starting}
        />
        <div className="sidebar-status">
          <span>
            {selected ? connectionStatusLabel(selected.status) : selectedProfile
              ? selectedProfile.lastConnectedAt ? "Disconnected" : "Not connected"
              : "Waiting for connection"}
          </span>
          {selected?.status === "connected" && (
            <ProbeStatus
              value={snapshot?.probe}
              serverId={selected.serverId}
              generation={selected.generation}
            />
          )}
        </div>
      </aside>
      <button className="sidebar-divider" type="button"
        aria-expanded={!collapsed} aria-controls="server-sidebar"
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        disabled={!preferences}
        aria-disabled={savingSidebar || !preferences}
        onClick={async () => {
          if (savingSidebar) return;
          setSavingSidebar(true);
          try {
            await window.sshOS.settings.setSidebarCollapsed(!collapsed);
          } catch {
            setNotice("Could not save the sidebar preference.");
          } finally {
            setSavingSidebar(false);
          }
        }}>
        <ShellIcon name={collapsed ? "expand" : "collapse"} />
      </button>
      <div className="desktop-area" ref={workspace}
        style={{ zoom: displayMode === "desktop" && (!panel || panel === "files") ? (preferences?.desktopScale ?? 90) / 100 : 1 }}>
        {!selected && (
          <p className="workspace-empty">
            {selectedProfile
              ? `Press the power button beside ${selectedProfile.name} to connect.`
              : "Choose a server and press its power button to connect."}
          </p>
        )}
        {displayMode === "console" &&
          selected &&
          !currentConsole && (
            <div className="workspace-empty">
              <p>No terminals open.</p>
              <button
                disabled={selected.status !== "connected"}
                onClick={() => {
                  void openFor("terminal", selected);
                }}
              >
                Open terminal
              </button>
            </div>
          )}
        {windows.map((row) =>
          row.kind === "home" ? (
            <section
              key={row.windowId}
              className="desktop-home"
              hidden={
                displayMode !== "desktop" ||
                row.serverId !== activeServer ||
                row.sessionGeneration !== selected?.generation
              }
              inert={
                displayMode !== "desktop" ||
                row.serverId !== activeServer ||
                panel !== null
              }
            >
              <FileExplorer
                desktop
                active={row.serverId === activeServer && row.sessionGeneration === selected?.generation && displayMode === "desktop" && panel === null}
                workspaceRevision={modeRequest}
                openFolder={openFolder}
                newWindow={() => {
                  if (selected) void openFor("files", selected, true);
                }}
                windowId={row.windowId}
                generation={row.sessionGeneration!}
                {...(sessions.find(
                  (session) => session.serverId === row.serverId,
                )
                  ? {
                      session: sessions.find(
                        (session) => session.serverId === row.serverId,
                      )!,
                    }
                  : {})}
                openViewer={openViewer}
                openExecution={attachRegistered}
                storageHealthy={Boolean(
                  snapshot && snapshot.storage.status !== "unavailable",
                )}
              />
            </section>
          ) : row.kind === "terminal" ? (
            <section
              key={row.windowId}
              role="region"
              aria-label={`${titles[row.windowId]?.name ?? "Terminal"} · ${sessions.find((s) => s.serverId === row.serverId)?.serverName ?? ""}`}
              data-terminal-window-id={row.windowId}
              className="console-workspace"
              hidden={
                displayMode !== "console" ||
                row.windowId !== currentConsole?.windowId
              }
              inert={
                displayMode !== "console" ||
                row.windowId !== currentConsole?.windowId ||
                panel !== null
              }
            >
              <div className="console-tabs">
                {windows
                  .filter(
                    (t) => t.kind === "terminal" && t.serverId === activeServer,
                  )
                  .map((t) => (
                    <div
                      className="console-tab"
                      data-active={t.windowId === row.windowId}
                      data-terminal-id={t.windowId}
                      key={t.windowId}
                    >
                      <button
                        className="console-tab-select"
                        data-window-id={t.windowId}
                        aria-pressed={t.windowId === row.windowId}
                        onClick={() => restoreWindow(t.windowId)}
                      >
                        {titles[t.windowId]?.name ?? "Terminal"}
                        {t.sessionGeneration !== selected?.generation
                          ? " · Previous connection"
                          : ""}
                      </button>
                      <button
                        className="console-tab-close"
                        aria-label={`Close ${titles[t.windowId]?.name ?? "Terminal"} tab`}
                        title="Close tab"
                        onClick={() => {
                          void closeWindow(t);
                        }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                <button
                  onClick={() => {
                    if (selected) void openFor("terminal", selected, true);
                  }}
                >
                  New terminal
                </button>
              </div>
              <TerminalPane
                windowId={row.windowId}
                visible={
                  displayMode === "console" &&
                  row.windowId === currentConsole?.windowId &&
                  panel === null
                }
                onName={(name, serverName) =>
                  setTitles((value) => ({
                    ...value,
                    [row.windowId]: { name, serverName },
                  }))
                }
              />
            </section>
          ) : (
            <WindowFrame
              blocked={
                panel !== null &&
                !(
                  ["connections", "settings", "tasks"].includes(row.kind) ||
                  (panel === "files" && row.windowId === panelWindow)
                )
              }
              hidden={isHidden(row)}
              overlay={
                ["connections", "settings", "tasks"].includes(row.kind) ||
                (row.windowId === panelWindow && panel === "files")
              }
              key={row.windowId}
              model={row}
              title={`${labels[row.kind]}${titles[row.windowId] ? ` / ${titles[row.windowId]!.name}` : ""}${row.serverId ? ` · ${sessions.find((session) => session.serverId === row.serverId)?.serverName ?? titles[row.windowId]?.serverName ?? "Connection lost"}` : ""}`}
              focus={() => {
                manager.current!.focus(row.windowId);
                update();
              }}
              minimize={() => {
                manager.current!.minimize(row.windowId);
                update();
              }}
              maximize={() => {
                manager.current!.toggleMaximize(row.windowId);
                update();
              }}
              move={(bounds) => {
                manager.current!.moveResize(row.windowId, bounds);
                update();
              }}
              close={() => {
                if (
                  ["connections", "settings", "tasks"].includes(row.kind) ||
                  (panel === "files" && row.windowId === panelWindow)
                )
                  setPanel(null);
                else void closeWindow(row);
              }}
            >
              {row.kind === "web" ? (
                <WebPreviewPane
                  windowId={row.windowId}
                  visible={
                    foreground === row.windowId &&
                    row.mode !== "minimized" &&
                    displayMode === "desktop" &&
                    !panel
                  }
                />
              ) : row.kind === "execution" ? (
                <ExecutionPane
                  windowId={row.windowId}
                  visible={row.mode !== "minimized"}
                  onName={(name, serverName) =>
                    setTitles((value) => ({
                      ...value,
                      [row.windowId]: { name, serverName },
                    }))
                  }
                />
              ) : row.kind === "text" || row.kind === "image" ? (
                <ViewerPane kind={row.kind} {...viewerProps(row)}
                  active={row.serverId === activeServer && displayMode === "desktop"} />
              ) : isViewerKind(row.kind) ? (
                <RemotePreviewPane kind={row.kind} {...viewerProps(row)}
                  active={row.serverId === activeServer && displayMode === "desktop"}
                  registerTextWindow={attachRegistered}
                  onClose={() => void closeWindow(row)} />
              ) : row.kind === "files" ? (
                <FileExplorer
                  active={row.serverId === activeServer &&
                    ((displayMode === "desktop" && panel === null) ||
                      (panel === "files" && panelWindow === row.windowId))}
                  workspaceRevision={modeRequest}
                  openFolder={openFolder}
                  newWindow={() => {
                    const session = sessions.find(s => s.serverId === row.serverId &&
                      s.generation === row.sessionGeneration);
                    if (session) void openFor("files", session, true);
                  }}
                  openExecution={attachRegistered}
                  storageHealthy={Boolean(
                    snapshot && snapshot.storage.status !== "unavailable",
                  )}
                  openViewer={openViewer}
                  windowId={row.windowId}
                  generation={row.sessionGeneration!}
                  {...(sessions.find(
                    (session) => session.serverId === row.serverId,
                  )
                    ? {
                        session: sessions.find(
                          (session) => session.serverId === row.serverId,
                        )!,
                      }
                    : {})}
                />
              ) : row.kind === "connections" ? (
                <ProfileManager
                  selectServer={selectServer}
                  library={library}
                  connect={connections.prompt}
                />
              ) : row.kind === "settings" ? (
                <SettingsPane
                  version={snapshot?.appVersion ?? "unavailable"}
                  visible={panel === "settings"}
                />
              ) : row.kind === "tasks" ? (
                <TaskManager openExecution={reopenExecution} />
              ) : (
                <section className="app-content">
                  <h2>{labels[row.kind]}</h2>
                  <p>Check the server connection and available features.</p>
                </section>
              )}
            </WindowFrame>
          ),
        )}
        {notice && (
          <p className="desktop-notice" role="alert">
            {notice}
          </p>
        )}
        {snapshot?.storage.status === "unavailable" && (
          <div className="storage-error" role="alert">
            <p>
              Could not read app data. Changes are locked to preserve existing data.
            </p>
            <p>{snapshot.storage.path}</p>
            <button
              onClick={() => {
                void window.sshOS.settings
                  .retryStorage()
                  .catch(() => setNotice("Could not recheck local storage."));
              }}
            >
              Recheck storage
            </button>
          </div>
        )}
        <div className="engine-state">
          <output aria-live="polite" data-testid="engine-state">
            {error
              ? "Could not determine the app state."
              : snapshot?.engine === "ready"
                ? "Connection engine ready"
                : snapshot?.engine === "stopped"
                  ? "Connection engine stopped."
                  : "Starting connection engine"}
          </output>
          {snapshot?.engine === "stopped" && (
            <button
              disabled={engineBusy}
              onClick={() => {
                setEngineBusy(true);
                void window.sshOS.lifecycle
                  .restartEngine()
                  .catch(() =>
                    setNotice(
                      "Could not restart the connection engine. Try again.",
                    ),
                  )
                  .finally(() => setEngineBusy(false));
              }}
            >
              Restart connection engine
            </button>
          )}
        </div>
      </div>
      </div>
      {library.dialog}
      {connections.dialogs}
      {windowList && (
        <WindowList
          rows={windows.filter((row) => row.kind !== "home")}
          title={(row) =>
            `${titles[row.windowId]?.name ?? labels[row.kind]}${row.serverId ? " · " + (sessions.find((session) => session.serverId === row.serverId)?.serverName ?? titles[row.windowId]?.serverName ?? "Connection lost") : ""}`
          }
          dismiss={() => setWindowList(false)}
          select={(id) => {
            const row = windows.find((value) => value.windowId === id);
            if (!row) return;
            modeRequest.current++;
            setWindowList(false);
            if (row.serverId) setActiveServer(row.serverId);
            if (["connections", "settings", "tasks"].includes(row.kind))
              setPanel(row.kind);
            else {
              setPanel(null);
              setDisplayMode(row.kind === "terminal" ? "console" : "desktop");
            }
            restoreWindow(id);
          }}
          closeWindow={(row) => {
            setWindowList(false);
            void closeWindow(row);
          }}
        />
      )}
      {snapshot?.closing && (
        <div className="shutdown-overlay" role="status">
          Finishing tasks before exit · Up to 10 seconds after confirmation
        </div>
      )}
      {textClose && (
        <dialog
          ref={textCloseDialog}
          className="connection-dialog"
          aria-label="Confirm closing text editor"
          onCancel={(event) => {
            event.preventDefault();
            keepEditing();
          }}
        >
          <h2>Discard changes and close?</h2>
          <p>Unsaved changes will be lost.</p>
          <button onClick={keepEditing}>Keep editing</button>
          <button
            onClick={() => {
              const target = textClose;
              void window.sshOS.viewer
                .discardEditing(target.windowId)
                .then(() => window.sshOS.desktop.closeWindow(target.windowId))
                .then(() => {
                  removeWindow(target.windowId);
                  setTextClose(null);
                })
                .catch(() => setNotice("Could not close the text window."));
            }}
          >
            Discard and close
          </button>
        </dialog>
      )}
      {terminalClose && (
        <TerminalCloseDialog
          preview={terminalClose.preview}
          close={() => setTerminalClose(null)}
          done={() => removeWindow(terminalClose.windowId)}
        />
      )}
      {executionClose && (
        <ExecutionActionDialog
          preview={executionClose.preview}
          close={() => setExecutionClose(null)}
          hidden={() => removeWindow(executionClose.windowId)}
        />
      )}
      {displayMode === "desktop" && (
        <footer className="taskbar">
          {windows
            .filter(
              (row) =>
                ![
                  "home",
                  "terminal",
                  "connections",
                  "settings",
                  "tasks",
                ].includes(row.kind) && row.serverId === activeServer,
            )
            .map((row) => (
              <button
                className={row.focused ? "active" : ""}
                title={titles[row.windowId]?.name ?? labels[row.kind]}
                data-window-id={row.windowId}
                key={row.windowId}
                onClick={() => {
                  modeRequest.current++;
                  setPanel(null);
                  restoreWindow(row.windowId);
                }}
              >
                {icons[row.kind]}{" "}
                {titles[row.windowId]?.name ?? labels[row.kind]}
              </button>
            ))}
        </footer>
      )}
      <div className="desktop-statusbar">
        <TransferShelf openTasks={() => void openPanel("tasks")} />
        <nav className="mode-switch" aria-label="Workspace mode">
          {(["desktop", "console"] as const).map((mode) => {
            const label = mode === "desktop" ? "Desktop" : "Console";
            return <button key={mode} type="button" aria-label={label}
              aria-pressed={displayMode === mode} onClick={() => void chooseMode(mode)}>
              <ShellIcon name={mode} />
              <span role="tooltip" className="mode-tooltip">{label}</span>
            </button>;
          })}
        </nav>
      </div>
    </RelayWorkspace>
  );
}

function BowDropTarget() {
  const target = useRelayDropTarget();
  return (
    <div className="brand" {...target}>
      <img src={logo} alt="" draggable={false} />
      <strong>
        sshOS
        <small>
          {target["data-relay-ready"] ? "Copy to another server" : "sshOS"}
        </small>
      </strong>
    </div>
  );
}

function WindowFrame({
  hidden = false,
  overlay = false,
  blocked = false,
  model,
  title,
  focus,
  minimize,
  maximize,
  close,
  move,
  children,
}: {
  hidden?: boolean;
  overlay?: boolean;
  blocked?: boolean;
  model: WindowModel;
  title: string;
  focus(): void;
  minimize(): void;
  maximize(): void;
  close(): void;
  move(bounds: Bounds): void;
  children: React.ReactNode;
}) {
  const drag = useRef<{
    x: number;
    y: number;
    bounds: Bounds;
    edge: ResizeEdge | null;
    pointer: number;
  } | null>(null);
  const frame = useRef<number | null>(null);
  const latest = useRef<{ x: number; y: number } | null>(null);
  const [menu, setMenu] = useState(false);
  const [keyboard, setKeyboard] = useState<{
    kind: "move" | "resize";
    start: Bounds;
  } | null>(null);
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    if (
      !hidden &&
      !blocked &&
      model.focused &&
      root.current &&
      !root.current.contains(document.activeElement)
    )
      root.current.focus();
  }, [model.focused, hidden, blocked]);
  const begin = (event: PointerEvent<HTMLElement>, edge: ResizeEdge | null) => {
    if (
      overlay ||
      model.mode !== "normal" ||
      event.button !== 0 ||
      (event.target as HTMLElement).closest("button")
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      bounds: { ...model.bounds },
      edge,
      pointer: event.pointerId,
    };
  };
  const flush = () => {
    frame.current = null;
    const current = drag.current;
    const point = latest.current;
    if (!current || !point) return;
    const area = root.current?.parentElement ?? null;
    const scale = area && area.clientWidth ? area.getBoundingClientRect().width / area.clientWidth : 1;
    const dx = (point.x - current.x) / scale;
    const dy = (point.y - current.y) / scale;
    move(
      current.edge
        ? resizeBounds(
            current.bounds,
            current.edge,
            dx,
            dy,
            model.kind,
            workspaceBounds(area),
          )
        : {
            ...current.bounds,
            x: current.bounds.x + dx,
            y: current.bounds.y + dy,
          },
    );
  };
  const pointerMove = (event: PointerEvent<HTMLElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    latest.current = { x: event.clientX, y: event.clientY };
    if (frame.current === null) frame.current = requestAnimationFrame(flush);
  };
  const end = () => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      flush();
    }
    drag.current = null;
    latest.current = null;
  };
  useEffect(() => {
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("blur", end);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, []);
  // React portal events bubble through their owner even outside this frame.
  const ownsKey = (event: KeyboardEvent) =>
    !event.defaultPrevented &&
    !event.nativeEvent.isComposing &&
    root.current?.contains(event.target as Node) &&
    !(event.target as HTMLElement).closest('dialog[open],[role="menu"]');
  const tab = (event: KeyboardEvent) => {
    if (
      event.key !== "Tab" ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      keyboard ||
      !ownsKey(event) ||
      (event.target as HTMLElement).closest(".terminal-host")
    )
      return;
    const controls = [
      ...root.current!.querySelectorAll<HTMLElement>(
        "button,input,select,textarea,a[href],[tabindex]",
      ),
    ].filter(
      (node) =>
        node.tabIndex >= 0 &&
        !node.matches(":disabled") &&
        node.getClientRects().length > 0 &&
        !node.closest("[inert]"),
    );
    const active = document.activeElement;
    // A folder change can leave focus on the list until a row is selected.
    const index = active?.matches('[role="list"]')
      ? controls.findIndex((node) => active.contains(node))
      : controls.indexOf(active as HTMLElement);
    const next = event.shiftKey ? index - 1 : index + 1;
    event.preventDefault();
    if (index < 0 && !event.shiftKey) {
      controls[0]?.focus();
      return;
    }
    if (next >= 0 && next < controls.length) {
      controls[next]!.focus();
      return;
    }
    if (overlay) {
      (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
      return;
    }
    document
      .querySelector<HTMLElement>(
        `.taskbar [data-window-id="${model.windowId}"]`,
      )
      ?.focus();
  };
  const key = (event: KeyboardEvent) => {
    if (!ownsKey(event)) return;
    if (overlay && event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (!keyboard) return;
    if (event.key === "Escape") {
      event.preventDefault();
      move(keyboard.start);
      setKeyboard(null);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      setKeyboard(null);
      return;
    }
    if (
      !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)
    )
      return;
    event.preventDefault();
    const amount = event.shiftKey ? 1 : 10;
    const dx =
      event.key === "ArrowLeft"
        ? -amount
        : event.key === "ArrowRight"
          ? amount
          : 0;
    const dy =
      event.key === "ArrowUp"
        ? -amount
        : event.key === "ArrowDown"
          ? amount
          : 0;
    move(
      keyboard.kind === "move"
        ? { ...model.bounds, x: model.bounds.x + dx, y: model.bounds.y + dy }
        : {
            ...model.bounds,
            width: Math.max(1, model.bounds.width + dx),
            height: Math.max(1, model.bounds.height + dy),
          },
    );
  };
  return (
    <section
      ref={root}
      data-window-id={model.windowId}
      hidden={hidden}
      className={`internal-window ${overlay ? "navigation-window" : ""} ${model.focused ? "focused" : ""} ${model.mode === "minimized" ? "is-minimized" : ""}`}
      aria-label={title}
      role="region"
      tabIndex={-1}
      aria-hidden={model.mode === "minimized"}
      inert={hidden || blocked || model.mode === "minimized"}
      onKeyDownCapture={tab}
      onKeyDown={key}
      onFocusCapture={() => {
        if (!model.focused) focus();
      }}
      onPointerDown={focus}
      style={{
        position: "absolute",
        left: model.bounds.x,
        top: model.bounds.y,
        width: model.bounds.width,
        height: model.bounds.height,
        zIndex: overlay ? 100000 : 10 + model.lastFocusedSequence,
      }}
    >
      <div
        className="window-title"
        onPointerDown={(event) => begin(event, null)}
        onPointerMove={pointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onDoubleClick={(event) => {
          if (!(event.target as HTMLElement).closest("button")) maximize();
        }}
      >
        <button
          hidden={overlay}
          aria-label={`${title} window menu`}
          onClick={() => setMenu(!menu)}
        >
          ⋮
        </button>
        <strong>{title}</strong>
        <button aria-label={`Minimize ${title}`} onClick={minimize}>
          −
        </button>
        <button aria-label={`Maximize or restore ${title}`} onClick={maximize}>
          □
        </button>
        <button aria-label={`Close ${title}`} onClick={close}>
          ×
        </button>
      </div>
      {menu && (
        <menu className="window-menu">
          <li>
            <button
              onClick={() => {
                setKeyboard({ kind: "move", start: { ...model.bounds } });
                setMenu(false);
                root.current?.focus();
              }}
            >
              Move
            </button>
          </li>
          <li>
            <button
              onClick={() => {
                setKeyboard({ kind: "resize", start: { ...model.bounds } });
                setMenu(false);
                root.current?.focus();
              }}
            >
              Resize
            </button>
          </li>
        </menu>
      )}
      <div className="window-body">{children}</div>
      {model.mode === "normal" &&
        (["n", "s", "e", "w", "ne", "nw", "se", "sw"] as ResizeEdge[]).map(
          (edge) => (
            <div
              key={edge}
              className={`window-resize edge-${edge}`}
              aria-hidden="true"
              onPointerDown={(event) => begin(event, edge)}
              onPointerMove={pointerMove}
              onPointerUp={end}
              onPointerCancel={end}
            />
          ),
        )}
    </section>
  );
}
