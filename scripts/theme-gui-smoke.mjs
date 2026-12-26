import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { themes, contrastRatio } from "../dist/shared/themes.js";
import {
  root,
  localPath,
  runtimeEnvironment,
  closeTestApplication,
} from "./environment.mjs";
import { startSSHFixture } from "./fixtures/ssh-server.mjs";

const base = localPath(`fixtures/themes-${randomUUID()}`),
  env = runtimeEnvironment(`themes-${randomUUID()}`),
  pictures = localPath("evidence/theme-identities");
Object.assign(process.env, env);
const { default: executablePath } = await import("electron");
let application, fixture;
const inputs = [],
  observations = [];
const rgb = (color) =>
  `rgb(${[1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16)).join(", ")})`;
const launch = async () => {
  application = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${env.SSHOS_RUNTIME_ROOT}`, root],
    cwd: root,
    env,
    timeout: 15000,
  });
  const page = await application.firstWindow();
  page.setDefaultTimeout(15000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page
    .getByTestId("engine-state")
    .filter({ hasText: "Connection engine ready" })
    .waitFor();
  return page;
};
try {
  await fs.mkdir(join(base, "etc"), { recursive: true });
  await fs.writeFile(
    join(base, "etc/os-release"),
    "ID=ubuntu\nVERSION_ID=24.04\n",
  );
  await fs.mkdir(join(base, "home/fixture/projects"), { recursive: true });
  const longName = "wide-folder-name-".repeat(13);
  await fs.mkdir(join(base, "home/fixture", longName));
  for (let index = 0; index < 300; index++)
    await fs.writeFile(
      join(base, `home/fixture/item-${String(index).padStart(3, "0")}.txt`),
      "fixture",
    );
  for (let index = 0; index < 50; index++)
    await fs.writeFile(
      join(
        base,
        `home/fixture/projects/nested-${String(index).padStart(2, "0")}.txt`,
      ),
      "fixture",
    );
  fixture = await startSSHFixture(base, {
    exec: ({ command, accept, reject }) => {
      if (command.includes("getent passwd")) {
        const c = accept();
        c.write("1000\nfixture:x:1000:1000::/home/fixture:/bin/bash\n");
        c.exit(0);
        c.end();
      } else if (command === "/bin/true") {
        const c = accept();
        c.exit(0);
        c.end();
      } else reject();
    },
    shell: ({ accept }) => {
      const channel = accept();
      channel.write("appearance fixture\r\n$ ");
      channel.on("data", (bytes) => {
        inputs.push(Buffer.from(bytes));
        channel.write(bytes);
      });
    },
  });
  let page = await launch();
  await page.setViewportSize({ width: 1120, height: 760 });
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  const register = page.getByRole("button", { name: "Add server", exact: true });
  await register.scrollIntoViewIfNeeded();
  await expect(register).toBeInViewport({ ratio: 1 });
  await register.click();
  await expect(
    page.getByRole("dialog", { name: "Add server", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Save server", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    page.getByRole("button", { name: "Save server", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: join(pictures, "minimum-connect.png") });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Desktop", exact: true }).click();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.evaluate(async (port) => {
    const profile = await window.sshOS.profile.create({
      name: "Appearance fixture",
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
  await home.getByRole("button",{name:"▦ Icons",exact:true}).click();
  await expect(home.locator(".desktop-entry").first()).toBeVisible();
  const boxes = await home.locator(".desktop-entry").evaluateAll((nodes) =>
    nodes.slice(0, 2).map((node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x, width: rect.width };
    }),
  );
  assert.ok(Math.abs(boxes[1].x - boxes[0].x - boxes[0].width - 8 * 0.9) < 1);
  const iconsPerRow = () => home.locator(".desktop-entry").evaluateAll((nodes) => {
    const top = nodes[0].getBoundingClientRect().top;
    return nodes.filter(node => Math.abs(node.getBoundingClientRect().top - top) < 1).length;
  });
  const wideColumns = await iconsPerRow();
  // The native minimum outer height includes the title bar.
  await page.setViewportSize({ width: 1120, height: 736 });
  await expect(page.locator(".desktop-statusbar")).toBeInViewport({ratio: 1});
  assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight));
  const cells = home.locator(".office-viewport");
  await cells.focus();
  await page.keyboard.press("End");
  await expect(cells.locator('[title="item-299.txt"]')).toBeFocused();
  await page.keyboard.press("Home");
  await expect(cells.locator("[data-file-index='0']")).toBeFocused();
  await home.locator(`.office-item[title="${longName}"]`).dblclick();
  const heading = home.locator(".office-title h2");
  await expect(heading).toHaveAttribute("title", "/home/fixture/" + longName);
  assert.ok(await heading.evaluate((node) => node.scrollWidth > node.clientWidth &&
    node.clientHeight <= Math.ceil(parseFloat(getComputedStyle(node).lineHeight))));
  await home.getByRole("button", {name:"Back", exact:true}).click();
  await expect(home.locator(".desktop-entry").first()).toBeVisible();
  await page.setViewportSize({ width: 1120, height: 1000 });
  await expect.poll(iconsPerRow).toBeLessThan(wideColumns);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect.poll(iconsPerRow).toBe(wideColumns);
  await home.locator(".file-rows").evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect(home.getByText("item-299.txt", { exact: true })).toBeVisible();
  await home.locator(".file-rows").evaluate((node) => {
    node.scrollTop = 0;
  });
  await home
    .locator(".desktop-entry")
    .filter({ hasText: "projects" })
    .click({button:"right"});
  await page.getByRole("menuitem", {name:"Open in new window"}).click();
  const explorer = page.getByRole("region", {
    name: "Files · Appearance fixture",
    exact: true,
  });
  await expect(
    explorer.getByText("nested-00.txt", { exact: true }),
  ).toBeVisible();
  await explorer.getByRole("button", {name:"☷ List", exact:true}).click();
  assert.ok(Math.abs((await explorer.locator(".file-row").first().boundingBox()).height - 34 * 0.9) < 1);
  await explorer.locator(".file-row").first().click();
  await page.getByRole("button", { name: "Console", exact: true }).click();
  await expect(
    page
      .locator(".console-workspace:visible")
      .getByText("Input enabled", { exact: true }),
  ).toBeVisible();
  const terminalId = await page
    .locator(".console-workspace:visible")
    .getAttribute("data-terminal-window-id");
  assert.ok(terminalId);
  await page
    .locator(".console-workspace:visible .xterm-helper-textarea")
    .focus();
  await page.keyboard.type("before-theme");
  await expect
    .poll(() => Buffer.concat(inputs).toString())
    .toBe("before-theme");
  const sent = Buffer.concat(inputs).toString();
  assert.equal(fixture.metrics.shells, 1);
  for (const theme of themes) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const select = page.getByLabel("Theme", { exact: true });
    await expect(select.locator("option")).toHaveCount(themes.length);
    await select.selectOption(theme.id);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme.id);
    await expect(page.locator("html")).toHaveAttribute(
      "data-color-mode",
      theme.scheme,
    );
    assert.equal(
      (await page.evaluate(() => window.sshOS.settings.get())).theme,
      theme.id,
    );
    assert.equal(
      await page
        .locator(".desktop")
        .evaluate((node) => getComputedStyle(node).backgroundColor),
      rgb(theme.colors.background),
    );
    const tabColors = await page
      .locator(
        ".console-workspace:visible .console-tab[data-active=true] .console-tab-close",
      )
      .evaluate((node) => ({
        text: getComputedStyle(node).color,
        background: getComputedStyle(node.parentElement).backgroundColor,
      }));
    const hex = (value) =>
      "#" +
      value
        .match(/\d+/g)
        .slice(0, 3)
        .map((x) => Number(x).toString(16).padStart(2, "0"))
        .join("");
    assert.ok(
      contrastRatio(hex(tabColors.text), hex(tabColors.background)) >= 4.5,
    );
    await page.screenshot({ path: join(pictures, `${theme.id}-settings.png`) });
    const wallpaper = await page
      .locator(".desktop")
      .evaluate((node) => getComputedStyle(node).backgroundImage);
    assert.ok(wallpaper.includes(`/assets/${theme.id}-`));
    assert.equal(
      await page
        .locator(".theme-preview-scene")
        .evaluate((node) => getComputedStyle(node).backgroundImage),
      wallpaper,
    );
    assert.equal(
      await page.evaluate(async (image) => {
        const source = new Image();
        source.src = image.slice(5, -2);
        try {
          await source.decode();
          return source.naturalWidth === 1600 && source.naturalHeight === 1000;
        } catch {
          return false;
        }
      }, wallpaper),
      true,
    );
    await page.getByRole("button", { name: "Close Settings", exact: true }).click();
    await expect
      .poll(() =>
        page
          .locator(".console-workspace:visible .xterm-scrollable-element")
          .evaluate((node) => getComputedStyle(node).backgroundColor),
      )
      .toBe(rgb(theme.colors.background));
    assert.equal(fixture.metrics.shells, 1);
    assert.equal(Buffer.concat(inputs).toString(), sent);
    await expect(page.locator(".console-workspace:visible")).toHaveAttribute(
      "data-terminal-window-id",
      terminalId,
    );
    await page.getByRole("button", { name: "Desktop", exact: true }).click();
    const selected = home.locator(".desktop-entry.selected").first();
    assert.equal(
      await selected.evaluate((node) => getComputedStyle(node).backgroundColor),
      rgb(theme.colors.selected),
    );
    assert.deepEqual(
      await selected
        .locator("b")
        .evaluate((node) => ({
          background: getComputedStyle(node).backgroundColor,
          color: getComputedStyle(node).color,
        })),
      { background: "rgba(0, 0, 0, 0)", color: rgb(theme.colors.accentText) },
    );
    await page.screenshot({ path: join(pictures, `${theme.id}-desktop.png`) });
    await page.getByRole("button", { name: "Console", exact: true }).click();
    observations.push({
      theme: theme.id,
      appBackground: "pass",
      terminalBackground: "pass",
      sameTerminal: true,
    });
    console.log(`Verified theme: ${theme.id}`);
    // Keep visual comparison human-paced and within the production IPC budget.
    await page.waitForTimeout(700);
  }
  await page.getByRole("button", { name: "Start new display", exact: true }).click();
  await expect(
    page
      .locator(".console-workspace:visible")
      .getByText("Input enabled", { exact: true }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".console-workspace:visible .xterm-scrollable-element")
        .evaluate((node) => getComputedStyle(node).backgroundColor),
    )
    .toBe(rgb(themes.at(-1).colors.background));
  assert.equal(fixture.metrics.shells, 1);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Theme", { exact: true }).selectOption("ubuntu");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "ubuntu");
  const slider = page.getByRole("slider", {name:"Desktop display scale"});
  await slider.press("End");
  await expect.poll(() => page.evaluate(async () =>
    (await window.sshOS.settings.get()).desktopScale)).toBe(150);
  await page.getByRole("button", { name: "Close Settings", exact: true }).click();
  await page.setViewportSize({ width: 1120, height: 736 });
  await page.getByRole("button", {name:"Desktop", exact:true}).click();
  await page.getByRole("button", {name:"sFTP", exact:true}).click();
  const compact = page.locator(".navigation-window:visible .file-explorer");
  const treeToggle = compact.getByRole("button", {name:"Show folder tree"});
  await compact.locator(".office-title h2").click();
  await treeToggle.click();
  await compact.locator(".office-tree button").first().focus();
  await page.keyboard.press("Escape");
  await expect(treeToggle).toBeFocused();
  await expect(treeToggle).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ControlOrMeta+f");
  await expect(compact.getByRole("searchbox")).toBeFocused();
  await treeToggle.focus();
  await page.keyboard.press("Escape");
  await expect(compact).toHaveCount(0);
  await page.getByRole("button", {name:"Console",exact:true}).click();
  await page.setViewportSize({ width: 1600, height: 1000 });
  const railToggle = page.getByRole("button", {name:"Collapse sidebar"});
  await railToggle.focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", {name:"Expand sidebar"})).toBeFocused();
  await page.reload();
  await page
    .getByTestId("engine-state")
    .filter({ hasText: "Connection engine ready" })
    .waitFor();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "ubuntu");
  await expect(
    page
      .locator(".console-workspace:visible")
      .getByText("Input enabled", { exact: true }),
  ).toBeVisible();
  assert.equal(fixture.metrics.shells, 1);
  await closeTestApplication(application);
  application = null;
  page = await launch();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "ubuntu");
  await expect(page.locator(".sidebar-divider")).toHaveAttribute("aria-expanded","false");
  await page.getByRole("button", {name:"Expand sidebar"}).press("Enter");
  await expect(page.locator(".sidebar-divider")).toHaveAttribute("aria-expanded","true");
  assert.equal((await page.evaluate(() => window.sshOS.settings.get())).desktopScale, 150);
  assert.equal(fixture.metrics.shells, 1);
  assert.ok(
    !(await page.evaluate(() => window.sshOS.session.list())).sessions.some(
      (row) => row.status === "connected",
    ),
  );
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Theme", { exact: true })).toHaveValue("ubuntu");
  for (const id of ["dragonball", "doraemon", "league", "untrusted-theme"]) {
    const rejected = await page.evaluate(async (id) => {
      try {
        await window.sshOS.settings.setTheme(id);
        return false;
      } catch {
        return true;
      }
    }, id);
    assert.equal(rejected, true);
  }
  await application.evaluate(() => {
    const fs = process.getBuiltinModule("node:fs/promises"),
      path = process.getBuiltinModule("node:path"),
      native = fs.rename;
    fs.rename = async (source, destination) => {
      if (path.basename(destination) === "state.json")
        throw Object.assign(new Error("fixture write failure"), {
          code: "EIO",
        });
      return native(source, destination);
    };
  });
  await page.getByLabel("Theme", { exact: true }).selectOption("sky");
  await expect(page.locator(".error-panel")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "ubuntu");
  assert.equal(
    (await page.evaluate(() => window.sshOS.settings.get())).theme,
    "ubuntu",
  );
  const report = {
    status: "pass",
    themes: observations,
    checks: [
      "minimum-size registration remains reachable",
      "scaled desktop cells leave a visible gap between targets",
      "width-only resize reflows desktop cells",
      "virtual desktop scroll reaches final entry",
      "34 logical pixel explorer rows use Desktop scaling",
      "all17 distinct wallpapers and previews render; palettes apply to retained xterm",
      "no input injection or PTY recreation",
      "renderer reload and full app restart preserve theme",
      "restart does not reconnect SSH",
      "retired and unknown IDs rejected",
      "failed JSON write preserves acknowledged theme",
    ],
    limitation:
      "Current-host Electron/loopback fixture; no native target accessibility, IME, scaling or real OpenSSH acceptance.",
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
  }
  throw error;
} finally {
  if (application) await closeTestApplication(application);
  if (fixture) await fixture.close();
  await fs.rm(base, { recursive: true, force: true });
  await fs.rm(env.SSHOS_RUNTIME_ROOT, { recursive: true, force: true });
}
