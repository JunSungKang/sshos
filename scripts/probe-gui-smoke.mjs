import { _electron as electron, expect } from "@playwright/test";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import {
  root,
  localPath,
  runtimeEnvironment,
  closeTestApplication,
} from "./environment.mjs";
import { startSSHFixture } from "./fixtures/ssh-server.mjs";
const base = localPath(`fixtures/probe-${randomUUID()}`),
  env = runtimeEnvironment(`probe-${randomUUID()}`);
Object.assign(process.env, env);
const { default: executablePath } = await import("electron");
let application, fixture;
const shells = [],
  attempts = [],
  timers = new Set();
let mode = "normal";
try {
  await fs.mkdir(join(base, "etc"), { recursive: true });
  await fs.mkdir(join(base, "home/fixture"), { recursive: true });
  await fs.writeFile(
    join(base, "etc/os-release"),
    "ID=ubuntu\nVERSION_ID=24.04\n",
  );
  fixture = await startSSHFixture(base, {
    exec: ({ command, accept, reject }) => {
      attempts.push({ command, at: performance.now(), mode });
      if (command !== "/bin/true" || mode === "reject") {
        reject();
        return;
      }
      const stream = accept();
      stream.on("error", () => {});
      const timer = setTimeout(
        () => {
          timers.delete(timer);
          try {
            if (!stream.destroyed && !stream.writableEnded) {
              stream.write("discarded");
              stream.exit(0);
              stream.end();
            }
          } catch {}
        },
        mode === "delayed" ? 6000 : 80,
      );
      timers.add(timer);
    },
    shell: ({ accept }) => {
      const stream = accept(),
        state = { stream, input: [] };
      shells.push(state);
      stream.on("data", (bytes) => state.input.push(Buffer.from(bytes)));
      stream.write("lifecycle prompt\r\n");
    },
  });
  application = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${env.SSHOS_RUNTIME_ROOT}`, root],
    cwd: root,
    env,
    timeout: 15000,
  });
  let page = await application.firstWindow();
  page.setDefaultTimeout(20000);
  await page
    .getByTestId("engine-state")
    .filter({ hasText: "Connection engine ready" })
    .waitFor();
  const profileId = await page.evaluate(async (port) => {
    const profile = await window.sshOS.profile.create({
      name: "수명 검사",
      host: "127.0.0.1",
      port,
      username: "fixture",
      authentication: "password",
    });
    await window.sshOS.session.connect(profile.id, {
      password: "test-only",
      saveSecret: false,
    });
    return profile.id;
  }, fixture.port);
  await page.getByRole("button", { name: "Confirm fingerprint and connect" }).click();
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await window.sshOS.session.list()).sessions.some(
          (row) => row.sessionToken !== null,
        ),
      ),
    )
    .toBe(true);
  let launcher = page.getByRole("button", { name: "Console", exact: true });
  await launcher.click();
  let first = page.getByRole("region", {
    name: "Terminal 1 · 수명 검사",
    exact: true,
  });
  await first.getByText("Input enabled", { exact: true }).waitFor();
  const before = await page.evaluate(async () => ({
    runtime: await window.sshOS.lifecycle.getSnapshot(),
    session: (await window.sshOS.session.list()).sessions[0],
    window: (await window.sshOS.desktop.getWindowSnapshot()).find(
      (row) => row.kind === "terminal",
    ),
  }));
  assert.equal(fixture.metrics.shells, 1);

  await application.evaluate(({ app, BrowserWindow }) => {
    app.__probeFocused = true;
    const window = BrowserWindow.getAllWindows()[0];
    window.isFocused = () => app.__probeFocused;
    window.emit("focus");
  });
  const metric = page.getByTestId("ssh-response");
  // A pre-focus sample may have just closed. Allow the full five-second
  // cooldown, scheduling tick and SSH round trip before expecting a new sample.
  await expect(metric).toContainText(/SSH response \d+ ms/u, { timeout: 12000 });
  let snapshot = await page.evaluate(() =>
    window.sshOS.lifecycle.getSnapshot(),
  );
  assert.equal(snapshot.probe.serverId, profileId);
  assert.ok(snapshot.probe.sample.elapsedMs >= 60);
  assert.ok(
    (await metric.getAttribute("title")).includes(
      "network and server processing time",
    ),
  );
  await page.screenshot({
    path: join(localPath("evidence"), "d10-probe-sample.png"),
  });
  const firstCount = attempts.length,
    lastAt = attempts.at(-1).at;
  await application.evaluate(({ app, BrowserWindow }) => {
    app.__probeFocused = false;
    BrowserWindow.getAllWindows()[0].emit("blur");
  });
  await expect(metric).toContainText("Measurement paused");
  assert.equal(
    (await page.evaluate(() => window.sshOS.lifecycle.getSnapshot())).probe
      .sample,
    null,
  );
  await page.waitForTimeout(300);
  assert.equal(attempts.length, firstCount);
  await application.evaluate(({ app, BrowserWindow }) => {
    app.__probeFocused = true;
    BrowserWindow.getAllWindows()[0].emit("focus");
  });
  await expect
    .poll(() => attempts.length, { timeout: 15000 })
    .toBe(firstCount + 1);
  await expect(metric).toContainText(/SSH response \d+ ms/u);
  assert.ok(attempts.at(-1).at - lastAt >= 5000);
  await page
    .getByRole("button", { name: "Deselect server", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await window.sshOS.lifecycle.getSnapshot()).probe.status,
      ),
    )
    .toBe("idle");
  const secondId = await page.evaluate(async (port) => {
    const profile = await window.sshOS.profile.create({
      name: "두 번째 응답 서버",
      host: "127.0.0.1",
      port,
      username: "fixture",
      authentication: "password",
    });
    await window.sshOS.session.connect(profile.id, {
      password: "test-only",
      saveSecret: false,
    });
    return profile.id;
  }, fixture.port);
  await expect.poll(() => page.locator(".server-workspace").count()).toBe(2);
  await page.locator(`.server-workspace[data-server-id="${secondId}"]`).click();
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await window.sshOS.lifecycle.getSnapshot()).probe.serverId,
      ),
    )
    .toBe(secondId);
  await expect(metric).toContainText(/SSH response \d+ ms/u);
  assert.equal(fixture.metrics.shells, 1);
  assert.equal(
    (await page.evaluate(() => window.sshOS.desktop.getWindowSnapshot())).find(
      (row) => row.windowId === before.window.windowId,
    ).serverId,
    profileId,
  );
  mode = "delayed";
  await application.evaluate(({ app, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    app.__probeFocused = false;
    window.emit("blur");
    app.__probeFocused = true;
    window.emit("focus");
  });
  await expect(metric).toContainText("Slow SSH response", { timeout: 18000 });
  assert.equal(
    (await page.evaluate(() => window.sshOS.lifecycle.getSnapshot())).probe
      .sample,
    null,
  );
  await page.screenshot({
    path: join(localPath("evidence"), "d10-probe-delayed.png"),
  });
  mode = "reject";
  await application.evaluate(({ app, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    app.__probeFocused = false;
    window.emit("blur");
    app.__probeFocused = true;
    window.emit("focus");
  });
  await expect(metric).toContainText("Response time unavailable", { timeout: 15000 });
  const rejected = attempts.length;
  await page.waitForTimeout(5500);
  assert.equal(attempts.length, rejected);
  const terminal = await page.evaluate(
    (id) => window.sshOS.terminal.get(id),
    before.window.windowId,
  );
  await page.evaluate(
    (value) =>
      window.sshOS.terminal.input(
        value.terminalToken,
        value.nextInputSequence,
        new TextEncoder().encode("still-active"),
      ),
    terminal,
  );
  await expect
    .poll(() => Buffer.concat(shells[0].input).toString())
    .toBe("still-active");
  assert.equal(
    (await page.evaluate(() => window.sshOS.session.list())).sessions.filter(
      (row) => row.status === "connected",
    ).length,
    2,
  );
  await page.screenshot({
    path: join(localPath("evidence"), "d10-probe-unavailable.png"),
  });
  await application.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  });
  await page.evaluate((id) => window.sshOS.session.disconnect(id), secondId);
  await expect(metric).toHaveCount(0);
  assert.equal(
    (await page.evaluate(() => window.sshOS.lifecycle.getSnapshot())).probe
      .sample,
    null,
  );
  assert.ok(attempts.every((row) => row.command === "/bin/true"));
  assert.equal(fixture.metrics.authenticationRequests, 3);
  const report = {
    status: "pass",
    platform: process.platform,
    architecture: process.arch,
    assertions: [
      "actual Electron main/worker control-SSH response probe and header text/tooltip",
      "only literal /bin/true; no probe authentication or extra shell",
      "blur clears numbers and pauses requests; focus resumes after actual-close cooldown",
      "sidebar workspace selection does not reassign existing terminal window",
      "real delayed completion produces delay without a stale numeric value",
      "exec rejection disables future probes while two SSH controls and other PTY input remain usable",
      "disconnect removes displayed number",
    ],
    limitation:
      "Foreground focus and native disconnect decision mocked in test main; actual physical focus/sleep, target OpenSSH/OS and controlled network performance remain.",
  };
  await fs.writeFile(
    join(localPath("evidence"), "d10-probe-gui.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report));
} catch (error) {
  if (application) {
    try {
      const page = await application.firstWindow();
      console.error((await page.locator("body").innerText()).slice(-10000));
      console.error(JSON.stringify(attempts));
    } catch {}
  }
  throw error;
} finally {
  if (application) await closeTestApplication(application);
  for (const timer of timers) clearTimeout(timer);
  if (fixture) await fixture.close();
  await fs.rm(base, { recursive: true, force: true });
  await fs.rm(env.SSHOS_RUNTIME_ROOT, { recursive: true, force: true });
}
