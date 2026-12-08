import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";
import { closeTestApplication, localPath, root, runtimeEnvironment } from "./environment.mjs";
import { startSSHFixture } from "./fixtures/ssh-server.mjs";

const require = createRequire(import.meta.url);
const { ARCHIVE_PROBE_COMMAND, ARCHIVE_SCRIPT, archiveExtractionCommand } =
  require("../dist/worker/remote-files/archive-extraction.js");
const runFile = promisify(execFile);
const id = "archive-gui-" + randomUUID();
const base = localPath("fixtures/" + id);
const home = join(base, "home", "fixture");
const env = runtimeEnvironment(id);
const evidence = localPath("evidence/2026-12-desktop-polish");
Object.assign(process.env, env);
const { default: executablePath } = await import("electron");
// A reproducible ustar archive with one regular member, manual/readme.txt.
const payload = Buffer.from(
  "H4sIAAAAAAAC/+3NOwqAMBCE4a09hSfQRNT7LLidD0gieHyjjWAtgvh/zQzTzKTzqmMdTIfJqrQleZ7L+rY9M7unc76/+rF73/hOSicvWGPSkO/ln4KNptHKeUkWCwEAAAAAAAAAAAAAAAAAfMQOeQcJGgAoAAA=",
  "base64",
);
const name = "release.tar.gz";
const remoteSource = "/home/fixture/" + name;
const remoteTarget = "/home/fixture/release";
const archive = join(home, name);
const target = join(home, "release");
let fixture, app;
try {
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(join(base, "etc"));
  await fs.writeFile(join(base, "etc", "os-release"), "ID=ubuntu\nVERSION_ID=24.04\n");
  await fs.writeFile(archive, payload);
  await fs.writeFile(join(home, "release.txt"), "note");
  const stat = await fs.stat(archive);
  const initial = {
    type: "file", size: stat.size, mode: stat.mode & 0o7777,
    identity: stat.dev + ":" + stat.ino, mtime: Math.floor(stat.mtimeMs / 1000),
  };
  const expected = archiveExtractionCommand(remoteSource, remoteTarget, initial);
  let runs = 0;
  fixture = await startSSHFixture(base, {
    denySftp: true,
    exec: ({ command, accept, reject }) => {
      if (command !== ARCHIVE_PROBE_COMMAND && command !== expected) return reject();
      const stream = accept();
      const perform = async () => {
        if (command === ARCHIVE_PROBE_COMMAND) return "";
        runs++;
        if (process.platform === "win32") {
          // This SSH fixture emulates Ubuntu filesystem syscalls on a Windows test host.
          await fs.mkdir(target);
          await fs.mkdir(join(target, "manual"));
          await fs.writeFile(join(target, "manual", "readme.txt"), "release notes\n");
          const folder = await fs.stat(target);
          return "OK " + folder.dev + ":" + folder.ino + "\n";
        }
        // Run only the local, trusted program with fixture paths. No received shell text is executed.
        const { stdout } = await runFile("/usr/bin/python3", [
          "-I", "-B", "-c", ARCHIVE_SCRIPT, archive, target, initial.identity,
          String(initial.size), String(initial.mtime), String(initial.mode),
        ], { cwd: base, env, timeout: 65000 });
        return stdout;
      };
      void perform().then(bytes => {
        if (bytes) stream.write(bytes);
        stream.exit(0);
      }, () => { stream.exit(1); }).finally(() => stream.end());
    },
  });
  app = await electron.launch({
    executablePath, cwd: root, env,
    args: ["--user-data-dir=" + env.SSHOS_RUNTIME_ROOT, root],
  });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1120, 760));
  page.setDefaultTimeout(18000);
  await page.getByTestId("engine-state").filter({ hasText: "Connection engine ready" }).waitFor();
  await page.evaluate(async port => {
    const profile = await window.sshOS.profile.create({
      name: "Release server", host: "127.0.0.1", port, username: "fixture", authentication: "password",
    });
    await window.sshOS.session.connect(profile.id, { password: "test-only", saveSecret: false });
  }, fixture.port);
  await page.getByRole("button", { name: "Confirm fingerprint and connect" }).click();
  const homeIcons = page.locator(".desktop-home:visible");
  const icon = label => homeIcons.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });
  const menu = page.getByRole("menu", { name: "File operations" });
  await icon("release.txt").click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Extract archive…" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await icon(name).click({ button: "right" });
  const extract = menu.getByRole("menuitem", { name: "Extract archive…" });
  await expect(extract).toBeVisible();
  await page.screenshot({ path: join(evidence, "archive-menu.png") });
  const dialog = page.getByRole("dialog", { name: "Confirm archive extraction" });
  const preview = dialog.getByRole("button", { name: "Preview server and paths" });
  await extract.click();
  await expect(dialog.getByLabel("New extraction folder name")).toHaveValue("release");
  await preview.click();
  await expect(dialog.getByText(remoteTarget, { exact: true })).toBeVisible();
  await page.screenshot({ path: join(evidence, "archive-confirm.png") });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.equal(runs, 0);
  await assert.rejects(fs.stat(target), { code: "ENOENT" });
  await icon(name).click({ button: "right" });
  await extract.click();
  await preview.click();
  await dialog.getByRole("button", { name: "Confirm and start" }).click();
  await expect(icon("release")).toBeVisible();
  assert.equal(runs, 1);
  assert.equal(await fs.readFile(join(target, "manual", "readme.txt"), "utf8"), "release notes\n");
  assert.deepEqual(await fs.readFile(archive), payload);
  await page.screenshot({ path: join(evidence, "archive-result.png") });
  await icon(name).click({ button: "right" });
  await extract.click();
  await preview.click();
  await expect(dialog.getByRole("alert")).toContainText("An item with this name already exists.");
  assert.equal(runs, 1);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const rows = await page.evaluate(() => window.sshOS.task.list(0));
  assert.ok(rows.rows.some(row => row.operation === "extract" && row.phase === "completed" && row.destination === remoteTarget));
  console.log("Archive menu, preview, cancellation, SSH-only extraction, refresh and collision passed. Host: " + process.platform);
} finally {
  if (app) await closeTestApplication(app);
  if (fixture) await fixture.close();
  await fs.rm(base, { recursive: true, force: true });
  await fs.rm(env.SSHOS_RUNTIME_ROOT, { recursive: true, force: true });
}
