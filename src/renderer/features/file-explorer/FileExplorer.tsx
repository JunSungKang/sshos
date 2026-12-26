import { ExplorerEntries } from "./ExplorerEntries";
import { ExplorerAddress, ExplorerTree } from "./ExplorerNavigation";
import { ExplorerBatchDialog, type BatchAction } from "./ExplorerBatchDialog";
import {
  addressPath,
  previewKind,
  initialSort,
  sortEntries,
  visit,
  type FolderHistory,
  type SortOrder,
} from "./explorer-model";
import "./explorer.css";
import { FileContextMenu } from "./FileContextMenu";
import { FilePropertiesDialog } from "./FilePropertiesDialog";
import { createPortal } from "react-dom";
import { usePreferences } from "../settings/preferences";
import { reportWindowLimit } from "../desktop/window-limit";
import { errorCodeOf } from "../../../shared/errors";
import { ErrorPanel } from "../../ErrorPanel";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  archiveFolderName,
  type DirectoryPage,
  type EntryView,
} from "../../../shared/files";
import type { MutationOperation } from "../../../shared/mutations";
import type { SessionView } from "../../../shared/session-contracts";
import { ExecutionDialog } from "../execution/ExecutionDialog";
import type { WindowModel } from "../../../shared/windows";
import { TransferDialog } from "../transfers/TransferDialog";
import { MutationDialog } from "./MutationDialog";
import { scheduleFilePage } from "./file-page-scheduler";
import {
  LOG_PAGE_BYTES,
  type ViewerKind,
} from "../../../shared/viewers/preview-policy";
import { FileOpenChoice } from "./FileOpenChoice";
import { scheduleViewerFrame } from "../viewers/viewer-stream-scheduler";
import { useRelayActions } from "../transfers/RelayWorkspace";
import { relaySource } from "../transfers/relay-input";

