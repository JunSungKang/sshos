import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { breadcrumbs, pathParent } from "./explorer-model";
import type { DirectoryPage, EntryView } from "../../../shared/files";
import { errorCodeOf } from "../../../shared/errors";
import { scheduleFilePage } from "./file-page-scheduler";

export function ExplorerAddress({
  path,
  home,
  busy,
  back,
  forward,
  up,
  go,
  refresh,
  tree,
  treeOpen,
  addressRef,
}: {
  path: string;
  home: string | null | undefined;
  busy: boolean;
  back: (() => void) | undefined;
  forward: (() => void) | undefined;
  up: (() => void) | undefined;
  go: (address: string) => void;
  refresh: () => void;
  tree: () => void;
  treeOpen: boolean;
  addressRef: React.RefObject<HTMLInputElement | null>;
}) {
  const [editing, setEditing] = useState(false),
    [draft, setDraft] = useState(path);
  const crumbs = breadcrumbs(path, home);
  const trail = useRef<HTMLDivElement>(null);
  const returnToAddress = useRef(false);
  useLayoutEffect(() => {
    if (editing || !trail.current) return;
    trail.current.scrollLeft = trail.current.scrollWidth;
    if (returnToAddress.current) {
      returnToAddress.current = false;
      trail.current.querySelector<HTMLButtonElement>("[data-edit-address]")?.focus();
    }
  }, [path, editing]);
  useEffect(() => {
    setEditing(false);
    setDraft(path);
  }, [path]);
  const edit = () => {
    setDraft(path);
    setEditing(true);
    requestAnimationFrame(() => {
      addressRef.current?.focus();
      addressRef.current?.select();
    });
  };
  return (
    <div className="office-address" aria-label="Address bar">
      <button
        type="button"
        onClick={tree}
        className="office-tree-toggle"
        aria-expanded={treeOpen}
        aria-label={treeOpen ? "Hide folder tree" : "Show folder tree"}
        title="Folder tree"
      >
        ☰
      </button>
      <button
        type="button"
        onClick={back}
        disabled={busy || !back}
        aria-label="Back"
        title="Back (Alt+←)"
      >
        ←
      </button>
      <button
        type="button"
        onClick={forward}
        disabled={busy || !forward}
        aria-label="Forward"
        title="Forward (Alt+→)"
      >
        →
      </button>
      <button
        type="button"
        onClick={up}
        disabled={busy || !up}
        aria-label="Parent folder"
        title="Parent folder (Alt+↑)"
      >
        ↑
      </button>
      <div className="office-crumbs" ref={trail}>
        {editing ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              returnToAddress.current = true;
              setEditing(false);
              go(draft);
            }}
          >
            <input
              aria-label="Folder address"
              ref={addressRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => setEditing(false)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                  returnToAddress.current = true;
                  e.preventDefault();
                  e.stopPropagation();
                  setEditing(false);
                }
              }}
            />
          </form>
        ) : (
          <>
            {crumbs.map(({ label, path: to }, i) => (
              <span key={to}>
                {i > 0 && <i aria-hidden="true">›</i>}
                <button
                  type="button"
                  disabled={busy}
                  title={to}
                  aria-current={to === path ? "location" : undefined}
                  onClick={() => go(to)}
                >
                  {label}
                </button>
              </span>
            ))}
            <button
              data-edit-address
              type="button"
              className="office-edit-address"
              onClick={edit}
              aria-label="Enter address"
              title={path}
            >
              ✎
            </button>
          </>
        )}
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={refresh}
        aria-label="Refresh"
        title="Refresh (F5)"
      >
        ↻
      </button>
    </div>
  );
}
export function ExplorerTree({
  page,
  rows,
  home,
  sessionToken,
  showHidden,
  disabled,
  open,
  choose,
  report,
}: {
  page: DirectoryPage | null;
  rows: EntryView[];
  home: string | null | undefined;
  sessionToken: string | null | undefined;
  showHidden: boolean;
  disabled: boolean;
  open: boolean;
  choose: (path: string) => void;
  report: (error: string) => void;
}) {
  const [known, setKnown] = useState<Map<string, string[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [reading, setReading] = useState<string | null>(null);
  const [scroll, setScroll] = useState(0);
  const active = useRef(0);
  const path = page?.path ?? home ?? "/",
    crumbs = useMemo(() => breadcrumbs(path, home), [path, home]),
    root = crumbs[0]!;
  const directNames = useMemo(
    () =>
      rows
        .filter((r) => r.type === "directory" && r.directoryToken)
        .map((r) => r.name),
    [rows],
  );
  useEffect(() => {
    active.current++;
    setReading(null);
    setKnown(new Map());
    setExpanded(new Set());
    return () => {
      active.current++;
    };
  }, [sessionToken]);
  useEffect(() => {
    setExpanded(
      (previous) => new Set([...previous, ...crumbs.map((c) => c.path)]),
    );
  }, [crumbs]);
  useEffect(() => {
    if (!page) return;
    setKnown((previous) => {
      const next = new Map(previous);
      next.set(page.path, directNames);
      for (const { path: p } of crumbs) {
        const parent = pathParent(p);
        if (parent === null) continue;
        const name = p.slice(p.lastIndexOf("/") + 1);
        const siblings = next.get(parent) ?? [];
        if (!siblings.includes(name)) next.set(parent, [...siblings, name]);
      }
      return next;
    });
  }, [page, directNames, crumbs]);
  const loaded = useRef(new Set<string>());
  useEffect(() => {
    loaded.current.clear();
  }, [sessionToken]);
  useEffect(() => {
    if (page && page.nextOffset === null) loaded.current.add(page.path);
  }, [page]);
  const toggle = async (p: string) => {
    if (expanded.has(p)) {
      setExpanded((previous) => {
        const next = new Set(previous);
        next.delete(p);
        return next;
      });
      return;
    }
    if (!sessionToken || reading) return;
    if (!loaded.current.has(p)) {
      const seq = ++active.current;
      setReading(p);
      try {
        const children: string[] = [];
        let offset: number | null = 0;
        do {
          const start = offset;
          const result: Awaited<ReturnType<typeof window.sshOS.relay.folders>> =
            await scheduleFilePage(() =>
              window.sshOS.relay.folders(sessionToken, p, start),
            );
          if (seq !== active.current) return;
          children.push(...result.directories);
          offset = result.nextOffset;
        } while (offset !== null);
        setKnown((previous) => new Map(previous).set(p, children));
        loaded.current.add(p);
      } catch (e) {
        if (seq === active.current) report(errorCodeOf(e));
        return;
      } finally {
        if (seq === active.current) setReading(null);
      }
    }
    setExpanded((previous) => new Set([...previous, p]));
  };
  const nodes = useMemo(() => {
    const result: { path: string; label: string; depth: number }[] = [];
    const queue = [{ ...root, depth: 0 }];
    while (queue.length) {
      const node = queue.pop()!;
      result.push(node);
      if (!expanded.has(node.path)) continue;
      const names = known.get(node.path) ?? [];
      for (let i = names.length - 1; i >= 0; i--) {
        const name = names[i]!;
        if (!showHidden && name.startsWith(".")) continue;
        queue.push({
          path: (node.path === "/" ? "" : node.path) + "/" + name,
          label: name,
          depth: node.depth + 1,
        });
      }
    }
    return result;
  }, [root.path, root.label, known, expanded, showHidden]);
  const itemHeight = 29,
    start = Math.max(0, Math.floor(scroll / itemHeight) - 4);
  return (
    <nav
      className={"file-tree office-tree" + (open ? " office-tree-open" : "")}
      aria-label="Folder tree"
      onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
    >
      <strong>Folder tree</strong>
      <div style={{ height: nodes.length * itemHeight, position: "relative" }}>
        {nodes.slice(start, start + 90).map((node, i) => (
          <div
            className="office-tree-node"
            key={node.path}
            style={{
              top: (i + start) * itemHeight,
              height: itemHeight,
              paddingInlineStart: Math.min(7, node.depth) * 9,
            }}
          >
            <button
              type="button"
              disabled={disabled || !!reading}
              aria-expanded={expanded.has(node.path)}
              aria-label={
                (expanded.has(node.path) ? "Collapse " : "Expand ") + node.label
              }
              onClick={() => void toggle(node.path)}
            >
              {reading === node.path
                ? "…"
                : expanded.has(node.path)
                  ? "▾"
                  : "▸"}
            </button>
            <button
              type="button"
              disabled={disabled}
              aria-current={node.path === path ? "location" : undefined}
              title={node.path}
              onClick={() => choose(node.path)}
            >
              <i className="office-tree-folder" aria-hidden="true" />
              {node.label}
            </button>
          </div>
        ))}
      </div>
    </nav>
  );
}
