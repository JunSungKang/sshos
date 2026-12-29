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
import { fixtureKey } from "./fixtures/keys.mjs";

const base = localPath(`fixtures/connect-cards-${randomUUID()}`);
const env = runtimeEnvironment(`connect-cards-${randomUUID()}`);
const pictures = localPath("evidence/compact-server-cards");
Object.assign(process.env, env);
const { default: executablePath } = await import("electron");
let application, fixture;
const inputs = [];
const layouts = [];
let denyOS = false;
try {
  await fs.mkdir(join(base, "etc"), { recursive: true });
  await fs.mkdir(join(base, "home/fixture"), { recursive: true });
  await fs.writeFile(
    join(base, "etc/os-release"),
    "ID=ubuntu\nVERSION_ID=24.04\n",
  );
  await fs.writeFile(
    join(base, "home/fixture/readme.txt"),
    "Owned GUI fixture",
  );
  const keyPath = join(base, "fixture-id_ed25519");
  await fs.writeFile(keyPath, fixtureKey().private, { mode: 0o600 });
  fixture = await startSSHFixture(base, {
    denyRead: (path) => denyOS && path === "/etc/os-release",
    exec: ({ command, accept, reject }) => {
      if (command !== "/bin/true") return reject();
      const channel = accept();
      channel.exit(0);
      channel.end();
    },
    shell: ({ accept }) => {
      const channel = accept();
      channel.write("workspace fixture\r\n$ ");
      channel.on("data", (bytes) => {
        inputs.push(Buffer.from(bytes));
        channel.write(bytes);
      });
    },
  });
  application = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${env.SSHOS_RUNTIME_ROOT}`, root],
    cwd: root,
    env,
    timeout: 15000,
  });
  const page = await application.firstWindow();
  page.setDefaultTimeout(15000);
  await page.setViewportSize({ width: 1120, height: 760 });
  await page
    .getByTestId("engine-state")
    .filter({ hasText: "Connection engine ready" })
    .waitFor();
  const library = page.getByRole("region", {
    name: "Server manager",
    exact: true,
  });
  const popup = () => page.locator("dialog.profile-editor[open]");
  const profiles = () => page.evaluate(() => window.sshOS.profile.list());
  const add = () =>
    page.getByRole("button", { name: "Add server", exact: true });
  const card = (id) =>
    library.locator(`.profile-card[data-profile-id="${id}"]`);
  const workspaces = page.getByRole("region", {
    name: "Server workspaces",
    exact: true,
  });
  const select = (id) =>
    workspaces.locator(`button[data-server-id="${id}"]`).click();
  async function fill(name) {
    await popup().getByLabel("Server name", { exact: true }).fill(name);
    await popup().getByLabel("Host", { exact: true }).fill("127.0.0.1");
    await popup()
      .getByLabel("Port", { exact: true })
      .fill(String(fixture.port));
    await popup().getByLabel("Username", { exact: true }).fill("fixture");
  }
  // The divider occupies its own full-height column, leaving both neighboring
  // panes usable. Exercise real hit testing at both ends of the thin control.
  const divider = page.locator(".sidebar-divider");
  const shell = page.locator(".shell-plane");
  const rail = page.locator("#server-sidebar");
  const dock = page.getByRole("navigation", {name:"Workspace mode"});
  await expect(divider).toBeEnabled();
  for (const [part, expanded] of [[0.02, false], [0.98, true], [0.5, false], [0.5, true]]) {
    const bar = await divider.boundingBox(), plane = await shell.boundingBox();
    assert.ok(bar.width >= 12 && bar.width <= 44);
    assert.ok(Math.abs(bar.height - plane.height) <= 1);
    await divider.click({position: {x:bar.width/2, y:bar.height*part}});
    await expect(divider).toHaveAttribute("aria-expanded", String(expanded));
    await expect.poll(() => page.evaluate(async () =>
      (await window.sshOS.settings.get()).sidebarCollapsed)).toBe(!expanded);
    if (expanded) await expect(rail).toBeVisible();
    else await expect(rail).toBeHidden();
    const content = await page.locator(".desktop-area").boundingBox(), edge = await divider.boundingBox();
    assert.ok(content.x >= edge.x + edge.width - 1);
  }
  const mode = name => dock.getByRole("button", {name, exact:true});
  const desktopMode = mode("Desktop");
  // Evaluate CSS in the trusted move event. Native pointer movement between
  // two automation calls can otherwise clear :hover before the assertion.
  await desktopMode.evaluate(button => {
    button.addEventListener("pointermove", function observe(event) {
      if (!event.isTrusted) return;
      button.removeEventListener("pointermove", observe);
      const tip = getComputedStyle(button.querySelector(".mode-tooltip"));
      button.dataset.observedHover = JSON.stringify({
        hovered: button.matches(":hover"),
        visibility: tip.visibility,
        delay: tip.transitionDelay,
      });
    });
  });
  await desktopMode.hover();
  assert.deepEqual(JSON.parse(await desktopMode.getAttribute("data-observed-hover")), {
    hovered: true, visibility: "visible", delay: "0s",
  });
  await page.mouse.move(0,0);
  await mode("Desktop").focus();
  await page.keyboard.press("Tab");
  await expect(mode("Console")).toBeFocused();
  assert.equal(await mode("Console").locator(".mode-tooltip").isVisible(), true);
  assert.ok((await dock.boundingBox()).y > 700);
  await page.getByRole("button", {name:"Settings", exact:true}).click();
  const slider = page.getByRole("slider", {name:"Desktop display scale"});
  for(const [attr,value] of [["min","70"],["max","150"],["step","5"]])
    await expect(slider).toHaveAttribute(attr,value);
  await expect(slider).toHaveValue("90");
  for(const [key,value] of [["ArrowRight",95],["End",150],["Home",70]]) {
    await slider.press(key);
    await expect.poll(() => page.evaluate(async () =>
      (await window.sshOS.settings.get()).desktopScale)).toBe(value);
    await expect(slider).toBeEnabled();
  }
  const workspaceZoom = () => page.locator(".desktop-area").evaluate(el => Number(getComputedStyle(el).zoom));
  await mode("Desktop").click();
  await expect.poll(workspaceZoom).toBe(0.7);
  await mode("Console").click();
  await expect.poll(workspaceZoom).toBe(1);
  await mode("Desktop").click();
  await page.getByRole("button", {name:"Settings", exact:true}).click();
  await expect(slider).toHaveValue("70");
  for (let value = 75; value <= 90; value += 5) {
    await slider.press("ArrowRight");
    await expect.poll(() => page.evaluate(async () =>
      (await window.sshOS.settings.get()).desktopScale)).toBe(value);
    await expect(slider).toBeEnabled();
  }
  await workspaces.getByRole("button", {name:"Servers", exact:true}).click();
  assert.equal(await library.locator("form").count(), 0);
  assert.equal(await page.locator("header select").count(), 0);
  await expect(add()).toBeInViewport({ ratio: 1 });
  await add().click();
  await expect(popup()).toBeVisible();
  await expect(popup().getByLabel("Server name", { exact: true })).toBeFocused();
  await fill("취소할 서버");
  await page.keyboard.press("Escape");
  await expect(popup()).toHaveCount(0);
  await expect(library).toBeVisible();
  await expect(add()).toBeFocused();
  assert.equal((await profiles()).length, 0);

  await add().click();
  await fill("개발 서버");
  // Exercise the actual main writer ACK barrier, not a mocked preload save.
  await application.evaluate(({ app }) => {
    const io = process.getBuiltinModule("node:fs/promises"),
      path = process.getBuiltinModule("node:path"),
      native = io.rename;
    app.__holdConnectSave = true;
    app.__releaseConnectSave = null;
    const state = path.join(app.getPath("userData"), "data/state.json");
    io.rename = async (source, destination) => {
      if (destination === state && app.__holdConnectSave)
        await new Promise((resolve) => {
          app.__releaseConnectSave = resolve;
        });
      return native(source, destination);
    };
  });
  await popup().getByRole("button", { name: "Save server", exact: true }).click();
  await expect
    .poll(() =>
      application.evaluate(({ app }) => Boolean(app.__releaseConnectSave)),
    )
    .toBe(true);
  await expect(
    popup().getByRole("button", { name: "Saving…", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(popup()).toBeVisible();
  assert.equal((await profiles()).length, 0);
  await application.evaluate(({ app }) => {
    app.__holdConnectSave = false;
    app.__releaseConnectSave();
  });
  await expect(popup()).toHaveCount(0);
  await expect(library.locator(".profile-card")).toHaveCount(1);
  const firstId = (await profiles())[0].id;
  const rowFor = id => workspaces.locator(`.server-workspace[data-server-id="${id}"]`);
  const menu = page.getByRole("dialog", {name:"Server actions"});
  const search = workspaces.getByRole("searchbox", {name:"Search servers"});
  await expect(rowFor(firstId)).toContainText("Not connected");
  await expect(workspaces.locator(".server-count")).toHaveText("0/1");
  await rowFor(firstId).click();
  await expect(page.locator(".sidebar-status")).toContainText("Not connected");
  await expect(page.locator(".workspace-empty")).toContainText("개발 서버");
  await expect(page.getByText(/Could not start measuring/)).toHaveCount(0);
  await workspaces.getByRole("button", { name: "Manage servers" }).click();
  await workspaces.getByRole("button", {name:/^Connect to /}).click();
  await expect(page.getByLabel("Password", {exact:true})).toBeVisible();
  await page.keyboard.press("Escape");
  await search.fill("not-a-match");
  await expect(rowFor(firstId)).toHaveCount(0);
  await search.fill(" FIXTURE@127.0.0.1 ");
  await expect(rowFor(firstId)).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await rowFor(firstId).press("Shift+F10");
  await expect(menu).toBeVisible();
  await page.keyboard.press("End");
  await expect(menu.getByRole("button", {name:"Delete server"})).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(rowFor(firstId)).toBeFocused();
  await rowFor(firstId).click({button:"right"});
  await menu.getByRole("button", {name:"Duplicate"}).click();
  await expect(popup().getByLabel("Server name")).toHaveValue("개발 서버 (copy)");
  await popup().getByRole("button",{name:"Cancel",exact:true}).click();
  await rowFor(firstId).click({button:"right"});
  await menu.getByRole("button", {name:"Hide from sidebar"}).click();
  await expect(rowFor(firstId)).toHaveCount(0);
  await card(firstId).getByRole("button", {name:"Show in sidebar"}).click();
  await expect(rowFor(firstId)).toBeVisible();
  await workspaces.getByRole("button", {name:"Add server from sidebar"}).click();
  await expect(popup().getByLabel("Server name")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(popup()).toHaveCount(0);
  assert.equal(fixture.metrics.authenticationRequests, 0);
  assert.equal(
    (await page.evaluate(() => window.sshOS.session.list())).sessions.length,
    0,
  );

  await add().click();
  await fill("키 서버");
  await popup().getByLabel("Authentication method", { exact: true }).selectOption("key");
  await popup().getByRole("button", { name: "Save server", exact: true }).click();
  await expect(popup().locator(".error-panel")).toBeVisible();
  await expect(popup().getByLabel("Server name", { exact: true })).toHaveValue(
    "키 서버",
  );
  assert.equal((await profiles()).length, 1);
  await application.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [selected],
    });
  }, keyPath);
  await popup()
    .getByRole("button", { name: "Choose private key", exact: true })
    .click();
  await expect(popup()).toContainText("fixture-id_ed25519");
  await popup().getByRole("button", { name: "Save server", exact: true }).click();
  await expect(popup()).toHaveCount(0);
  await expect(library.locator(".profile-card")).toHaveCount(2);
  const keyId = (await profiles()).find((row) => row.name === "키 서버").id;
  await card(keyId).getByRole("button", { name: "Edit", exact: true }).click();
  await expect(popup().getByLabel("Authentication method", { exact: true })).toHaveValue(
    "key",
  );
  await popup().getByLabel("Server name", { exact: true }).fill("키 서버 수정");
  await popup().getByRole("button", { name: "Save settings", exact: true }).click();
  await expect(popup()).toHaveCount(0);
  assert.equal(
    (await profiles()).find((row) => row.id === keyId).keyFilename,
    "fixture-id_ed25519",
  );
  await add().click();
  await fill("운영 서버");
  await popup().getByRole("button", { name: "Save server", exact: true }).click();
  await expect(popup()).toHaveCount(0);
  const secondId = (await profiles()).find(
    (row) => row.name === "운영 서버",
  ).id;

  const extraIds = await page.evaluate(async (port) => {
    const ids = [];
    for (let index = 0; index < 7; index++) {
      const row = await window.sshOS.profile.create({
        name:
          index === 0
            ? "장".repeat(64)
            : index === 1
              ? "오류 확인 서버"
              : `테스트 서버 ${index + 1}`,
        host:
          index === 0
            ? [
                "a".repeat(63),
                "b".repeat(63),
                "c".repeat(63),
                "d".repeat(61),
              ].join(".")
            : index === 1
              ? "127.0.0.1"
              : "example.invalid",
        port: index === 1 ? port : 22,
        username: index === 0 ? "u".repeat(256) : "fixture",
        authentication: "password",
      });
      ids.push(row.id);
    }
    return ids;
  }, fixture.port);
  await library
    .getByRole("button", { name: "Refresh list", exact: true })
    .click();
  await expect(library.locator(".profile-card")).toHaveCount(10);
  await expect(add()).toBeDisabled();
  for (const [width, columns] of [
    [1120, 4],
    [1600, 4],
    [1920, 4],
  ]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect
      .poll(() =>
        library
          .locator(".profile-card-grid")
          .evaluate(
            (node) =>
              getComputedStyle(node).gridTemplateColumns.split(" ").length,
          ),
      )
      .toBe(columns);
    const geometry = await library
      .locator(".profile-card")
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const rect = node.getBoundingClientRect();
          return {
            x: rect.x,
            y: rect.y,
            right: rect.right,
            width: rect.width,
            height: rect.height,
            client: node.clientWidth,
            scroll: node.scrollWidth,
          };
        }),
      );
    assert.equal(
      geometry.filter((row) => Math.abs(row.y - geometry[0].y) < 1).length,
      columns,
    );
    assert.ok(
      geometry.every(
        (row) => row.scroll <= row.client + 1 && row.right <= width + 1,
      ),
    );
    assert.ok(geometry[1].x - geometry[0].right >= 11);
    assert.ok(geometry.every((row) => row.height >= 104 && row.height <= 112), JSON.stringify(geometry));
    for (const control of [
      ".profile-card-connect",
      ".profile-card-icon",
      ".profile-card-expand",
    ]) {
      assert.equal(
        await library.locator(control).evaluateAll((nodes) =>
          nodes.every((node) => {
            const r = node.getBoundingClientRect(),
              parent = node.closest(".profile-card").getBoundingClientRect();
            return (
              r.width >= 24 &&
              r.height >= 24 &&
              r.right <= parent.right &&
              r.bottom <= parent.bottom
            );
          }),
        ),
        true,
      );
    }
    await page.screenshot({ path: join(pictures, `connect-${width}.png`) });
    layouts.push({
      width,
      columns,
      gapAtLeast: 11,
      minHeight: Math.min(...geometry.map((r) => r.height)),
      maxHeight: Math.max(...geometry.map((r) => r.height)),
      longTextContained: true,
    });
  }
  await card(extraIds.at(-1)).scrollIntoViewIfNeeded();
  await expect(card(extraIds.at(-1))).toBeInViewport({ ratio: 1 });
  page.once("dialog", (dialog) => dialog.dismiss());
  await card(extraIds.at(-1))
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  assert.equal((await profiles()).length, 10);
  page.once("dialog", (dialog) => dialog.accept());
  await card(extraIds.at(-1))
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(library.locator(".profile-card")).toHaveCount(9);
  await expect(add()).toBeEnabled();

  async function connect(id) {
    await card(id).getByRole("button", { name: "Connect", exact: true }).click();
    const credentials = page.locator("dialog[open]").filter({
      has: page.getByRole("heading", {
        name: id === firstId ? "Connect to 개발 서버" : "Connect to 운영 서버",
        exact: true,
      }),
    });
    await credentials.getByLabel("Password", { exact: true }).fill("test-only");
    await credentials
      .getByRole("button", { name: "Connect", exact: true })
      .click();
    if (id === firstId) {
      assert.equal(fixture.metrics.authenticationRequests, 0);
      await page
        .getByRole("button", { name: "Confirm fingerprint and connect", exact: true })
        .click();
    }
    await expect
      .poll(() =>
        page.evaluate(
          async (id) =>
            (await window.sshOS.session.list()).sessions.some(
              (row) => row.serverId === id && row.status === "connected",
            ),
          id,
        ),
      )
      .toBe(true);
    await expect(workspaces).toHaveAttribute("data-selected-server", id);
  }
  await connect(firstId);
  const firstInRail = workspaces.locator(".server-workspace").first();
  await expect(firstInRail).toHaveAttribute("data-server-id", firstId);
  await rowFor(firstId).click({button:"right"});
  await expect(menu.getByRole("button", {name:"Hide from sidebar"})).toBeDisabled();
  await expect(menu.getByRole("button", {name:"Delete server"})).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Console", exact: true }).click();
  await expect(
    page
      .locator(".console-workspace:visible")
      .getByText("Input enabled", { exact: true }),
  ).toBeVisible();
  const terminalId = await page
    .locator(".console-workspace:visible")
    .getAttribute("data-terminal-window-id");
  await page
    .locator(".console-workspace:visible .xterm-helper-textarea")
    .focus();
  await page.keyboard.type("preserve-this-terminal");
  await expect
    .poll(() => Buffer.concat(inputs).toString())
    .toBe("preserve-this-terminal");
  await workspaces.getByRole("button", {name:"Servers", exact:true}).click();
  denyOS = true;
  await connect(secondId);
  await expect(firstInRail).toHaveAttribute("data-server-id", secondId);
  await expect(workspaces.locator(".server-count")).toHaveText("2/9");
  await workspaces.getByRole("button", {name:"Servers", exact:true}).click();
  await expect(card(secondId).locator(".profile-card-expand")).toHaveText(
    "Confirm",
  );
  await card(secondId).locator(".profile-card-expand").click();
  await expect(
    card(secondId).getByRole("button", {
      name: "Confirm this server runs Ubuntu 24.04",
      exact: true,
    }),
  ).toBeVisible();
  await expect(card(secondId).locator(".profile-card-details")).toContainText(
    "Password authentication",
  );
  await expect(
    card(secondId).getByRole("button", { name: "Disconnect", exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: join(pictures, "compact-details.png") });
  await card(secondId)
    .getByRole("button", { name: "Confirm this server runs Ubuntu 24.04", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        async (id) =>
          (await window.sshOS.session.list()).sessions.find(
            (row) => row.serverId === id,
          ).osConfirmed,
        secondId,
      ),
    )
    .toBe(true);
  await card(secondId).locator(".profile-card-expand").click();
  assert.ok((await card(secondId).boundingBox()).height <= 112);
  assert.equal(fixture.metrics.shells, 1);
  const sent = Buffer.concat(inputs).toString();
  for (let i = 0; i < 5; i++) {
    await select(firstId);
    await select(secondId);
  }
  await select(firstId);
  await expect(page.locator(".console-workspace:visible")).toHaveAttribute(
    "data-terminal-window-id",
    terminalId,
  );
  assert.equal(fixture.metrics.shells, 1);
  assert.equal(Buffer.concat(inputs).toString(), sent);
  await expect(workspaces.locator('[aria-pressed="true"] .server-endpoint')).toContainText(
    `fixture@127.0.0.1:${fixture.port}`,
  );
  await page
    .getByRole("button", { name: "Deselect server", exact: true })
    .click();
  await expect(workspaces).toHaveAttribute("data-selected-server", "");
  assert.equal(
    (await page.evaluate(() => window.sshOS.session.list())).sessions.filter(
      (row) => row.status === "connected",
    ).length,
    2,
  );
  await select(firstId);
  await workspaces.getByRole("button", {name:"Servers", exact:true}).click();
  await card(firstId)
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await expect(popup().getByLabel("Host", { exact: true })).toBeDisabled();
  await expect(popup().getByLabel("Port", { exact: true })).toBeDisabled();
  await expect(popup().getByLabel("Authentication method", { exact: true })).toBeDisabled();
  await expect(popup().getByLabel("Server name", { exact: true })).toBeEnabled();
  await page.screenshot({ path: join(pictures, "profile-editor.png") });
  await popup().getByRole("button", { name: "Cancel", exact: true }).click();
  await card(firstId)
    .getByRole("button", { name: "Open workspace", exact: true })
    .click();
  await expect(library).toBeHidden();
  await expect(page.locator(".console-workspace:visible")).toHaveAttribute(
    "data-terminal-window-id",
    terminalId,
  );
  await page.screenshot({ path: join(pictures, "workspace-console.png") });
  await page.getByRole("button", { name: "Desktop", exact: true }).click();
  await page.screenshot({ path: join(pictures, "workspace-desktop.png") });
  assert.equal(fixture.metrics.shells, 1);
  assert.equal(Buffer.concat(inputs).toString(), sent);
  await workspaces.getByRole("button", {name:"Servers", exact:true}).click();
  const failedCard = card(extraIds[1]);
  await failedCard.getByRole("button", { name: "Connect", exact: true }).click();
  const badPrompt = page
    .locator("dialog[open]")
    .filter({
      has: page.getByRole("heading", {
        name: "Connect to 오류 확인 서버",
        exact: true,
      }),
    });
  await badPrompt
    .getByLabel("Password", { exact: true })
    .fill("wrong-test-only");
  await badPrompt.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(failedCard.locator(".connection-badge")).toHaveText("Connection failed");
  await expect(failedCard.locator(".profile-card-expand")).toHaveText("Error");
  assert.ok((await failedCard.boundingBox()).height <= 112);
  await failedCard.locator(".profile-card-expand").click();
  await expect(failedCard.locator(".profile-card-error")).toBeVisible();
  await failedCard.locator(".profile-card-error-details > summary").click();
  await expect(failedCard.locator(".error-panel")).toBeVisible();
  await failedCard.locator(".profile-card-expand").click();
  assert.ok((await failedCard.boundingBox()).height <= 112);
  await page.screenshot({ path: join(pictures, "compact-connected.png") });
  // Disconnect the idle server while the selected server has an open terminal.
  await application.evaluate(({ app, dialog }) => {
    app.__disconnectQuestions = 0;
    dialog.showMessageBox = async () => {
      app.__disconnectQuestions++;
      return { response: 0, checkboxChecked: false };
    };
  });
  const idle = workspaces.locator(".workspace-row").filter({
    has: page.locator(`[data-server-id="${secondId}"]`),
  });
  const power = idle.getByRole("button", { name: /^Disconnect from / });
  await power.hover();
  await expect(power.locator(".workspace-hint")).toBeVisible();
  await expect(power.locator(".workspace-hint")).toHaveText("Disconnect");
  await expect(firstInRail).toHaveAttribute("data-server-id", secondId);
  const switchNode = await power.elementHandle();
  await expect(power).toHaveAttribute("aria-pressed", "true");
  await power.click();
  await expect(idle.locator(".server-workspace")).toHaveAttribute("data-state", "disconnected");
  const reconnect = idle.getByRole("button", { name: /^Reconnect to / });
  await expect(reconnect).toBeVisible();
  await expect(reconnect).toHaveAttribute("aria-pressed", "false");
  await expect(idle.locator(".server-workspace")).toContainText("Disconnected");
  await expect(workspaces).toHaveAttribute("data-selected-server", firstId);
  await expect(workspaces.locator(`[data-server-id="${firstId}"]`)).toHaveAttribute("data-state", "connected");
  assert.equal(await application.evaluate(({ app }) => app.__disconnectQuestions), 0);
  await select(firstId);
  await page.getByRole("button", { name: "Console", exact: true }).click();
  await expect(page.locator(".console-workspace:visible")).toHaveAttribute(
    "data-terminal-window-id", terminalId,
  );
  await page.locator(".console-workspace:visible .xterm-helper-textarea").focus();
  await page.keyboard.type("still-here");
  await expect.poll(() => Buffer.concat(inputs).toString()).toBe(sent + "still-here");
  // Turn the same button back on from Console. No navigation, reused
  // password, cross-server input or new PTY is required.
  const control = idle.locator(".workspace-power");
  const actualState = () => page.evaluate(async (id) =>
    (await window.sshOS.session.list()).sessions.find((row) => row.serverId === id), secondId);
  const oldGeneration = (await actualState()).generation;
  const beforeLogin = fixture.metrics.authenticationRequests;
  const login = page.locator("dialog[open]").filter({
    has: page.getByRole("heading", {name:"Connect to 운영 서버", exact:true}),
  });
  const enterPassword = async (password, save = false) => {
    const field = login.getByLabel("Password", {exact:true});
    await expect(field).toHaveValue("");
    await field.fill(password);
    if (save) await login.getByLabel("Store credentials using OS encryption").check();
    await login.getByRole("button", {name:"Connect", exact:true}).click();
  };
  const captureRail = async (state) => {
    await page.mouse.move(500, 300);
    await page.locator(".sidebar").screenshot({
      path: join(pictures, "power-" + state + ".png"), animations: "disabled",
    });
  };
  await captureRail("off");
  await expect(reconnect).toHaveAttribute("data-power", "off");
  await reconnect.focus();
  await expect(control.locator(".workspace-hint")).toHaveText("Reconnect");
  await expect(control.locator(".workspace-hint")).toBeVisible();
  await page.keyboard.down("Enter");
  try {
    await expect(login).toBeVisible();
    await page.keyboard.down("Enter");
  } finally {
    await page.keyboard.up("Enter");
  }
  await expect(login).toBeVisible();
  await expect(library).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(reconnect).toBeFocused();
  assert.equal(fixture.metrics.authenticationRequests, beforeLogin);
  await reconnect.click();
  await enterPassword("wrong-test-only");
  await expect(control).toHaveAttribute("data-power", "failed");
  await expect(workspaces).toHaveAttribute("data-selected-server", firstId);
  await expect(idle.locator(".server-workspace")).toContainText("Connection failed");
  // Emulate only the vault adapter in this isolated process.
  await application.evaluate(({safeStorage}) => {
    safeStorage.isAsyncEncryptionAvailable = async () => true;
    safeStorage.encryptStringAsync = async () => Buffer.from("test-ciphertext-only");
    safeStorage.decryptStringAsync = async () => ({result:"test-only",shouldReEncrypt:false});
  });
  await reconnect.press("Space");
  await enterPassword("test-only", true);
  await expect(control).toHaveAttribute("data-power", "on");
  await expect(power).toHaveAttribute("aria-pressed", "true");
  await expect(workspaces).toHaveAttribute("data-selected-server", secondId);
  assert.ok((await actualState()).generation > oldGeneration);
  await expect.poll(async () => (await profiles()).find(p => p.id === secondId).hasSavedSecret).toBe(true);
  await captureRail("on");
  await page.getByRole("button", { name: "Desktop", exact: true }).click();
  await expect(page.locator(".desktop-home:visible").getByText("readme.txt", {exact:true})).toBeVisible();
  await power.click();
  await expect(control).toHaveAttribute("data-power", "off");
  const beforeQuickStart = fixture.metrics.authenticationRequests;
  // An accidental double press must not create two connections or switch off again.
  await reconnect.dblclick();
  await expect(control).toHaveAttribute("data-power", "on");
  await expect(library).toBeHidden();
  await expect(login).toHaveCount(0);
  await expect(page.locator(".desktop-home:visible").getByText("readme.txt", {exact:true})).toBeVisible();
  assert.equal(fixture.metrics.authenticationRequests, beforeQuickStart + 1);
  assert.ok(await switchNode.evaluate(node => node.isConnected));
  assert.equal(fixture.metrics.shells, 1);
  assert.equal(Buffer.concat(inputs).toString(), sent + "still-here");
  await select(firstId);
  await page.getByRole("button", {name:"Console",exact:true}).click();
  await expect(page.locator(".console-workspace:visible")).toHaveAttribute(
    "data-terminal-window-id", terminalId,
  );
  // The global light hover color must never replace the dark lamp housing.
  await page.getByRole("button", {name:"Settings",exact:true}).click();
  await page.getByLabel("Theme", {exact:true}).selectOption("windows11");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "windows11");
  const checkSurface = async (button, gradient) => {
    await page.mouse.move(500, 300);
    const face = await button.evaluate(node => getComputedStyle(node).backgroundImage);
    assert.match(face, gradient);
    await button.hover();
    assert.equal(await button.evaluate(node =>
      node.matches(":hover") && getComputedStyle(node).backgroundImage), face);
  };
  await checkSurface(power, /radial-gradient/);
  await power.click();
  await expect(control).toHaveAttribute("data-power", "off");
  await checkSurface(reconnect, /linear-gradient/);
  const report = {
    status: "pass",
    layouts,
    assertions: [
      "full-height divider toggles at top, center and bottom with saved state and nonoverlapping content",
      "status-bar mode icons show labels immediately on hover and keyboard focus",
      "70–150 percent range in five-point steps applies only to Desktop and survives panel changes",
      "fixed four columns and104–112px collapsed cards at all tested widths",
      "keyboard-accessible detail toggle preserves OS confirmation,auth,error and disconnect information",
      "saved-profile cards and popup-only forms",
      "modal Escape/focus restoration and no-save cancellation",
      "real persistence ACK blocks close and duplicate submission",
      "failed key save preserves draft and valid native-selected key survives edit",
      "ten-profile limit and confirmed/cancelled deletion",
      "long names/endpoints contained and last row reachable",
      "explicit SSH trust and credentials unchanged",
      "sidebar selection and clear retain two connections and one PTY without input injection",
      "active identity fields locked",
      "card opens existing workspace and mode is retained",
      "sidebar disconnect skips idle prompts and preserves the other live terminal",
      "automatic registration, search, keyboard context menu, duplicate, hide, restore and successful-use ordering",
      "one stable power button covers disconnect, cancel, failed sign-in, retry and saved sign-in",
      "held Enter does not submit sign-in and light-theme hover preserves on and off lamps",
      "fresh SSH generation, no duplicate authentication, PTY replay or input to a different server",
    ],
    limitation:
      "Current-host Electron and owned loopback SSH; native file picker replaced in test main. No supported-native-target or real Ubuntu acceptance claim.",
  };
  await fs.writeFile(
    join(pictures, "report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report));
} catch (error) {
  if (application) {
    const page = await application.firstWindow();
    await page
      .screenshot({ path: join(pictures, "failure.png") })
      .catch(() => {});
    console.error((await page.locator("body").innerText()).slice(-6000));
  }
  throw error;
} finally {
  if (application) {
    await application
      .evaluate(({ app }) => {
        app.__holdConnectSave = false;
        app.__releaseConnectSave?.();
      })
      .catch(() => {});
    await closeTestApplication(application);
  }
  if (fixture) await fixture.close();
  await fs.rm(base, { recursive: true, force: true });
  await fs.rm(env.SSHOS_RUNTIME_ROOT, { recursive: true, force: true });
}