const explain = (error: unknown) => {
  reportWindowLimit(error);
  return errorCodeOf(error);
};
type TreeRow = {
  path: string;
  name: string;
  token: string;
  parent: string | null;
};
let clipboardSession: string | null = null;
export function FileExplorer({
  windowId,
  session,
  generation,
  openViewer,
  storageHealthy,
  openExecution,
  newWindow,
  desktop = false,
  active,
  workspaceRevision,
  openFolder,
}: {
  desktop?: boolean;
  active: boolean;
  workspaceRevision: React.RefObject<number>;
  openFolder?(token: string): Promise<void>;
  openExecution(model: WindowModel): void;
  storageHealthy: boolean;
  windowId: string;
  session?: SessionView;
  generation: number;
  newWindow(): void;
  openViewer(entryToken: string, kind: ViewerKind | "web", stillSelected?: () => boolean): Promise<void>;
}) {
  const [context, setContext] = useState<{
    x: number;
    y: number;
    row: EntryView;
  } | null>(null);
  const [properties, setProperties] = useState<string | null>(null);
  const [startFallback, setStartFallback] = useState(false);
  const [page, setPage] = useState<DirectoryPage | null>(null);
  const [rows, setRows] = useState<EntryView[]>([]);
  const [tree, setTree] = useState<TreeRow[]>([]);
  const [icons, setIcons] = useState(false);
  const [sort, setSort] = useState<SortOrder>(initialSort);
  const [history, setHistory] = useState<FolderHistory>({
    paths: [],
    index: -1,
  });
  const [treeOpen, setTreeOpen] = useState(false);
  const [batch, setBatch] = useState<BatchAction | null>(null);
  const addressRef = useRef<HTMLInputElement>(null),
    searchRef = useRef<HTMLInputElement>(null);
  const container = useRef<HTMLElement>(null);
  const identity = session?.sessionToken;
  const [hasClipboard, setHasClipboard] = useState(false);
  useEffect(() => {
    const update = () =>
      setHasClipboard(!!identity && clipboardSession === identity);
    update();
    window.addEventListener("sshos-file-clipboard", update);
    return () => window.removeEventListener("sshos-file-clipboard", update);
  }, [identity]);
  const [filter, setFilter] = useState("");
  const preferences = usePreferences();
  const showHidden = preferences?.showHiddenFiles ?? false;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  const selected = selection.length === 1 ? selection[0]! : null;
  const anchor = useRef<string | null>(null);
  const [executionEntry, setExecutionEntry] = useState<string | null>(null);
  const [transferId, setTransferId] = useState<string | null>(null),
    [picking, setPicking] = useState(false);
  const nativeBusy = useRef(false);
  const [mutation, setMutation] = useState<{
    operation: Exclude<MutationOperation, "copy" | "move">;
    token: string;
    name: string;
  } | null>(null);
  const [opening, setOpening] = useState(false);
  const openingRequest = useRef(0);
  const openingBusy = useRef(false);
  const probeToken = useRef<string | null>(null);
  const [choice, setChoice] = useState<{
    entryToken: string;
    name: string;
    path: string;
    server: string;
    size: number;
  } | null>(null);
  const request = useRef(0);
  const alive = useRef(true);
  const connected =
    session?.status === "connected" && session.generation === generation;
  const writable =
    storageHealthy &&
    connected &&
    (session.os === "supported" ||
      (session.os === "unknown" && session.osConfirmed));
  const currentView = useRef({ page, connected });
  currentView.current = { page, connected };
  const selectedRow = selected
    ? rows.find((row) => row.entryToken === selected)
    : undefined;
  const relay = useRelayActions();
  const copySource = (row: EntryView) =>
    storageHealthy && !busy && !opening
      ? relaySource(session, generation, page?.path, row)
      : null;
  const observeMutation = async (id: string) => {
    const origin = page;
    setNotice("Task started. View its record in Tasks.");
    try {
      while (alive.current) {
        const result = await window.sshOS.task.inspect(id);
        if (!alive.current) return;
        if (
          ["completed", "failed", "partial", "result_unknown"].includes(
            result.phase,
          )
        ) {
          setNotice(
            result.phase === "completed"
              ? "Task complete"
              : result.phase === "partial" || result.phase === "result_unknown"
                ? "Outcome needs review. Check Tasks."
                : "Task failed. Check Tasks for the error code.",
          );
          if (
            result.phase === "completed" &&
            currentView.current.connected &&
            currentView.current.page?.path === origin?.path &&
            origin
          )
            await load(() => window.sshOS.file.list(origin.directoryToken));
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    } catch {
      if (alive.current) setNotice("Check progress in Tasks.");
    }
  };
  const load = async (
    action: () => Promise<DirectoryPage>,
    position?: number,
  ) => {
    setContext(null);
    const id = ++request.current;
    setBusy(true);
    setError("");
    setNotice("");
    setSelection([]);
    anchor.current = null;
    try {
      let result = await action();
      if (!alive.current || request.current !== id) return;
      let collected = result.entries;
      // Replacing virtual rows must not strand keyboard users on document.body.
      const list = container.current?.querySelector<HTMLElement>(".office-viewport");
      if (list?.contains(document.activeElement)) list.focus({ preventScroll: true });
      setPage(result);
      setRows(collected);
      setHistory((previous) => visit(previous, result.path, position));
      setTreeOpen(false);
      if (currentView.current.page?.path !== result.path) setFilter("");
      while (result.nextOffset !== null) {
        result = await scheduleFilePage(() => {
          if (!alive.current || request.current !== id)
            throw new Error("REQUEST_CANCELLED");
          return window.sshOS.file.page(result.pageToken, result.nextOffset!);
        });
        if (!alive.current || request.current !== id) return;
        collected = collected.concat(result.entries);
        setRows(collected);
        setPage(result);
      }
      const parts = result.path.split("/").filter(Boolean);
      const parent =
        result.path === "/" ? null : "/" + parts.slice(0, -1).join("/");
      setTree((previous) => {
        const entries = new Map(previous.map((row) => [row.path, row]));
        entries.set(result.path, {
          path: result.path,
          name: parts.at(-1) ?? "/",
          token: result.directoryToken,
          parent,
        });
        if (result.parentToken && parent !== null)
          entries.set(parent, {
            path: parent,
            name: parts.at(-2) ?? "/",
            token: result.parentToken,
            parent: parent === "/" ? null : "/" + parts.slice(0, -2).join("/"),
          });
        for (const row of collected)
          if (row.directoryToken) {
            const path =
              (result.path === "/" ? "" : result.path) + "/" + row.name;
            entries.set(path, {
              path,
              name: row.name,
              token: row.directoryToken,
              parent: result.path,
            });
          }
        return [...entries.values()].slice(-20000);
      });
    } catch (failure) {
      if (alive.current && request.current === id) setError(explain(failure));
    } finally {
      if (alive.current && request.current === id) setBusy(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    void load(() => window.sshOS.file.open(windowId));
    return () => {
      alive.current = false;
      request.current++;
      openingRequest.current++;
      if (probeToken.current)
        void window.sshOS.viewer
          .releaseProbe(probeToken.current)
          .catch(() => {});
    };
  }, [windowId]);
  const filtered = useMemo(() => {
    const search = filter.toLocaleLowerCase();
    return sortEntries(
      rows.filter(
        (row) =>
          (showHidden || !row.name.startsWith(".")) &&
          row.name.toLocaleLowerCase().includes(search),
      ),
      sort,
    );
  }, [rows, filter, sort, showHidden]);
  useEffect(() => {
    if (!showHidden) {
      const allowed = new Set(
        rows
          .filter((row) => !row.name.startsWith("."))
          .map((row) => row.entryToken),
      );
      setSelection((old) => old.filter((token) => allowed.has(token)));
      if (anchor.current && !allowed.has(anchor.current)) anchor.current = null;
    }
  }, [showHidden, rows]);
  const select = (
    token: string | null,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => {
    if (!token) {
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
        setSelection([]);
        anchor.current = null;
      }
      return;
    }
    let next: string[];
    if (event.shiftKey) {
      if (!anchor.current)
        anchor.current =
          filtered.find((row) => row.entryToken)?.entryToken ?? token;
      const a = filtered.findIndex((row) => row.entryToken === anchor.current),
        b = filtered.findIndex((row) => row.entryToken === token);
      next =
        a < 0 || b < 0
          ? [token]
          : filtered
              .slice(Math.min(a, b), Math.max(a, b) + 1)
              .flatMap((row) => (row.entryToken ? [row.entryToken] : []));
      if (event.ctrlKey || event.metaKey)
        next = [...new Set([...selection, ...next])];
    } else if (event.ctrlKey || event.metaKey)
      next = selection.includes(token)
        ? selection.filter((value) => value !== token)
        : [...selection, token];
    else next = [token];
    if (next.length > 100) {
      setNotice("Select up to 100 items at a time.");
      return;
    }
    setSelection(next);
    if (!event.shiftKey) anchor.current = token;
  };
  const transfer = async (
    direction: "upload" | "download",
    entryTokens = selection,
  ) => {
    if (!writable || !page || nativeBusy.current) return;
    nativeBusy.current = true;
    setPicking(true);
    setError("");
    try {
      let result: { previewId: string } | null = null;
      if (direction === "upload") {
        const choices = await window.sshOS.transfer.pickUploadFiles();
        if (choices && alive.current)
          result = await window.sshOS.transfer.previewUpload({
            fileTokens: choices.map((row) => row.token),
            directoryToken: page.directoryToken,
          });
      } else {
        const directory = await window.sshOS.transfer.pickDownloadDirectory();
        if (directory && alive.current)
          result = await window.sshOS.transfer.previewDownload({
            entryTokens,
            directoryToken: directory.token,
          });
      }
      if (result) {
        if (alive.current) setTransferId(result.previewId);
        else await window.sshOS.transfer.releasePreview(result.previewId);
      }
    } catch (failure) {
      if (alive.current) setError(errorCodeOf(failure));
    } finally {
      nativeBusy.current = false;
      if (alive.current) setPicking(false);
    }
  };
  const observeTransfers = async (ids: string[]) => {
    const origin = page;
    setNotice(
      `Queued ${ids.length} transfers. Track them in the transfer shelf or Tasks after closing this window.`,
    );
    try {
      while (alive.current) {
        let offset: number | null = 0;
        const states = new Map<string, string>();
        while (offset !== null) {
          const tasks = await window.sshOS.task.list(offset);
          for (const row of tasks.rows)
            if (ids.includes(row.taskId)) states.set(row.taskId, row.phase);
          offset = tasks.nextOffset;
        }
        if (!alive.current) return;
        if (
          ids.every((id) =>
            [
              "completed",
              "failed",
              "cancelled",
              "interrupted",
              "result_unknown",
              "skipped",
            ].includes(states.get(id) ?? ""),
          )
        ) {
          if (
            ids.some((id) => states.get(id) === "completed") &&
            currentView.current.connected &&
            currentView.current.page?.path === origin?.path &&
            origin
          )
            await load(() => window.sshOS.file.list(origin.directoryToken));
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    } catch {
      /* Tasks remain owned by main; closing this observer does not cancel them. */
    }
  };
  const cancelOpen = () => {
    openingRequest.current++;
    openingBusy.current = false;
    setOpening(false);
    const token = probeToken.current;
    probeToken.current = null;
    if (token) void window.sshOS.viewer.releaseProbe(token).catch(() => {});
  };
  useLayoutEffect(() => {
    if (!active) {
      cancelOpen();
      setChoice(null);
    }
  }, [active]);
  const open = async (row: EntryView) => {
    if (!active || !connected || busy || opening || openingBusy.current || !row.entryToken)
      return;
    if (row.type === "directory") {
      void load(() => window.sshOS.file.enter(row.entryToken!));
      return;
    }
    openingBusy.current = true;
    setOpening(true);
    setError("");
    const id = ++openingRequest.current;
    const revision = workspaceRevision.current;
    const isCurrent = () =>
      alive.current && id === openingRequest.current && revision === workspaceRevision.current;
    let token: string | null = null;
    try {
      const probe = await window.sshOS.viewer.probe(row.entryToken);
      token = probe.probeToken;
      if (!isCurrent()) return;
      probeToken.current = token;
      const samples: Uint8Array[] = [];
      let count = 0,
        sequence = 0,
        path = "",
        size = 0;
      while (isCurrent()) {
        const frame = await scheduleViewerFrame(() => {
          if (!isCurrent())
            throw new Error("REQUEST_CANCELLED");
          return window.sshOS.viewer.next(
            token!,
            probe.readGeneration,
            sequence,
          );
        });
        if (!isCurrent()) return;
        if (frame.status === "waiting") {
          await new Promise((resolve) => setTimeout(resolve, 250));
          continue;
        }
        path = frame.metadata.path;
        size = frame.metadata.size;
        if (frame.status === "end") break;
        count += frame.bytes.length;
        if (count > 4096) throw new Error("INPUT_INVALID");
        samples.push(frame.bytes);
        sequence++;
      }
      if (!isCurrent()) return;
      const signature = new Uint8Array(count);
      let offset = 0;
      for (const bytes of samples) {
        signature.set(bytes, offset);
        offset += bytes.length;
      }
      const kind = previewKind(row.name, signature, size);
      if (kind) await openViewer(row.entryToken, kind, isCurrent);
      else
        setChoice({
          entryToken: row.entryToken,
          name: row.name,
          size,
          path,
          server: session
            ? `${session.serverName} · ${session.username}@${session.host}:${session.port}`
            : "Connection lost",
        });
    } catch (failure) {
      if (isCurrent()) setError(explain(failure));
    } finally {
      if (token) await window.sshOS.viewer.releaseProbe(token).catch(() => {});
      if (probeToken.current === token) probeToken.current = null;
      if (alive.current && id === openingRequest.current) {
        openingBusy.current = false;
        setOpening(false);
      }
    }
  };
  const locked = !connected || busy || opening;
  const path = page?.path ?? session?.homePath ?? "/";
  const home = session?.homePath;
  const server = session
    ? `${session.serverName} · ${session.username}@${session.host}:${session.port}`
    : "Connection lost";
  const navigate = (value: string, position?: number) => {
    if (locked || !page) return;
    const destination = addressPath(value, path, home);
    if (!destination) {
      setError("PATH_UNSUPPORTED");
      return;
    }
    void load(() => window.sshOS.file.atPath(windowId, destination), position);
  };
  const travel = (delta: number) => {
    const index = history.index + delta,
      target = history.paths[index];
    if (target !== undefined) navigate(target, index);
  };
  const refresh = () =>
    void load(() =>
      page
        ? window.sshOS.file.list(page.directoryToken)
        : window.sshOS.file.open(windowId),
    );
  const queueCopy = async (mode: "copy" | "cut") => {
    if (!identity || !writable || locked || !selection.length) return;
    clipboardSession = null;
    window.dispatchEvent(new Event("sshos-file-clipboard"));
    try {
      const result = await window.sshOS.file.clipboardSet(
        windowId,
        selection,
        mode,
      );
      clipboardSession = identity;
      window.dispatchEvent(new Event("sshos-file-clipboard"));
      if (alive.current)
        setNotice(
          `${result.count} items · Choose Paste in the destination folder.`,
        );
    } catch (failure) {
      if (alive.current) setError(explain(failure));
    }
  };
  const paste = async () => {
    if (!page || !writable || locked || !hasClipboard) return;
    try {
      const preview = await window.sshOS.file.clipboardPreview(
        page.directoryToken,
      );
      if (
        alive.current &&
        currentView.current.page?.directoryToken === page.directoryToken
      )
        setBatch({ kind: "paste", preview });
    } catch (failure) {
      if (alive.current) setError(explain(failure));
    }
  };
  const showMenu = (row: EntryView, x: number, y: number) => {
    if (!row.entryToken || locked) return;
    if (!selection.includes(row.entryToken)) {
      setSelection([row.entryToken]);
      anchor.current = row.entryToken;
    }
    setContext({ x, y, row });
  };
  const selectedRows = rows.filter(
    (row) => row.entryToken && selection.includes(row.entryToken),
  );
  const remove = () => {
    if (!selectedRows.length || !writable || locked) return;
    if (selectedRow && selected)
      setMutation({
        operation: "delete",
        token: selected,
        name: selectedRow.name,
      });
    else setBatch({ kind: "delete", rows: selectedRows, path, windowId });
  };
  const rename = () => {
    if (selectedRow && selected && writable && !locked)
      setMutation({
        operation: "rename",
        token: selected,
        name: selectedRow.name,
      });
  };
  const makeFolder = () => {
    if (page && writable && !locked)
      setMutation({ operation: "mkdir", token: page.directoryToken, name: "" });
  };
  const menuActions: { label: string; disabled?: boolean; run(): void }[] = [];
  if (context) {
    if (selectedRow) {
      menuActions.push({ label: "Open", run: () => void open(selectedRow) });
      if (openFolder && selectedRow.directoryToken)
        menuActions.push({
          label: "Open in new window",
          run: () =>
            void openFolder(selectedRow.directoryToken!).catch((e) =>
              setError(explain(e)),
            ),
        });
      if (
        selectedRow.type === "file" &&
        selected &&
        archiveFolderName(selectedRow.name)
      )
        menuActions.push({
          label: "Extract archive…",
          disabled: !writable,
          run: () =>
            setMutation({
              operation: "extract",
              token: selected,
              name: selectedRow.name,
            }),
        });
      if (selectedRow.type === "file" && selected)
        menuActions.push({
          label: "Run…",
          disabled: !writable,
          run: () => setExecutionEntry(selected),
        });
    }
    menuActions.push(
      {
        label: "Download to this computer…",
        disabled: !writable || picking,
        run: () => void transfer("download"),
      },
      { label: "Copy", disabled: !writable, run: () => void queueCopy("copy") },
      {
        label: "Cut",
        disabled: !writable,
        run: () => void queueCopy("cut"),
      },
    );
    const source = selectedRow && copySource(selectedRow);
    if (source && relay)
      menuActions.push({
        label: "Copy to another server",
        run: () => relay.copy(source),
      });
    if (selectedRow)
      menuActions.push({
        label: "Rename",
        disabled: !writable,
        run: rename,
      });
    menuActions.push(
      {
        label: "Properties",
        run: () =>
          selected
            ? setProperties(selected)
            : setBatch({ kind: "properties", rows: selectedRows, path }),
      },
      { label: "Delete", disabled: !writable, run: remove },
    );
  }
  return (
    <section
      ref={container}
      className={`file-explorer office-explorer ${desktop ? "home-desktop" : ""}`}
      aria-label={desktop ? "Desktop files" : "File explorer"}
      onClick={(e) => {
        if (
          container.current?.contains(e.target as Node) &&
          !(e.target as Element).closest(
            "button,input,nav,form,.file-rows,.office-crumbs",
          )
        ) {
          setSelection([]);
          anchor.current = null;
        }
      }}
      onKeyDown={(e) => {
        if (
          e.defaultPrevented ||
          (e.target as HTMLElement).closest('dialog[open],[role="menu"]') ||
          !container.current?.contains(e.target as Node) ||
          e.nativeEvent.isComposing ||
          context
        )
          return;
        const key = e.key.toLowerCase(),
          mod = e.ctrlKey || e.metaKey;
        if (mod && !e.shiftKey && key === "n") {
          e.preventDefault();
          newWindow();
          return;
        }
        if (locked) return;
        if ((mod && key === "l") || (e.altKey && key === "d")) {
          e.preventDefault();
          if (addressRef.current) {
            addressRef.current.focus();
            addressRef.current.select();
            return;
          }
          container.current
            ?.querySelector<HTMLButtonElement>("[data-edit-address]")
            ?.click();
        } else if (mod && key === "f") {
          e.preventDefault();
          searchRef.current?.focus();
          searchRef.current?.select();
        } else if (e.target instanceof HTMLInputElement) {
          return;
        } else if (e.altKey && key === "arrowleft") {
          e.preventDefault();
          travel(-1);
        } else if (e.altKey && key === "arrowright") {
          e.preventDefault();
          travel(1);
        } else if (e.altKey && key === "arrowup") {
          e.preventDefault();
          if (page?.parentToken)
            void load(() => window.sshOS.file.list(page.parentToken!));
        } else if (key === "f5") {
          e.preventDefault();
          refresh();
        } else if (mod && e.shiftKey && key === "n") {
          e.preventDefault();
          makeFolder();
        } else if (mod && key === "a") {
          e.preventDefault();
          setSelection(
            filtered
              .flatMap((r) => (r.entryToken ? [r.entryToken] : []))
              .slice(0, 100),
          );
          if (filtered.length > 100)
            setNotice("Select up to 100 items at a time.");
        } else if (mod && (key === "c" || key === "x")) {
          e.preventDefault();
          void queueCopy(key === "c" ? "copy" : "cut");
        } else if (mod && key === "v") {
          e.preventDefault();
          void paste();
        } else if (key === "delete") {
          e.preventDefault();
          remove();
        } else if (key === "f2") {
          e.preventDefault();
          rename();
        } else if (e.altKey && key === "enter" && selectedRows.length) {
          e.preventDefault();
          if (selected) setProperties(selected);
          else setBatch({ kind: "properties", rows: selectedRows, path });
        } else if (key === "escape" && (treeOpen || selection.length)) {
          e.preventDefault();
          if (treeOpen) {
            if ((e.target as Element).closest(".office-tree"))
              container.current?.querySelector<HTMLButtonElement>(".office-tree-toggle")?.focus();
            setTreeOpen(false);
            return;
          }
          setSelection([]);
          anchor.current = null;
        }
      }}
    >
      <ExplorerAddress
        path={path}
        home={home}
        busy={locked}
        addressRef={addressRef}
        treeOpen={treeOpen}
        tree={() => setTreeOpen((v) => !v)}
        back={history.index > 0 ? () => travel(-1) : undefined}
        forward={
          history.index + 1 < history.paths.length ? () => travel(1) : undefined
        }
        up={
          page?.parentToken
            ? () => void load(() => window.sshOS.file.list(page.parentToken!))
            : undefined
        }
        go={navigate}
        refresh={refresh}
      />
      {startFallback && <small>SSH start directory</small>}
      {!connected && (
        <p className="file-warning" role="status">
          Disconnected · Last read {page?.listedAt ? new Date(page.listedAt).toLocaleString("en-US") : "Unknown"} · Reconnect and reopen the file window.
        </p>
      )}
      {desktop && error && !page && (
        <p>
          Could not locate the home directory.{" "}
          <button
            onClick={() => {
              setStartFallback(true);
              void load(() => window.sshOS.file.openStart(windowId));
            }}
          >
            Open SSH start directory
          </button>
        </p>
      )}
      {!busy && page && filtered.length === 0 && (
        <p className="directory-empty">
          {filter
            ? "No matching items."
            : rows.length
              ? "This folder contains only hidden items. Enable Show hidden files in Settings."
              : "This folder is empty."}
        </p>
      )}
      {error && (
        <ErrorPanel error={error} phase={null} target={page?.path ?? null} />
      )}
      <div className="file-panels">
        <ExplorerTree
          page={page}
          rows={rows}
          home={home}
          sessionToken={identity}
          showHidden={showHidden}
          disabled={locked}
          open={treeOpen}
          choose={navigate}
          report={setError}
        />
        <div className="office-content">
          <header className="office-title">
            <h2 title={path}>
              {path === home
                ? "My home"
                : (path.split("/").filter(Boolean).at(-1) ?? "/")}
            </h2>
            <label>
              <span className="office-search-mark" aria-hidden="true">
                ⌕
              </span>
              <input
                aria-label="Filter current list by name"
                ref={searchRef}
                type="search"
                value={filter}
                placeholder="Filter by name"
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setFilter("");
                    container.current?.querySelector<HTMLElement>(".office-viewport")?.focus();
                  } else if ((e.key === "Enter" || e.key === "ArrowDown") && !locked) {
                    e.preventDefault();
                    // Move to the first match. Only a second Enter should open it.
                    const first = container.current?.querySelector<HTMLButtonElement>("[data-file-index]");
                    if (first) {
                      first.focus();
                      const row = filtered[Number(first.dataset.fileIndex)];
                      if (row) select(row.entryToken, e);
                    }
                  }
                }}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setSelection([]);
                  anchor.current = null;
                }}
              />
            </label>
            <div role="group" aria-label="View mode">
              <button
                type="button"
                aria-pressed={icons}
                onClick={() => setIcons(true)}
              >
                ▦ Icons
              </button>
              <button
                type="button"
                aria-pressed={!icons}
                onClick={() => setIcons(false)}
              >
                ☷ List
              </button>
            </div>
          </header>
          <div className="office-tools">
            <button
              disabled={!writable || locked || !page}
              onClick={makeFolder}
            >
              New folder
            </button>
            <button
              aria-label="Upload"
              disabled={!writable || locked || picking || !page}
              onClick={() => void transfer("upload")}
            >
              Upload files
            </button>
            {hasClipboard && (
              <button
                disabled={!writable || locked}
                onClick={() => void paste()}
              >
                Paste
              </button>
            )}
            {opening && <button onClick={cancelOpen}>Cancel open</button>}
            <button
              className="office-more"
              disabled={locked || !selectedRows.length}
              aria-haspopup="menu"
              aria-expanded={!!context}
              onClick={(e) => {
                const b = e.currentTarget.getBoundingClientRect();
                showMenu(selectedRows[0]!, b.left, b.bottom);
              }}
            >
              ⋯ More
            </button>
          </div>
          <ExplorerEntries
            entries={filtered}
            icons={icons}
            selection={selection}
            sort={sort}
            directory={path + "\0" + filter}
            sortBy={(column) =>
              setSort((prev) => ({
                column,
                ascending: prev.column === column ? !prev.ascending : true,
              }))
            }
            pick={(row, e) => select(row.entryToken, e)}
            replace={(ids) => {
              setSelection(ids);
              anchor.current = ids[0] ?? null;
            }}
            open={(row) => void open(row)}
            menu={showMenu}
            draggable={(row) => !!relay && !!copySource(row)}
            dragStart={(event, row) => {
              const source = copySource(row);
              if (!relay || !source) {
                event.preventDefault();
                return;
              }
              setSelection([source.entryToken]);
              relay.begin(event, source);
            }}
            dragEnd={() => relay?.end()}
          />
        </div>
      </div>
      {context &&
        createPortal(
          <FileContextMenu
            x={context.x}
            y={context.y}
            actions={menuActions}
            close={() => setContext(null)}
          />,
          document.getElementById("root") ?? document.body,
        )}
      {batch &&
        createPortal(
          <ExplorerBatchDialog
            action={batch}
            server={server}
            close={() => setBatch(null)}
            refresh={(message) => {
              void load(() =>
                window.sshOS.file.list(page!.directoryToken),
              ).then(() => setNotice(message));
              if (batch.kind === "paste" && batch.preview.mode === "cut") {
                clipboardSession = null;
                window.dispatchEvent(new Event("sshos-file-clipboard"));
              }
            }}
          />,
          document.getElementById("root") ?? document.body,
        )}
      {properties &&
        createPortal(
          <FilePropertiesDialog
            token={properties}
            close={() => setProperties(null)}
          />,
          document.getElementById("root") ?? document.body,
        )}
      {executionEntry &&
        createPortal(
          <ExecutionDialog
            entryToken={executionEntry}
            directories={tree.map((row) => ({
              token: row.token,
              path: row.path,
            }))}
            close={() => setExecutionEntry(null)}
            started={openExecution}
          />,
          document.getElementById("root") ?? document.body,
        )}
      {transferId &&
        createPortal(
          <TransferDialog
            id={transferId}
            close={() => setTransferId(null)}
            started={(ids) => {
              void observeTransfers(ids);
            }}
          />,
          document.getElementById("root") ?? document.body,
        )}
      {mutation &&
        createPortal(
          <MutationDialog
            operation={mutation.operation}
            targetToken={mutation.token}
            initialName={mutation.name}
            close={() => setMutation(null)}
            started={(id) => {
              void observeMutation(id);
            }}
          />,
          document.getElementById("root") ?? document.body,
        )}
      {choice &&
        createPortal(
          <FileOpenChoice
            name={choice.name}
            path={choice.path}
            server={choice.server}
            downloadEnabled={Boolean(writable && !picking)}
            download={() => {
              const token = choice.entryToken;
              setChoice(null);
              void transfer("download", [token]);
            }}
            close={() => setChoice(null)}
            openText={() => {
              const token = choice.entryToken;
              setChoice(null);
              void openViewer(
                token,
                choice.size > LOG_PAGE_BYTES ? "log" : "text",
              ).catch((failure) => {
                if (alive.current) setError(explain(failure));
              });
            }}
          />,
          document.getElementById("root") ?? document.body,
        )}
      <output className="file-status" aria-live="polite">
        {opening
          ? "Checking file type"
          : busy
            ? `Reading · ${rows.length} items`
            : `Showing ${filtered.length} of ${rows.length} items · ${selection.length} selected`}
        {page?.partial ? " · Partial list: item or size limit reached" : ""} · Last read{" "}
        {page?.listedAt ? new Date(page.listedAt).toLocaleTimeString("en-US") : "None"}
        {notice ? ` · ${notice}` : ""}
      </output>
    </section>
  );
}
