import { checkWebRTCIsolation } from "./fixtures/webrtc-canary.mjs";
import { deflateSync } from "node:zlib";
import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  root,
  localPath,
  runtimeEnvironment,
  closeTestApplication,
} from "./environment.mjs";
import { startSSHFixture } from "./fixtures/ssh-server.mjs";
const base = localPath(`fixtures/remote-desktop-${randomUUID()}`),
  env = runtimeEnvironment(`remote-desktop-${randomUUID()}`);
Object.assign(process.env, env);
const { default: executablePath } = await import("electron");
let application, fixture;
function crc(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++)
      value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  }
  return (value ^ 0xffffffff) >>> 0;
}
function chunk(name, data) {
  const prefix = Buffer.alloc(8);
  prefix.writeUInt32BE(data.length);
  prefix.write(name, 4);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc(Buffer.concat([Buffer.from(name), data])));
  return Buffer.concat([prefix, data, sum]);
}
function makePNG(width, height, quadrants = false, noise = false) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const row = width * 4 + 1;
  const pixels = Buffer.alloc(row * height);
  let seed = 0x12345678;
  const random = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 24;
  };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const p = y * row + x * 4 + 1;
      const color = noise
        ? [random(), random(), random()]
        : quadrants
          ? [
              [227, 0, 0],
              [0, 160, 0],
              [0, 0, 227],
              [227, 227, 0],
            ][Number(y >= height / 2) * 2 + Number(x >= width / 2)]
          : [8, 127, 120];
      pixels[p] = color[0];
      pixels[p + 1] = color[1];
      pixels[p + 2] = color[2];
      pixels[p + 3] = 255;
    }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const png = makePNG(1, 1);
