import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DragEvent, PointerEvent, KeyboardEvent } from "react";
import type { EntryView } from "../../../shared/files";
import {
  fileAppearance,
  fileSize,
  modifiedDate,
  type SortColumn,
  type SortOrder,
} from "./explorer-model";

const fileSymbols = { document: "≡", workbook: "▦", web: "‹›", archive: "⁝", pdf: "P", image: "▧" };
const headerNames: [SortColumn, string][] = [
  ["name", "Name"],
  ["kind", "Kind"],
  ["size", "Size"],
  ["modified", "Modified"],
];
type Modifiers = { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };
type Box = { x: number; y: number; width: number; height: number };
type Props = {
  entries: EntryView[];
  icons: boolean;
  selection: string[];
  sort: SortOrder;
  directory: string;
  sortBy(key: SortColumn): void;
  pick(row: EntryView, event: Modifiers): void;
  replace(tokens: string[]): void;
  open(row: EntryView): void;
  menu(row: EntryView, x: number, y: number): void;
  draggable(row: EntryView): boolean;
  dragStart(event: DragEvent<HTMLElement>, row: EntryView): void;
  dragEnd(): void;
};
export function ExplorerEntries(props: Props) {
  const { entries, icons, selection } = props;
  const viewport = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState({ width: 500, height: 300 });
  const [scroll, setScroll] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const gesture = useRef<{
    id: number;
    x: number;
    y: number;
    before: string[];
    add: boolean;
    shift: boolean;
    engaged: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const controlRow = useRef<string | null>(null),
    handledControl = useRef<string | null>(null);
  const replaceSelection = useRef(props.replace);
  replaceSelection.current = props.replace;
  useEffect(() => {
    const cancel = () => {
      const active = gesture.current;
      if (!active) return;
      gesture.current = null;
      replaceSelection.current(active.before);
      setBox(null);
      if (viewport.current?.hasPointerCapture(active.id))
        viewport.current.releasePointerCapture(active.id);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && gesture.current) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape, true);
    };
  }, []);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const update = () =>
      setMetrics({ width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    update();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const el = viewport.current!;
    el.scrollTop = 0;
    setScroll(0);
    gesture.current = null;
    setBox(null);
  }, [props.directory, icons, props.sort]);
  const rowHeight = icons ? 90 : 34;
  const columns = icons
    ? Math.max(1, Math.floor((metrics.width - 10) / 100))
    : 1;
  const colWidth = Math.max(1, (metrics.width - 10) / columns);
  const first = Math.max(0, Math.floor(scroll / rowHeight) - 4) * columns;
  const visible = entries.slice(
    first,
    first + (Math.ceil(metrics.height / rowHeight) + 9) * columns,
  );
  const contentHeight = Math.ceil(entries.length / columns) * rowHeight;
  // Metadata-only entries can take focus but have no operation token.
  const [focused, setFocused] = useState<EntryView | null>(null);
  const tabStop = visible.find((row) => row === focused)
    ?? visible.find((row) => row.entryToken && selection.includes(row.entryToken))
    ?? entries[Math.floor(scroll / rowHeight) * columns]
    ?? visible[0];
  const pendingFocus = useRef<number | null>(null);
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    pendingFocus.current = null;
    const el = viewport.current;
    if (el && (el.contains(document.activeElement) || document.activeElement === document.body))
      el.querySelector<HTMLButtonElement>(`[data-file-index="${target}"]`)?.focus({ preventScroll: true });
  }, [scroll]);
  const pos = (e: PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget,
      bounds = el.getBoundingClientRect();
    const zoom = bounds.width / el.offsetWidth || 1;
    return {
      x: (e.clientX - bounds.left) / zoom + el.scrollLeft,
      y: (e.clientY - bounds.top) / zoom + el.scrollTop,
    };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    const end = pos(e);
    if (!g.engaged && Math.hypot(g.x - end.x, g.y - end.y) < 4) return;
    g.engaged = true;
    const rect = {
      x: Math.min(g.x, end.x),
      y: Math.min(g.y, end.y),
      width: Math.abs(g.x - end.x),
      height: Math.abs(g.y - end.y),
    };
    setBox(rect);
    const next = new Set(g.add || g.shift ? g.before : []);
    const start = Math.max(0, Math.floor(rect.y / rowHeight) * columns);
    const last = Math.min(
      entries.length,
      Math.ceil((rect.y + rect.height) / rowHeight) * columns,
    );
    for (let i = start; i < last; i++) {
      const left = (i % columns) * colWidth + (icons ? 4 : 0),
        right = left + colWidth - (icons ? 8 : 0);
      const token = entries[i]?.entryToken;
      if (token && left < rect.x + rect.width && right > rect.x) {
        if (g.add && !g.shift && g.before.includes(token)) next.delete(token);
        else if (next.size < 100) next.add(token);
      }
    }
    props.replace([...next]);
  };
  const finish = (e: PointerEvent<HTMLDivElement>, cancel: boolean) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    gesture.current = null;
    if (cancel) props.replace(g.before);
    else if (!g.engaged && !g.add && !g.shift) props.replace([]);
    suppressClick.current = g.engaged;
    setBox(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const key = (
    event: KeyboardEvent<HTMLElement>,
    row: EntryView | undefined,
    i: number,
  ) => {
    if (event.nativeEvent.isComposing || event.altKey || !entries.length) return;
    if (
      row && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
    ) {
      event.preventDefault();
      const b = event.currentTarget.getBoundingClientRect();
      props.menu(row, b.left + 12, b.top + 12);
      return;
    }
    if (row && event.key === " ") {
      event.preventDefault();
      props.pick(row, event);
      return;
    }
    if (row && event.key === "Enter") {
      event.preventDefault();
      if (selection.length <= 1) props.open(row);
      return;
    }
    const pageSize = Math.max(1, Math.floor(metrics.height / rowHeight)) * columns;
    const moves: Record<string, number> = {
      ArrowLeft: i - 1,
      ArrowRight: i + 1,
      ArrowUp: i - columns,
      ArrowDown: i + columns,
      PageUp: i - pageSize,
      PageDown: i + pageSize,
      Home: 0,
      End: entries.length - 1,
    };
    const moveTo = moves[event.key];
    if (typeof moveTo !== "number") return;
    event.preventDefault();
    const start = i < 0 && event.key.startsWith("Arrow") ? 0 : moveTo;
    const target = Math.min(entries.length - 1, Math.max(0, start));
    const next = entries[target];
    if (!next) return;
    if (event.shiftKey || !(event.ctrlKey || event.metaKey))
      props.pick(next, event);
    const el = viewport.current!,
      top = Math.floor(target / columns) * rowHeight;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + rowHeight > el.scrollTop + el.clientHeight)
      el.scrollTop = top + rowHeight - el.clientHeight;
    setScroll(el.scrollTop);
    // Focus rendered rows immediately, or wait for the virtual page to commit.
    const node = el.querySelector<HTMLButtonElement>(`[data-file-index="${target}"]`);
    if (node) node.focus({ preventScroll: true });
    else pendingFocus.current = target;
  };
  return (
    <div
      className={
        "file-table office-entries " + (icons ? "office-icons" : "office-list")
      }
    >
      {!icons && (
        <div className="office-columns" role="group" aria-label="Sort list">
          {headerNames.map(([column, label]) => (
            <button
              key={column}
              type="button"
              aria-pressed={props.sort.column === column}
              aria-label={
                label +
                (props.sort.column === column
                  ? props.sort.ascending
                    ? " Ascending"
                    : " Descending"
                  : " Sort")
              }
              onClick={() => props.sortBy(column)}
            >
              {label}
              {props.sort.column === column && (
                <span aria-hidden="true">
                  {props.sort.ascending ? " ↑" : " ↓"}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      <div
        className="file-rows office-viewport"
        role="list"
        tabIndex={tabStop ? -1 : 0}
        aria-label="File list"
        onKeyDown={(event) => {
          if (event.target === event.currentTarget) key(event, undefined, -1);
        }}
        ref={viewport}
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
        onPointerDown={(e) => {
          suppressClick.current = false;
          if (
            e.button !== 0 ||
            e.pointerType === "touch" ||
            (e.target as Element).closest("button")
          )
            return;
          e.preventDefault();
          e.currentTarget.focus({ preventScroll: true });
          const start = pos(e);
          gesture.current = {
            id: e.pointerId,
            ...start,
            before: selection,
            add: e.ctrlKey || e.metaKey,
            shift: e.shiftKey,
            engaged: false,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={move}
        onPointerUp={(e) => finish(e, false)}
        onPointerCancel={(e) => finish(e, true)}
        onLostPointerCapture={(e) => finish(e, true)}
        onClickCapture={(e) => {
          if (suppressClick.current) {
            suppressClick.current = false;
            e.stopPropagation();
          }
        }}
      >
        <div
          className="office-row-plane"
          style={{
            height: contentHeight + 32,
            minHeight: "100%",
            position: "relative",
          }}
        >
          {visible.map((row, j) => {
            const i = first + j,
              chosen = !!row.entryToken && selection.includes(row.entryToken),
              { label: kind, symbol } = fileAppearance(row);
            return (
              <button
                type="button"
                role="listitem"
                aria-posinset={i + 1}
                aria-setsize={entries.length}
                tabIndex={row === tabStop ? 0 : -1}
                onFocus={() => setFocused(row)}
                key={row.entryToken ?? i}
                data-file-index={i}
                className={
                  "file-row office-item" +
                  (icons ? " desktop-entry" : "") +
                  (chosen ? " selected" : "")
                }
                aria-selected={chosen}
                aria-label={row.name + ", " + kind}
                title={row.name}
                style={{
                  position: "absolute",
                  top: Math.floor(i / columns) * rowHeight + (icons ? 3 : 0),
                  left: (i % columns) * colWidth + (icons ? 4 : 0),
                  width: Math.max(1, colWidth - (icons ? 8 : 0)),
                  height: rowHeight - (icons ? 6 : 0),
                }}
                onPointerDown={(e) => {
                  handledControl.current = null;
                  controlRow.current =
                    e.ctrlKey && e.button === 0 ? row.entryToken : null;
                }}
                onClick={(e) => {
                  if (e.ctrlKey && handledControl.current === row.entryToken) {
                    handledControl.current = null;
                    return;
                  }
                  props.pick(row, e);
                }}
                onDoubleClick={(e) => {
                  if (!e.ctrlKey && !e.metaKey && !e.shiftKey) props.open(row);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (
                    e.ctrlKey &&
                    (e.button === 0 || controlRow.current === row.entryToken)
                  ) {
                    props.pick(row, e);
                    handledControl.current = row.entryToken;
                    return;
                  }
                  e.currentTarget.focus({ preventScroll: true });
                  props.menu(row, e.clientX, e.clientY);
                }}
                onKeyDown={(e) => key(e, row, i)}
                draggable={props.draggable(row)}
                onDragStart={(e) => props.dragStart(e, row)}
                onDragEnd={props.dragEnd}
              >
                <span className="office-name">
                  <i
                    aria-hidden="true"
                    data-kind={row.type === "file" ? symbol : undefined}
                    className={
                      row.type === "directory" ? "entry-folder" : "entry-file"
                    }
                  >
                    {row.type === "directory"
                      ? ""
                      : row.type !== "file"
                        ? "↗"
                        : fileSymbols[symbol]}
                  </i>
                  <b>{row.name}</b>
                </span>
                {!icons && (
                  <>
                    <span>
                      {kind}
                      {!row.operable ? " · Read-only" : ""}
                    </span>
                    <span>{fileSize(row)}</span>
                    <span>{modifiedDate(row)}</span>
                  </>
                )}
              </button>
            );
          })}
          {box && (
            <span
              className="office-marquee"
              aria-hidden="true"
              style={{
                left: box.x,
                top: box.y,
                width: box.width,
                height: box.height,
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
