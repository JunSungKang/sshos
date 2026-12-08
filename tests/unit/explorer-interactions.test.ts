import { describe, expect, it } from "vitest";
import type { EntryView } from "../../src/shared/files";
import {
  addressPath,
  breadcrumbs,
  previewKind,
  fileAppearance,
  fileKind,
  fileSize,
  initialSort,
  modifiedDate,
  sortEntries,
  visit,
  type SortColumn,
} from "../../src/renderer/features/file-explorer/explorer-model";

const entry = (
  name: string,
  type: EntryView["type"],
  size: number | null,
  mtime: number | null,
): EntryView => ({
  name,
  type,
  size,
  mtime,
  entryToken: name,
  directoryToken: type === "directory" ? name : null,
  operable: true,
  mode: 0o600,
  uid: 1,
  gid: 1,
});
const entries = [
  entry("f10.txt", "file", 40, 10),
  entry("b", "directory", 4096, 3),
  entry("f2.txt", "file", 32, 22),
  entry("a", "directory", 12, 2),
  entry("unknown", "special", null, null),
  entry("image.png", "file", 40, 5),
];
describe("Explorer ordering and metadata", () => {
  it("sorts names numerically by default and never reorders the input snapshot", () => {
    expect(sortEntries(entries, initialSort).map((row) => row.name)).toEqual([
      "a",
      "b",
      "f2.txt",
      "f10.txt",
      "image.png",
      "unknown",
    ]);
    expect(entries[0]?.name).toBe("f10.txt");
  });
  it.each(["name", "kind", "size", "modified"] as SortColumn[])(
    "keeps folders above files in both directions for %s",
    (column) => {
      for (const ascending of [true, false]) {
        const rows = sortEntries(entries, { column, ascending });
        expect(rows.slice(0, 2).every((row) => row.type === "directory")).toBe(
          true,
        );
        expect(rows.slice(2).every((row) => row.type !== "directory")).toBe(
          true,
        );
      }
    },
  );
  it("orders bytes and timestamps numerically with missing values last", () => {
    const names = (column: SortColumn, ascending: boolean) =>
      sortEntries(entries, { column, ascending }).map((r) => r.name);
    expect(names("size", false)).toEqual([
      "a",
      "b",
      "f10.txt",
      "image.png",
      "f2.txt",
      "unknown",
    ]);
    expect(names("modified", true)).toEqual([
      "a",
      "b",
      "image.png",
      "f10.txt",
      "f2.txt",
      "unknown",
    ]);
    expect(names("modified", false)).toEqual([
      "b",
      "a",
      "f2.txt",
      "f10.txt",
      "image.png",
      "unknown",
    ]);
  });
  it("distinguishes directory blocks, unknown values, and regular-file sizes", () => {
    expect(fileSize(entries[1]!)).toBe("—");
    expect(fileSize(entries[4]!)).toBe("—");
    expect(fileSize(entry("zero", "file", 0, 0))).toBe("0 B");
    expect(fileSize(entry("large", "file", 1500000, 0))).toBe("1.5 MB");
    expect(fileAppearance(entry("note.txt", "file", 1, 0)).symbol).toBe("document");
    for (const ext of ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"]) {
      expect(fileAppearance(entry(`photo.${ext}`, "file", 1, 0)).symbol).toBe("image");
    }
    expect(fileKind(entry("backup.TAR.GZ", "file", 1, 0))).toBe("Archive");
    expect(modifiedDate(entries[4]!)).toBe("—");
  });
});
describe("Explorer preview dispatch", () => {
  const bytes = (v: string) => new TextEncoder().encode(v);
  it("uses supported magic before the suffix and leaves unknown files an explicit choice", () => {
    expect(previewKind("photo.html", bytes("GIF89a"), 6)).toBe("media");
    expect(previewKind("scan.data", bytes("%PDF-fixture"), 12)).toBe("pdf");
    expect(
      previewKind("logo.data", bytes('<?xml version="1.0"?><svg/>'), 34),
    ).toBe("media");
    expect(previewKind("unknown.bin", bytes("hello"), 5)).toBeNull();
    expect(previewKind("notes.md", bytes("hello"), 262144)).toBe("text");
    expect(previewKind("notes.md", bytes("hello"), 262145)).toBe("log");
  });
});
describe("Explorer address and navigation", () => {
  const home = "/home/fixture",
    dir = home + "/docs";
  it("resolves home, parent, relative and absolute addresses while retaining filename characters", () => {
    expect(addressPath("~/projects", dir, home)).toBe(home + "/projects");
    expect(addressPath("~", dir, null)).toBeNull();
    expect(addressPath("../a b/'quoted';*", dir, home)).toBe(
      home + "/a b/'quoted';*",
    );
    expect(addressPath("../../../../etc///", dir, home)).toBe("/etc");
    expect(addressPath("./", dir, home)).toBe(dir);
    expect(addressPath("~someone", dir, home)).toBeNull();
    expect(addressPath("bad\0/../ok", dir, home)).toBeNull();
    expect(addressPath("x".repeat(256) + "/../ok", dir, home)).toBeNull();
  });
  it("matches the home boundary by directory and retains clickable canonical paths", () => {
    expect(breadcrumbs(dir, home)).toEqual([
      { label: "My home", path: home },
      { label: "docs", path: dir },
    ]);
    expect(breadcrumbs(home + "2", home).map((c) => c.path)).toEqual([
      "/",
      "/home",
      home + "2",
    ]);
    expect(breadcrumbs("/etc", "/")).toEqual([
      { label: "My home", path: "/" },
      { label: "etc", path: "/etc" },
    ]);
  });
  it("drops forward history only after a different successful navigation", () => {
    const start = visit({ index: -1, paths: [] }, home),
      second = visit(start, dir),
      back = visit(second, home, 0);
    expect(visit(back, home)).toBe(back);
    expect(visit(back, dir, 1)).toEqual(second);
    expect(visit(back, "/etc")).toEqual({ paths: [home, "/etc"], index: 1 });
    let h = start;
    for (let i = 0; i < 110; i++) h = visit(h, "/" + i);
    expect(h.paths).toHaveLength(100);
    expect(h.paths[h.index]).toBe("/109");
  });
});