try {
  await fs.mkdir(join(base, "etc"), { recursive: true });
  await fs.writeFile(
    join(base, "etc/os-release"),
    "ID=ubuntu\nVERSION_ID=24.04\n",
  );
  await fs.mkdir(join(base, "home/fixture/site/assets"), { recursive: true });
  await fs.mkdir(join(base, "home/fixture/tree/child"), { recursive: true });
  await fs.writeFile(join(base, "home/fixture/tree/child/file.txt"), "nested");
  await fs.writeFile(join(base, "home/fixture/note.txt"), "plain text");
  await fs.writeFile(join(base, "home/fixture/shared.png"), png);
  await fs.writeFile(join(base, "home/fixture/site/assets/picture.png"), png);
  await fs.writeFile(
    join(base, "home/fixture/site/assets/style.css"),
    "h1{color:rgb(12,34,56)}",
  );
  await fs.writeFile(
    join(base, "home/fixture/site/assets/main.js"),
    'document.querySelector("#script").textContent="script ran";document.querySelector("#authority").textContent=typeof window.sshOS+":"+typeof require;fetch("https://example.invalid/forbidden").then(()=>document.body.dataset.network="allowed").catch(()=>document.body.dataset.network="blocked");',
  );
  await fs.writeFile(
    join(base, "home/fixture/site/index.html"),
    '<html><head><link rel="stylesheet" href="assets/style.css"></head><body><h1>Remote document</h1><p id="script">script off</p><p id="authority"></p><input id="upload" type="file"><img id="local" src="assets/picture.png"><img id="outside" src="../shared.png"><script src="assets/main.js"></script></body></html>',
  );
  await fs.writeFile(join(base, "home/fixture/photo.html"), png);
  await fs.writeFile(
    join(base, "home/fixture/large.json"),
    Buffer.alloc(17 * 1024 * 1024, 65),
  );
  fixture = await startSSHFixture(base, {
    shell: ({ accept }) => {
      const stream = accept();
      stream.write("fixture console\r\n$ ");
      stream.on("data", (bytes) => stream.write(bytes));
    },
  });
  application = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${env.SSHOS_RUNTIME_ROOT}`, root],
    cwd: root,
    env,
    timeout: 20000,
  });
  const page = await application.firstWindow();
  page.setDefaultTimeout(15000);
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1600, 1000),
  );
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page
    .getByTestId("engine-state")
    .filter({ hasText: "Connection engine ready" })
    .waitFor();
  await page.evaluate(async (port) => {
    const profile = await window.sshOS.profile.create({
      name: "Remote Desktop",
      host: "127.0.0.1",
      port,
      username: "fixture",
      authentication: "password",
    });
    await window.sshOS.session.connect(profile.id, {
      password: "test-only",
      saveSecret: false,
    });
  }, fixture.port);
  await page.getByRole("button", { name: "Confirm fingerprint and connect" }).click();
  const home = page.locator(".desktop-home:visible");
  await expect(
    home.getByRole("listitem").filter({ hasText: "note.txt" }),
  ).toBeVisible();
  const item = (name) =>
    home.getByRole("listitem").filter({ hasText: name });
  await item("note.txt").click({ button: "right" });
  let menu = page.getByRole("menu", { name: "File operations" });
  for (const text of ["Open", "Delete", "Rename", "Properties"])
    await expect(
      menu.getByRole("menuitem", { name: text, exact: true }),
    ).toBeVisible();
  await menu.getByRole("menuitem", { name: "Properties" }).click();
  let dialog = page.getByRole("dialog", { name: "Properties" });
  await expect(
    dialog.getByText("/home/fixture/note.txt", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByText("Owner UID", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await item("tree").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  dialog = page.getByRole("dialog", { name: "Confirm rename" });
  await dialog.getByLabel("New name").fill("renamed tree");
  await dialog.getByRole("button", { name: "Preview server and paths" }).click();
  await dialog.getByRole("button", { name: "Confirm and start" }).click();
  await expect(item("renamed tree")).toBeVisible();
  assert.equal(
    await fs.readFile(
      join(base, "home/fixture/renamed tree/child/file.txt"),
      "utf8",
    ),
    "nested",
  );
  await item("renamed tree").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Confirm delete" });
  await dialog.getByRole("button", { name: "Preview server and paths" }).click();
  await expect(dialog).toContainText("all their contents");
  await dialog.getByRole("button", { name: "Confirm and start" }).click();
  await expect(item("renamed tree")).toHaveCount(0);
  await assert.rejects(fs.stat(join(base, "home/fixture/renamed tree")));
  assert.equal(
    fixture.metrics.commands.filter((c) => c.startsWith("/usr/bin/rm ")).length,
    1,
  );
  await item("photo.html").dblclick();
  const imageWindow = page.getByRole("region", {
    name: /^Image.*Remote Desktop$/,
  });
  await expect(imageWindow.locator("canvas")).toBeVisible();
  await imageWindow.getByRole("button", { name: /^Close Image/ }).click();
  await item("site").dblclick();
  const explorer = home;
  await explorer
    .getByRole("listitem")
    .filter({ hasText: "index.html" })
    .dblclick();
  const pane = page.locator(".web-preview-pane");
  await expect(pane.getByText("index.html", { exact: true })).toBeVisible();
  const inspect = (expression) =>
    application
      .evaluate(async ({ webContents }, expression) => {
        const target = webContents
          .getAllWebContents()
          .find((c) => c.getURL().startsWith("sshos-web:"));
        if (!target) return null;
        const attached = target.debugger.isAttached();
        if (!attached) target.debugger.attach("1.3");
        try {
          const result = await target.debugger.sendCommand("Runtime.evaluate", {
            expression,
            returnByValue: true,
            awaitPromise: true,
          });
          if (result.exceptionDetails)
            throw Error(result.exceptionDetails.text);
          return result.result.value;
        } finally {
          if (!attached) target.debugger.detach();
        }
      }, expression)
      .catch(() => null);
  await expect
    .poll(() => inspect('document.querySelector("h1")?.textContent'))
    .toBe("Remote document");
  await expect
    .poll(() => inspect('document.querySelector("#local").naturalWidth'))
    .toBe(1);
  assert.equal(
    await inspect('document.querySelector("#script").textContent'),
    "script off",
  );
  assert.equal(
    await inspect('getComputedStyle(document.querySelector("h1")).color'),
    "rgb(12, 34, 56)",
  );
  assert.equal(
    await inspect('document.querySelector("#outside").naturalWidth'),
    0,
  );
  // DevTools dispatch exercises Chromium's drag target, native file input and
  // separate guest surface. Physical Explorer/Finder gestures remain target QA.
  const checkDrop = async () => {
    const p = await inspect(`(() => {
      const input = document.querySelector('#upload');
      window.__dropFiles = 0;
      window.addEventListener('drop', e => { window.__dropFiles += e.dataTransfer.files.length; }, {once:true});
      const r = input.getBoundingClientRect();
      return {x:r.x + 8,y:r.y + 5};
    })()`);
    await application.evaluate(async ({webContents}, {p, path}) => {
      const wc = webContents.getAllWebContents().find(w => w.getURL().startsWith("sshos-web:"));
      const data = {items:[], files:[path], dragOperationsMask:1};
      for (const type of ["dragEnter","dragOver","drop"]) {
        await wc.debugger.sendCommand("Input.dispatchDragEvent", {type, ...p, data});
      }
    }, {p, path:join(base,"home/fixture/site/index.html")});
    assert.equal(await inspect('document.querySelector("#upload")?.files.length'), 0);
    assert.equal(await inspect('window.__dropFiles'), 0);
  };
  await checkDrop();
  await pane
    .getByRole("checkbox", { name: "Allow JavaScript in this window" })
    .click();
  await expect(
    pane.getByRole("checkbox", { name: "Allow JavaScript in this window" }),
  ).toBeChecked();
  await expect
    .poll(() => inspect('document.querySelector("#script")?.textContent'))
    .toBe("script ran");
  await checkDrop();
  assert.equal(
    await inspect('document.querySelector("#authority").textContent'),
    "undefined:undefined",
  );
  await expect
    .poll(() => inspect("document.body.dataset.network"))
    .toBe("blocked");
  await pane.getByLabel("Web resource root").fill("/home/fixture");
  await pane.getByRole("button", { name: "Apply root", exact: true }).click();
  await expect
    .poll(() => inspect('document.querySelector("#outside")?.naturalWidth'))
    .toBe(1);
  const host = await application.browserWindow(page);
  const nativePresentation = () =>
    host.evaluate((win) => ({
      focused: win.isFocused(),
      visible: win.isVisible(),
      minimized: win.isMinimized(),
      size: win.getContentSize(),
      views: win.contentView.children
        .filter((view) => view.constructor.name === "WebContentsView")
        .map((view) => ({ visible: view.getVisible(), bounds: view.getBounds() })),
    }));
  const visible = async () => (await nativePresentation()).views;
  // Playwright can click a DOM control while another native window has focus.
  // The actual guest is deliberately hidden whenever this host loses focus.
  const foreground = async () => {
    if (process.platform === "darwin")
      await application.evaluate(({ app }) => app.focus({ steal: true }));
    await host.evaluate((win) => win.focus());
    await expect.poll(nativePresentation).toMatchObject({ focused: true, minimized: false });
  };
  const expectGuest = (focused, shown) =>
    expect.poll(nativePresentation).toMatchObject({
      focused,
      visible: true,
      minimized: false,
      views: [{ visible: shown }],
    });
  // Replay the observed macOS notification order deterministically while the
  // real host is frontmost. A show may restore only the currently requested view.
  const notifyHideThenShow = () =>
    host.evaluate((win) => {
      const guest = win.contentView.children.find(
        (view) => view.constructor.name === "WebContentsView",
      );
      win.emit("hide");
      const afterHide = guest.getVisible();
      win.emit("show");
      return [afterHide, guest.getVisible()];
    });
  await foreground();
  await expectGuest(true, true);
  const bounds = (await visible()).find((v) => v.visible).bounds;
  assert.ok(bounds.x >= 184 && bounds.y >= 48 && bounds.width > 200);
  await page.screenshot({
    path: join(localPath("evidence"), "remote-desktop-web.png"),
  });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await foreground();
  await expectGuest(true, false);
  assert.deepEqual(await notifyHideThenShow(), [false, false]);
  await expectGuest(true, false);
  await page.getByRole("button", { name: "Close Settings", exact: true }).click();
  await expect(page.locator(".navigation-window:visible")).toHaveCount(0);
  await foreground();
  await expectGuest(true, true);
  await host.evaluate((win) => win.blur());
  await expectGuest(false, false);
  // A late layout message can arrive after the native blur event.
  await page.evaluate(async (bounds) => {
    const windows = await window.sshOS.desktop.getWindowSnapshot();
    const id = windows.find((entry) => entry.kind === "web").windowId;
    await window.sshOS.web.present({ id, ...bounds, visible: true });
  }, bounds);
  await expectGuest(false, false);
  await foreground();
  await expectGuest(true, true);
  assert.deepEqual(await notifyHideThenShow(), [false, true]);
  await expectGuest(true, true);
  await page.mouse.click(bounds.x + 20, bounds.y + 20);
  await page.waitForTimeout(150);
  assert.equal(
    (await visible()).some((v) => v.visible),
    true,
  );
  await page
    .getByRole("button", {
      name: "Maximize or restore Web preview · Remote Desktop",
      exact: true,
    })
    .click();
  await expect
    .poll(
      async () => (await visible()).find((v) => v.visible)?.bounds.width ?? 0,
    )
    .toBeGreaterThan(bounds.width);
  await page
    .getByRole("button", {
      name: "Maximize or restore Web preview · Remote Desktop",
      exact: true,
    })
    .click();
  await page.getByRole("button", { name: "Console", exact: true }).click();
  await expect
    .poll(async () => (await visible()).some((v) => v.visible))
    .toBe(false);
  await expect(
    page
      .locator(".console-workspace:visible")
      .getByText("Input enabled", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Desktop", exact: true }).click();
  await expect
    .poll(async () => (await visible()).some((v) => v.visible))
    .toBe(true);
  await expect.poll(() => inspect("document.readyState")).toBe("complete");
  await expect
    .poll(() => inspect("document.body.dataset.network"))
    .toBe("blocked");
  const beforeBudget = fixture.metrics.readBytes;
  const budgetStatuses = await inspect(
    `Promise.all(Array.from({length:4},()=>fetch('/large.json').then(async response=>{const bytes=await response.arrayBuffer();return {status:response.status,bytes:bytes.byteLength};})))`,
  );
  assert.equal(budgetStatuses.filter((row) => row.status === 200).length, 3);
  assert.equal(budgetStatuses.filter((row) => row.status === 403).length, 1);
  const afterBudget = fixture.metrics.readBytes;
  assert.equal(afterBudget - beforeBudget, 51 * 1024 * 1024);
  const denied = await inspect(
    `Promise.all(Array.from({length:12},()=>fetch('/large.json').then(async response=>{await response.arrayBuffer();return response.status;})))`,
  );
  assert.ok(denied.every((status) => status === 403));
  assert.equal(fixture.metrics.readBytes, afterBudget);
  const webBudget = {
    admittedBytes: afterBudget - beforeBudget,
    repeatedDeniedWithoutContentIO: denied.length,
  };
  const targetURL = await application.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .find((row) => row.getURL().startsWith("sshos-web:"))
      .getURL(),
  );
  const webRTC = await checkWebRTCIsolation(application, targetURL);
  assert.equal(fixture.metrics.readDirs, 0);
  assert.ok(
    fixture.metrics.openedPaths.includes("/home/fixture/site/assets/style.css"),
  );
  await page
    .getByRole("button", {
      name: "Close Web preview · Remote Desktop",
      exact: true,
    })
    .click();
  await expect
    .poll(() =>
      application.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .some((c) => c.getURL().startsWith("sshos-web:")),
      ),
    )
    .toBe(false);
  const report = {
    status: "pass",
    webRTC,
    webBudget,
    assertions: [
      "Desktop right-click Open/Delete/Rename/Properties menu",
      "live SSH properties",
      "nonempty folder rename with child preservation",
      "one recursive server delete command",
      "zero SFTP READDIR",
      "isolated Chromium HTML with relative CSS and image resources over SFTP",
      "scripts default off and explicitly enabled per preview",
      "Chromium file drop reaches neither guest page nor native file input with scripts off/on",
      "no preload/require/SSH authority",
      "external network blocked",
      "explicit root expansion",
      "native preview bounds, Settings overlay visibility and blur/focus restoration",
      "closing preview disposes its webContents",
    ],
    limitation:
      "Actual Electron on current macOS host with ssh2 command adapter; no real Ubuntu/GNU CLI/native-target acceptance claim",
  };
  await fs.writeFile(
    join(localPath("evidence"), "remote-desktop-web.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report));
} finally {
  if (application) await closeTestApplication(application);
  await fixture?.close();
  await fs.rm(base, { recursive: true, force: true });
  await fs.rm(env.SSHOS_RUNTIME_ROOT, { recursive: true, force: true });
}
