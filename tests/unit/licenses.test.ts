import { afterEach, describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { LicensesController } from "../../src/main/settings/licenses";
const owned: string[] = [];
afterEach(async () => {
  for (const root of owned.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  await mkdir(resolve(".local/tmp"), { recursive: true });
  const root = await mkdtemp(resolve(".local/tmp/licenses-"));
  owned.push(root);
  const text =
      "가".repeat(24000) + "<script>untrusted upstream markup</script>",
    bytes = Buffer.from(text),
    entry = {
      id: "project",
      title: "Project license",
      license: "AGPL-3.0-only",
      file: "project.txt",
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
    entries = [entry, { ...entry, id: "other", file: "other.txt" }];
  for (const row of entries) await writeFile(join(root, row.file), bytes);
  await writeFile(
    join(root, "index.json"),
    JSON.stringify({ schemaVersion: 1, entries }),
  );
  return {
    root,
    text,
    entry,
    entries,
    controller: new LicensesController(root),
  };
}
describe("fixed local plain-text license documents", () => {
  it("pages exact UTF8 without splitting scalars and exposes no local file path", async () => {
    const f = await fixture();
    const list = await f.controller.list();
    expect(list).toHaveLength(2);
    expect(list[0]).not.toHaveProperty("file");
    let offset: number | null = 0,
      text = "";
    while (offset !== null) {
      const page = await f.controller.page({ id: "project", offset });
      expect(Buffer.byteLength(page.text)).toBeLessThanOrEqual(32768);
      text += page.text;
      offset = page.nextOffset;
    }
    expect(text).toBe(f.text);
  });
  it("rejects arbitrary names, unknown fields, out-of-range and mid-scalar cursors", async () => {
    const f = await fixture();
    for (const raw of [
      { id: "../project", offset: 0 },
      { id: "unknown", offset: 0 },
      { id: "project", offset: -1 },
      { id: "project", offset: f.entry.bytes },
      { id: "project", offset: 1 },
      { id: "project", offset: 0, path: "escape" },
    ])
      await expect(f.controller.page(raw)).rejects.toThrow();
  });
  it("refuses changed bytes, malformed manifest, duplicate IDs and symlinked documents", async () => {
    const f = await fixture();
    await writeFile(
      join(f.root, "project.txt"),
      Buffer.alloc(f.entry.bytes, 65),
    );
    await expect(
      f.controller.page({ id: "project", offset: 0 }),
    ).rejects.toThrow("INTERNAL_ERROR");
    const g = await fixture();
    await rm(join(g.root, "project.txt"));
    await symlink(join(g.root, "other.txt"), join(g.root, "project.txt"));
    await expect(
      g.controller.page({ id: "project", offset: 0 }),
    ).rejects.toThrow("INTERNAL_ERROR");
    const h = await fixture();
    await writeFile(
      join(h.root, "index.json"),
      JSON.stringify({ schemaVersion: 1, entries: [h.entry, h.entry] }),
    );
    await expect(h.controller.list()).rejects.toThrow("INTERNAL_ERROR");
    await writeFile(join(h.root, "index.json"), "{}");
    await expect(h.controller.list()).rejects.toThrow("INTERNAL_ERROR");
    await writeFile(
      join(h.root, "index.json"),
      JSON.stringify({ schemaVersion: 1, entries: h.entries }),
    );
    expect(await h.controller.list()).toHaveLength(2);
  });
  it("rejects size mismatches, invalid UTF8 and missing fixed documents", async () => {
    const f = await fixture();
    await writeFile(join(f.root, "project.txt"), "short");
    await expect(
      f.controller.page({ id: "project", offset: 0 }),
    ).rejects.toThrow("INTERNAL_ERROR");
    const g = await fixture();
    const bytes = Buffer.from([0xff]);
    await writeFile(join(g.root, "project.txt"), bytes);
    await writeFile(
      join(g.root, "index.json"),
      JSON.stringify({
        schemaVersion: 1,
        entries: [
          {
            ...g.entry,
            bytes: 1,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          },
          g.entries[1],
        ],
      }),
    );
    await expect(
      g.controller.page({ id: "project", offset: 0 }),
    ).rejects.toThrow();
    const h = await fixture();
    await rm(join(h.root, "other.txt"));
    await expect(
      h.controller.page({ id: "other", offset: 0 }),
    ).rejects.toThrow();
  });
});

it("rejects an oversized or linked manifest before parsing and retries after installing a valid one", async () => {
  const f = await fixture();
  const manifest = join(f.root, "index.json");
  const original = JSON.stringify({ schemaVersion: 1, entries: f.entries });
  await writeFile(manifest, " ".repeat(1024 * 1024) + original);
  await expect(f.controller.list()).rejects.toThrow("INTERNAL_ERROR");
  await rm(manifest);
  await writeFile(join(f.root, "other-index"), original);
  await symlink(join(f.root, "other-index"), manifest);
  await expect(f.controller.list()).rejects.toThrow("INTERNAL_ERROR");
  await rm(manifest);
  await writeFile(manifest, original);
  expect(await f.controller.list()).toHaveLength(2);
});
