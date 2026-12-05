import { z } from "zod";
import { IMAGE_LIMIT } from "./image-header";
import { TEXT_LIMIT } from "./text";

export const viewerKinds = [
  "text",
  "image",
  "log",
  "workbook",
  "archive",
  "pdf",
  "media",
] as const;
export const viewerKindSchema = z.enum(viewerKinds);
export type ViewerKind = z.infer<typeof viewerKindSchema>;
export function isViewerKind(value: string): value is ViewerKind {
  return (viewerKinds as readonly string[]).includes(value);
}
const MiB = 1024 * 1024;
export const LOG_PAGE_BYTES = 256 * 1024;
export const WORKBOOK_BYTES = 10 * MiB;
export const WORKBOOK_EXPANDED = 64 * MiB;
export const ARCHIVE_SCAN_BYTES = 128 * MiB;
// Gzip can slightly expand incompressible data. Bound input independently of output.
export const ARCHIVE_INPUT_BYTES = 129 * MiB;
export const PDF_BYTES = 20 * MiB;
export const PDF_PAGE_PIXELS = 8_000_000;
export const ARCHIVE_ENTRIES = 1000;
const limits = {
  probe: 4096,
  text: TEXT_LIMIT,
  log: LOG_PAGE_BYTES,
  image: IMAGE_LIMIT,
  media: IMAGE_LIMIT,
  pdf: PDF_BYTES,
  workbook: WORKBOOK_BYTES,
  archive: ARCHIVE_INPUT_BYTES,
  web: IMAGE_LIMIT,
};
export function viewerByteLimit(kind: keyof typeof limits): number {
  return limits[kind];
}
