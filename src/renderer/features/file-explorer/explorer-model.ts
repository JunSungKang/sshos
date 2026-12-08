import {
  archiveFolderName,
  remotePathSchema,
  validName,
  type EntryView,
} from "../../../shared/files";

import { imageSignature } from "../../../shared/viewers/image-header";
import {
  LOG_PAGE_BYTES,
  type ViewerKind,
} from "../../../shared/viewers/preview-policy";

export function previewKind(
  name: string,
  prefix: Uint8Array,
  size: number,
): ViewerKind | "web" | null {
  const text = new TextDecoder().decode(prefix);
  if (imageSignature(prefix)) return "image";
  const ico =
    prefix.length >= 6 &&
    prefix[0] === 0 &&
    prefix[1] === 0 &&
    prefix[2] === 1 &&
    prefix[3] === 0;
  const avif =
    text.slice(4, 8) === "ftyp" && /avif|avis/u.test(text.slice(8, 64));
  const svg = /^(?:\s*<\?xml[^>]*\?>)?\s*<svg[\s/>]/u.test(text);
  if (
    /^GIF8[79]a/u.test(text) ||
    (prefix.length >= 26 &&
      text.startsWith("BM") &&
      prefix[6] === 0 &&
      prefix[7] === 0) ||
    ico ||
    avif ||
    svg
  )
    return "media";
  if (text.startsWith("%PDF-") || /\.pdf$/iu.test(name)) return "pdf";
  if (/\.html?$/iu.test(name)) return "web";
  if (/\.(png|jpeg|jpg|webp)$/iu.test(name)) return "image";
  if (/\.xlsx?$/iu.test(name)) return "workbook";
  if (archiveFolderName(name)) return "archive";
  if (/\.(svg|gif|ico|bmp|avif)$/iu.test(name)) return "media";
  if (
    /\.(txt|md|log|json|jsonl|yaml|yml|ini|conf|cfg|csv|tsv|sh|bash|xml|toml|css|js|ts|py|sql)$/iu.test(
      name,
    ) ||
    /^(README|LICENSE|Makefile|Dockerfile)$/iu.test(name)
  )
    return size > LOG_PAGE_BYTES ? "log" : "text";
  return null;
}

export type SortColumn = "name" | "kind" | "size" | "modified";
export type SortOrder = { column: SortColumn; ascending: boolean };
export const initialSort: SortOrder = { column: "name", ascending: true };
const byName = new Intl.Collator("en-US", {
  numeric: true,
  sensitivity: "base",
});
const kindLabels: Record<string, string> = {
  txt: "Text document",
  md: "Markdown document",
  csv: "CSV document",
  pdf: "PDF document",
  html: "Web page",
  htm: "Web page",
  xlsx: "Excel workbook",
  xls: "Excel workbook",
  png: "PNG image",
  jpg: "JPEG image",
  jpeg: "JPEG image",
  webp: "WebP image",
  svg: "SVG image",
  gif: "GIF image",
  avif: "AVIF image",
  ico: "Icon image",
  bmp: "BMP image",
  tgz: "Archive",
  sh: "Shell script",
  json: "JSON document",
};
export function fileKind(row: EntryView) {
  if (row.type === "directory") return "Folder";
  if (row.type === "symlink") return "Symbolic link";
  if (row.type !== "file") return "Special file";
  if (/\.tar\.gz$/iu.test(row.name)) return "Archive";
  const ext = /\.([\p{L}\p{N}]{1,12})$/u.exec(row.name)?.[1]?.toLowerCase();
  return ext ? (kindLabels[ext] ?? `${ext.toUpperCase()} file`) : "File";
}
export function fileSize(row: EntryView) {
  if (row.type === "directory" || row.size === null) return "—";
  if (row.size < 1000) return `${row.size} B`;
  const units = ["KB", "MB", "GB", "TB", "PB"];
  const unit = Math.min(
    units.length,
    Math.floor(Math.log(row.size) / Math.log(1000)),
  );
  return `${(row.size / 1000 ** unit).toLocaleString("en-US", { maximumFractionDigits: 1 })} ${units[unit - 1]}`;
}
const dates = new Intl.DateTimeFormat("sv-SE", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});
export const modifiedDate = (row: EntryView) => {
  const time = row.mtime === null ? NaN : new Date(row.mtime * 1000).getTime();
  return Number.isFinite(time) ? dates.format(time) : "—";
};
export function sortEntries(entries: EntryView[], order: SortOrder) {
  const sign = order.ascending ? 1 : -1;
  return [...entries].sort((a, b) => {
    const category =
      Number(b.type === "directory") - Number(a.type === "directory");
    if (category) return category;
    const names =
      byName.compare(a.name, b.name) ||
      (a.name < b.name ? -1 : Number(a.name > b.name));
    if (order.column === "name") return names * sign;
    if (order.column === "kind")
      return byName.compare(fileKind(a), fileKind(b)) * sign || names;
    if (order.column === "size" && a.type === "directory") return names;
    const key = order.column === "size" ? "size" : "mtime";
    const left = a[key],
      right = b[key];
    if (left === null || right === null)
      return Number(left === null) - Number(right === null) || names;
    return (left - right) * sign || names;
  });
}
export function addressPath(
  value: string,
  current: string,
  home: string | null | undefined,
) {
  if (
    !value ||
    value.length > 4096 ||
    (value.startsWith("~") && value !== "~" && !value.startsWith("~/"))
  )
    return null;
  if ((value === "~" || value.startsWith("~/")) && !home) return null;
  const absolute =
    value === "~" || value.startsWith("~/")
      ? (home || "/") + value.slice(1)
      : value.startsWith("/")
        ? value
        : current + "/" + value;
  const pieces: string[] = [];
  for (const piece of absolute.split("/")) {
    if (!piece || piece === ".") continue;
    if (piece === "..") pieces.pop();
    else if (validName(piece)) pieces.push(piece);
    else return null;
  }
  const path = "/" + pieces.join("/");
  return remotePathSchema.safeParse(path).success ? path : null;
}
export function pathParent(path: string) {
  return path === "/" ? null : path.slice(0, path.lastIndexOf("/")) || "/";
}
export function breadcrumbs(path: string, home?: string | null) {
  const inHome =
    home && (path === home || path.startsWith(home === "/" ? "/" : home + "/"));
  const base = inHome ? home : "/";
  let current = base;
  return [
    { label: inHome ? "My home" : "/", path: base },
    ...path
      .slice(base.length)
      .split("/")
      .filter(Boolean)
      .map((label) => {
        current = (current === "/" ? "" : current) + "/" + label;
        return { label, path: current };
      }),
  ];
}
export type FolderHistory = { paths: string[]; index: number };
export function visit(
  history: FolderHistory,
  path: string,
  position?: number,
): FolderHistory {
  if (position !== undefined && history.paths[position] === path)
    return { paths: history.paths, index: position };
  if (history.paths[history.index] === path) return history;
  const paths = [...history.paths.slice(0, history.index + 1), path].slice(
    -100,
  );
  return { paths, index: paths.length - 1 };
}
