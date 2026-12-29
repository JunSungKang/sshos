import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { closeTestApplication, localPath, root, runtimeEnvironment } from "./environment.mjs";
import { startSSHFixture } from "./fixtures/ssh-server.mjs";

const run = "transfer-shelf-" + randomUUID();
const directory = localPath("fixtures/" + run);
const env = runtimeEnvironment(run);
Object.assign(process.env, env);
const { default: executablePath } = await import("electron");
const servers = [];
const payload = Buffer.alloc(2 * 1024 ** 2, 0x71);
const writes = Promise.withResolvers();
let application;
const origin = "Source 자료 ".repeat(8) + "보고서.bin";
const upload = "공백있는Name ".repeat(8) + "Upload.bin";
const viewer = "긴 제목의 문자 Document ".repeat(7) + "기록.txt";
const destination = "자료실 " + "프로젝트결과".repeat(7);
const evidence = localPath("evidence/2026-12-desktop-polish");

async function connect(page, name, port) {
  const id = await page.evaluate(async ({ name, port }) => {
    const profile = await window.sshOS.profile.create({
      name, host: "127.0.0.1", port, username: "fixture", authentication: "password",
    });
    await window.sshOS.session.connect(profile.id, { password: "test-only", saveSecret: false });
    const { challenges } = await window.sshOS.session.list();
    const challenge = challenges.find(row => row.serverId === profile.id);
    if (!challenge) throw new Error("Missing fixture host key challenge");
    await window.sshOS.trust.approve(challenge.challengeId);
    return profile.id;
  }, { name, port });
  await expect.poll(() => page.evaluate(async id =>
    (await window.sshOS.session.list()).sessions.find(row => row.serverId === id)?.sftp, id),
  ).toBe("available");
  return page.locator(`.sidebar button[data-server-id="${id}"]`);
}

