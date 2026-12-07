import { validName } from "../files";
import {
  ARCHIVE_ENTRIES,
  ARCHIVE_SCAN_BYTES,
  ARCHIVE_INPUT_BYTES,
  viewerByteLimit,
} from "./preview-policy";

export type ArchiveEntry = {
  path: string;
  kind: "file" | "folder";
  size: number;
};
export type ArchivePreview = {
  entries: ArchiveEntry[];
  partial: boolean;
  member?: Uint8Array<ArrayBuffer>;
};
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function invalid(): never {
  throw new Error("ARCHIVE_INVALID");
}
function numeric(data: Uint8Array): number {
  if (data[0] === 0x80) {
    let value = 0;
    for (const digit of data.subarray(1)) {
      value = value * 256 + digit;
      if (!Number.isSafeInteger(value)) invalid();
    }
    return value;
  }
  const raw = new TextDecoder().decode(data).replace(/^[\0 ]+|[\0 ]+$/gu, "");
  if (!/^[0-7]+$/u.test(raw)) invalid();
  const val = parseInt(raw, 8);
  return Number.isSafeInteger(val) ? val : invalid();
}
function field(data: Uint8Array): string {
  const last = data.indexOf(0);
  return utf8.decode(last < 0 ? data : data.subarray(0, last));
}
function cleanPath(name: string): string {
  if (
    name.length > 4095 ||
    new TextEncoder().encode(name).length > 4095 ||
    name.startsWith("/") ||
    name.includes("\\")
  ) invalid();
  let end = name.length;
  while (end > 0 && name[end - 1] === "/") end--;
  const path = name.slice(0, end).replace(/^(?:\.\/)+/u, "");
  if (path === "." || !path) return "";
  const parts = path.split("/");
  if (parts.length > 64 || !parts.every(validName)) invalid();
  return path;
}
function paxFields(bytes: Uint8Array): { path?: string; size?: number } {
  const result: { path?: string; size?: number } = {};
  for (let at = 0; at < bytes.length; ) {
    const space = bytes.indexOf(32, at);
    if (space <= at || space - at > 9) invalid();
    const count = utf8.decode(bytes.subarray(at, space));
    if (!/^[1-9]\d*$/u.test(count)) invalid();
    const end = at + Number(count);
    if (end > bytes.length || end <= space + 2 || bytes[end - 1] !== 10)
      invalid();
    const line = utf8.decode(bytes.subarray(space + 1, end - 1)),
      eq = line.indexOf("=");
    if (eq <= 0) invalid();
    if (line.startsWith("GNU.sparse.") || line.startsWith("SCHILY.realsize="))
      invalid();
    if (line.startsWith("path=")) result.path = line.slice(eq + 1);
    if (line.startsWith("size=")) {
      const value = line.slice(eq + 1);
      if (!/^\d+$/u.test(value) || !Number.isSafeInteger(Number(value)))
        invalid();
      result.size = Number(value);
    }
    at = end;
  }
  return result;
}
export function archiveMemberLimit(path: string): number {
  return /\.(?:png|jpe?g|webp|bmp|gif|ico|avif|svg)$/iu.test(path)
    ? viewerByteLimit("image")
    : viewerByteLimit("text");
}
class TarScanner {
  readonly members = new Map<string, ArchiveEntry>();
  private readonly header = new Uint8Array(512);
  private head = 0;
  private left = 0;
  private padding = 0;
  private zeros = 0;
  private rawEntries = 0;
  private payload: Uint8Array<ArrayBuffer> | undefined;
  private mark = "";
  private local: { path?: string; size?: number } = {};
  private scanBytes = 0;
  partial = false;
  selected: Uint8Array<ArrayBuffer> | undefined;
  constructor(private readonly wanted: string | undefined) {}
  private add(path: string, kind: ArchiveEntry["kind"], size: number) {
    const parts = path.split("/");
    let current = "";
    for (let i = 0; i < parts.length; i++) {
      current += (i ? "/" : "") + parts[i];
      const memberKind = i === parts.length - 1 ? kind : "folder";
      const previous = this.members.get(current);
      if (previous) {
        if (previous.kind !== memberKind || memberKind === "file") invalid();
        continue;
      }
      if (this.members.size === ARCHIVE_ENTRIES) {
        this.partial = true;
        break;
      }
      this.members.set(current, {
        path: current,
        kind: memberKind,
        size: memberKind === "file" ? size : 0,
      });
    }
  }
  private begin() {
    const h = this.header;
    if (h.every((b) => b === 0)) {
      this.zeros++;
      return;
    }
    if (this.zeros) invalid();
    const check = numeric(h.subarray(148, 156));
    let actual = 0;
    for (let i = 0; i < h.length; i++)
      actual += i >= 148 && i < 156 ? 32 : h[i]!;
    if (check !== actual) invalid();
    const type = String.fromCharCode(h[156]!),
      extensions = ["x", "g", "L", "K"];
    const extended = extensions.includes(type);
    let size = numeric(h.subarray(124, 136));
    if (!extended) size = this.local.size ?? size;
    this.left = size;
    this.padding = (512 - (size % 512)) % 512;
    if (extended) {
      if (size > 65536) invalid();
      this.mark = type;
      this.payload = new Uint8Array(size);
    } else {
      let memberName = this.local.path;
      if (memberName === undefined) {
        // GNU uses the prefix region for timestamps; only POSIX ustar stores a path there.
        const prefix = field(h.subarray(257, 263)) === "ustar" ? field(h.subarray(345, 500)) : "";
        const base = field(h.subarray(0, 100));
        memberName = prefix ? prefix + "/" + base : base;
      }
      const path = cleanPath(memberName);
      this.local = {};
      if (++this.rawEntries > ARCHIVE_ENTRIES) {
        this.partial = true;
        return;
      }
      if (type === "S") invalid();
      if (path && (type === "0" || type === "\0" || type === "5")) {
        if (type === "5" && size) invalid();
        const kind = type === "5" ? "folder" : "file";
        this.add(path, kind, size);
        if (!this.partial && path === this.wanted && kind === "file") {
          if (size > archiveMemberLimit(path)) throw new Error("VIEW_LIMIT");
          this.mark = "member";
          this.payload = new Uint8Array(size);
        }
      }
    }
    if (!this.left) this.endPayload();
  }
  private endPayload() {
    if (this.payload) {
      if (this.mark === "L") this.local.path = field(this.payload);
      if (this.mark === "x") Object.assign(this.local, paxFields(this.payload));
      if (this.mark === "g" && Object.keys(paxFields(this.payload)).length)
        invalid();
      if (this.mark === "member") this.selected = this.payload;
    }
    this.payload = undefined;
    this.mark = "";
  }
  consume(chunk: Uint8Array) {
    const permitted = Math.min(
      chunk.length,
      ARCHIVE_SCAN_BYTES - this.scanBytes,
    );
    this.scanBytes += permitted;
    let at = 0;
    while (at < permitted && !this.partial && !this.selected) {
      if (this.left) {
        const n = Math.min(this.left, permitted - at);
        this.payload?.set(
          chunk.subarray(at, at + n),
          this.payload.length - this.left,
        );
        this.left -= n;
        at += n;
        if (!this.left) this.endPayload();
      } else if (this.padding) {
        const n = Math.min(this.padding, permitted - at);
        this.padding -= n;
        at += n;
      } else {
        const n = Math.min(512 - this.head, permitted - at);
        this.header.set(chunk.subarray(at, at + n), this.head);
        this.head += n;
        at += n;
        if (this.head === 512) {
          this.head = 0;
          this.begin();
        }
      }
    }
    if (permitted < chunk.length && !this.selected) this.partial = true;
  }
  finish(truncated: boolean): ArchivePreview {
    const partial = this.partial || truncated;
    if (
      !partial &&
      !this.selected &&
      (this.head || this.left || this.padding || this.zeros < 2)
    )
      invalid();
    if (this.wanted && !this.selected)
      throw new Error(partial ? "ARCHIVE_LIMIT" : "ARCHIVE_INVALID");
    return {
      entries: [...this.members.values()],
      partial,
      ...(this.selected ? { member: this.selected } : {}),
    };
  }
}
/** Consume SFTP chunks incrementally. Returning false allows the caller to retire the SSH read. */
export class ArchivePreviewStream {
  private readonly scanner: TarScanner;
  private readonly writer: WritableStreamDefaultWriter<BufferSource>;
  private readonly reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>;
  private readonly pump: Promise<void>;
  private stopped = false;
  private error: unknown;
  private bytes = 0;
  constructor(memberPath?: string) {
    if (
      memberPath !== undefined &&
      (!memberPath || cleanPath(memberPath) !== memberPath)
    )
      invalid();
    this.scanner = new TarScanner(memberPath);
    const gzip = new DecompressionStream("gzip");
    this.writer = gzip.writable.getWriter();
    this.reader = gzip.readable.getReader();
    this.pump = this.read().catch((e) => {
      this.error = e;
      this.stop();
    });
  }
  private async read() {
    for (;;) {
      const chunk = await this.reader.read();
      if (chunk.done) return;
      this.scanner.consume(chunk.value);
      if (this.scanner.partial || this.scanner.selected) {
        this.stop();
        return;
      }
    }
  }
  private stop() {
    if (this.stopped) return;
    this.stopped = true;
    void this.reader.cancel().catch(() => {});
    void this.writer.abort().catch(() => {});
  }
  cancel() {
    this.stop();
  }
  async push(bytes: Uint8Array): Promise<boolean> {
    this.bytes += bytes.length;
    if (this.bytes > ARCHIVE_INPUT_BYTES) {
      this.scanner.partial = true;
      this.stop();
      return false;
    }
    try {
      for (let i = 0; i < bytes.length && !this.stopped; i += 8192) {
        await this.writer.write(bytes.slice(i, i + 8192));
      }
    } catch (e) {
      if (!this.stopped) this.error = e;
    }
    if (this.error)
      throw this.error instanceof Error && this.error.message === "VIEW_LIMIT"
        ? this.error
        : new Error("ARCHIVE_INVALID");
    return !this.stopped;
  }
  async finish(sourceTruncated = false): Promise<ArchivePreview> {
    if (sourceTruncated) this.stop();
    if (!this.stopped)
      try {
        await this.writer.close();
      } catch (e) {
        if (!this.stopped) this.error = e;
      }
    await this.pump;
    if (this.error)
      throw this.error instanceof Error && this.error.message === "VIEW_LIMIT"
        ? this.error
        : new Error("ARCHIVE_INVALID");
    return this.scanner.finish(sourceTruncated);
  }
}
export async function scanArchivePreview(
  bytes: Uint8Array,
  memberPath?: string,
): Promise<ArchivePreview> {
  const stream = new ArchivePreviewStream(memberPath);
  try {
    for (let i = 0; i < bytes.length; i += 65536)
      if (!(await stream.push(bytes.subarray(i, i + 65536)))) break;
    return await stream.finish();
  } finally {
    stream.cancel();
  }
}
