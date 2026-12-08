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
type FileSymbol = "document" | "pdf" | "web" | "workbook" | "image" | "archive";
type FileAppearance = { label: string; symbol: FileSymbol };
const fileFormats = new Map<string, FileAppearance>([
  ["txt", { label: "Text document", symbol: "document" }],
  ["md", { label: "Markdown document", symbol: "document" }],
  ["csv", { label: "CSV document", symbol: "document" }],
  ["pdf", { label: "PDF document", symbol: "pdf" }],
  ["html", { label: "Web page", symbol: "web" }],
  ["htm", { label: "Web page", symbol: "web" }],
  ["xlsx", { label: "Excel workbook", symbol: "workbook" }],
  ["xls", { label: "Excel workbook", symbol: "workbook" }],
  ["png", { label: "PNG image", symbol: "image" }],
  ["jpg", { label: "JPEG image", symbol: "image" }],
  ["jpeg", { label: "JPEG image", symbol: "image" }],
  ["webp", { label: "WebP image", symbol: "image" }],
  ["svg", { label: "SVG image", symbol: "image" }],
  ["gif", { label: "GIF image", symbol: "image" }],
  ["avif", { label: "AVIF image", symbol: "image" }],
  ["ico", { label: "Icon image", symbol: "image" }],
  ["bmp", { label: "BMP image", symbol: "image" }],
  ["tgz", { label: "Archive", symbol: "archive" }],
  ["sh", { label: "Shell script", symbol: "document" }],
  ["json", { label: "JSON document", symbol: "document" }],
]);
export function fileAppearance(row: EntryView): FileAppearance {
  if (row.type === "directory") return { label: "Folder", symbol: "document" };
  if (row.type === "symlink") return { label: "Symbolic link", symbol: "document" };
  if (row.type !== "file") return { label: "Special file", symbol: "document" };
  if (/\.tar\.gz$/iu.test(row.name)) return fileFormats.get("tgz")!;
  const ext = /\.([\p{L}\p{N}]{1,12})$/u.exec(row.name)?.[1]?.toLowerCase();
  return fileFormats.get(ext ?? "") ?? { label: ext ? `${ext.toUpperCase()} file` : "File", symbol: "document" };
}
export function fileKind(row: EntryView) {
  return fileAppearance(row).label;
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