try {
  for (const name of ["A", "B"]) {
    const host = join(directory, name);
    await fs.mkdir(join(host, "etc"), { recursive: true });
    await fs.mkdir(join(host, "home/fixture", destination), { recursive: true });
    await fs.writeFile(join(host, "etc/os-release"), 'ID=ubuntu\nVERSION_ID="24.04"\n');
    servers.push(await startSSHFixture(host, {
      hardlink: true,
      beforeWrite: ({ offset }) => offset >= payload.length / 2 ? writes.promise : undefined,
    }));
  }
  const home = join(directory, "A/home/fixture");
  const uploadPath = join(directory, upload);
  await fs.writeFile(join(home, origin), payload);
  await fs.writeFile(join(home, viewer), "Transfer 검사용 Document");
  await fs.writeFile(uploadPath, payload);
  application = await electron.launch({
    executablePath, args: [`--user-data-dir=${env.SSHOS_RUNTIME_ROOT}`, root], cwd: root, env,
  });
  const page = await application.firstWindow();
  page.setDefaultTimeout(20000);
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1120, 760));
  await page.getByTestId("engine-state").filter({ hasText: "Connection engine ready" }).waitFor();
  const cardA = await connect(page, "개발 서버", servers[0].port);
  const cardB = await connect(page, "자료 서버", servers[1].port);
  // Registration produces a row before SSH is ready. Wait for both
  // actual power lights and the final recency order before starting the drag.
  for (const card of [cardA, cardB]) {
    await expect(card.locator("..").locator(".workspace-power")).toHaveAttribute("data-power", "on");
  }
  await expect(page.locator(".sidebar .server-workspace").first()).toHaveAttribute(
    "data-server-id", await cardB.getAttribute("data-server-id"),
  );
  await cardA.click();
  await expect(cardA).toHaveAttribute("aria-pressed", "true");

  const desktop = page.locator(".desktop-home:visible");
  await desktop.getByRole("listitem").filter({ hasText: origin }).dragTo(cardB);
  const preview = page.getByRole("dialog", { name: "Copy to another server" });
  await preview.getByLabel("Destination folder · Absolute path").fill("/home/fixture/" + destination);
  await preview.getByRole("button", { name: "Preview copy", exact: true }).click();
  await preview.getByRole("button", { name: "Start copy" }).click();
  const shelf = page.getByRole("complementary", { name: "Transfer status" });
  await expect(shelf.getByRole("progressbar", { name: "Uploading to destination" })).toHaveAttribute("aria-valuetext", /50%/);
  await desktop.getByRole("listitem").filter({ hasText: viewer }).dblclick();
  const taskbar = page.locator(".taskbar");
  const viewerButton = taskbar.getByTitle(viewer, { exact: true });
  await expect(viewerButton).toBeVisible();

  await page.getByRole("button", { name: "sFTP", exact: true }).click();
  const explorer = page.getByRole("region", { name: "Files · 개발 서버", exact: true });
  await explorer.getByRole("listitem").filter({ hasText: viewer }).waitFor();
  await application.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, uploadPath);
  await explorer.getByRole("button", { name: "Upload", exact: true }).click();
  await page.getByRole("dialog", { name: "Confirm file transfer" })
    .getByRole("button", { name: "Transfer 1 valid item · Skip 0" }).click();
  await expect(shelf.getByRole("progressbar", { name: "Transferring", exact: true })).toHaveAttribute("aria-valuetext", /50%/);
  await expect(shelf.locator(".transfer-percent")).toHaveText(["50%", "50%"]);
  await expect(shelf.locator(".transfer-progress").first()).toHaveAttribute("title", /1,048,576 \/ 2,097,152 B/);
  await expect(shelf.locator(".shelf-task > strong").first()).toHaveAttribute("title", new RegExp(destination));
  assert.ok(await viewerButton.evaluate(button => {
    const rect = button.getBoundingClientRect();
    const strip = button.closest("footer").getBoundingClientRect();
    return button.scrollWidth > button.clientWidth && rect.top >= strip.top && rect.bottom <= strip.bottom;
  }));
  const geometry = await shelf.evaluate(root => {
    const bounds = root.getBoundingClientRect();
    return [...root.querySelectorAll(".transfer-phase, .transfer-percent, progress, button")].map(node => {
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return {
        item: node.tagName, width: box.width, height: box.height, inside:
          box.top >= bounds.top && box.bottom <= Math.min(bounds.bottom, innerHeight) &&
          box.left >= bounds.left && box.right <= Math.min(bounds.right, innerWidth),
        visible: hit === node || node.contains(hit),
      };
    });
  });
  for (const item of geometry) assert.ok(item.inside && item.visible && item.width > 0 && item.height > 0, JSON.stringify(item));
  assert.equal(await shelf.locator(".shelf-task > strong").evaluateAll(nodes =>
    nodes.every(node => node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow === "ellipsis")), true);
  await page.screenshot({ path: join(evidence, "after-sftp.png") });
  await shelf.getByRole("button", { name: "All tasks" }).click();
  const tasks = page.getByRole("region", { name: "Tasks", exact: true });
  await expect(tasks.getByText("/home/fixture/" + destination + "/" + origin, { exact: true })).toBeVisible();
  await expect(tasks.locator("article").filter({ hasText: upload })).toContainText("1,048,576 / 2,097,152 B");
  writes.resolve();
  await expect(shelf.getByText("No active transfers")).toBeVisible({ timeout: 30000 });
  assert.deepEqual(await fs.readFile(join(directory, "B/home/fixture", destination, origin)), payload);
  assert.deepEqual(await fs.readFile(join(home, upload)), payload);
  console.log("Transfer shelf passed at 1120×760 with concurrent SFTP upload and server copy, a long open filename, visible progress controls and full task details.");
} finally {
  writes.resolve();
  if (application) await closeTestApplication(application);
  for (const server of servers) await server.close();
  await fs.rm(directory, { recursive: true, force: true });
  await fs.rm(env.SSHOS_RUNTIME_ROOT, { recursive: true, force: true });
}
