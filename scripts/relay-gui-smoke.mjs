import { _electron as electron, expect } from "@playwright/test";
import { strict as assert } from "node:assert";
import { randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import {
  root,
  localPath,
  runtimeEnvironment,
  closeTestApplication,
} from "./environment.mjs";
import { startSSHFixture } from "./fixtures/ssh-server.mjs";

const fixtureRoot = localPath("fixtures/relay-gui-" + randomUUID());
const env = runtimeEnvironment("relay-gui-" + randomUUID());
Object.assign(process.env, env);
const { default: executablePath } = await import("electron");
const servers = [];
let application;
let refuseReadBack = true;
try {
  const payload = randomBytes(512 * 1024 + 11);
  for (const label of ["A", "B"]) {
    const directory = join(fixtureRoot, label);
    await fs.mkdir(join(directory, "home/fixture/delivery"), {
      recursive: true,
    });
    await fs.mkdir(join(directory, "etc"));
    await fs.writeFile(
      join(directory, "etc/os-release"),
      'ID=ubuntu\nVERSION_ID="24.04"\n',
    );
    servers.push(
      await startSSHFixture(directory, {
        hardlink: true,
        denyRead(path) {
          if (label !== "B" || !refuseReadBack || !path.endsWith(".part"))
            return false;
          refuseReadBack = false;
          return true;
        },
      }),
    );
  }
  const sourcePath = join(fixtureRoot, "A/home/fixture/source.bin");
  const destinationPath = join(fixtureRoot, "B/home/fixture/delivery/copy.bin");
  const occupiedPath = join(
    fixtureRoot,
    "B/home/fixture/delivery/occupied.bin",
  );
  await fs.writeFile(sourcePath, payload);
  await fs.writeFile(occupiedPath, "preserve existing content");
  application = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${env.SSHOS_RUNTIME_ROOT}`, root],
    cwd: root,
    env,
    timeout: 20000,
  });
  const page = await application.firstWindow();
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1120, 760),
  );
  page.setDefaultTimeout(20000);
  await page
    .getByTestId("engine-state")
    .filter({ hasText: "Connection engine ready" })
    .waitFor();
  const ids = [];
  for (const [index, server] of servers.entries()) {
    ids.push(
      await page.evaluate(
        async ({ port, name }) => {
          const profile = await window.sshOS.profile.create({
            name,
            host: "127.0.0.1",
            port,
            username: "fixture",
            authentication: "password",
          });
          await window.sshOS.session.connect(profile.id, {
            password: "test-only",
            saveSecret: false,
          });
          const challenge = (await window.sshOS.session.list()).challenges.find(
            (row) => row.serverId === profile.id,
          );
          if (!challenge) throw Error("Fixture host key challenge missing");
          await window.sshOS.trust.approve(challenge.challengeId);
          return profile.id;
        },
        { port: server.port, name: index ? "Relay B" : "Relay A" },
      ),
    );
    await expect
      .poll(() =>
        page.evaluate(
          async (id) =>
            (await window.sshOS.session.list()).sessions.find(
              (row) => row.serverId === id,
            )?.sftp,
          ids[index],
        ),
      )
      .toBe("available");
  }
  const sidebar = page.getByRole("region", { name: "Server workspaces" });
  const cardA = sidebar.locator(`button[data-server-id="${ids[0]}"]`);
  const cardB = sidebar.locator(`button[data-server-id="${ids[1]}"]`);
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
  const origin = page.getByRole("listitem").filter({ hasText: "source.bin" });
  const dialog = page.getByRole("dialog", { name: "Copy to another server" });
  await origin.focus();
  await page.keyboard.press("Shift+F10");
  const menu=page.getByRole("menu",{name:"File operations"});
  const copyToServer=menu.getByRole("menuitem",{name:/Copy to another server/});
  await expect(copyToServer).toBeEnabled();
  const count=await menu.getByRole("menuitem").count();
  for(let i=0;i<count && !await copyToServer.evaluate(el=>el===document.activeElement);i++){
    await page.keyboard.press("ArrowDown");
  }
  await expect(copyToServer).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByRole("combobox", { name: "Destination server", exact: true }),
  ).toHaveValue("");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await origin.dragTo(page.locator(".sidebar .brand"));
  await expect(
    dialog.getByRole("combobox", { name: "Destination server", exact: true }),
  ).toHaveValue("");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await origin.dragTo(cardB);
  await expect(
    dialog
      .getByRole("combobox", { name: "Destination server", exact: true })
      .locator("option:checked"),
  ).toContainText("Relay B");
  await dialog.getByRole("button", { name: "Browse folders" }).click();
  await dialog.getByRole("button", { name: "delivery /", exact: true }).click();
  await expect(dialog.getByLabel("Destination folder · Absolute path")).toHaveValue(
    "/home/fixture/delivery",
  );
  await dialog.getByLabel("Destination filename").fill("occupied.bin");
  await dialog
    .getByRole("button", { name: "Preview copy", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText("An item with this name already exists.");
  await expect(
    dialog.getByRole("button", { name: "Start copy" }),
  ).toBeDisabled();
  await dialog.getByLabel("Destination filename").fill("copy.bin");
  await dialog
    .getByRole("button", { name: "Preview copy", exact: true })
    .click();
  await expect(dialog.getByText("Minimum local space required")).toBeVisible();
  assert.equal(
    await dialog.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return (
        bounds.left >= 0 &&
        bounds.right <= window.innerWidth &&
        element.scrollWidth <= element.clientWidth + 1
      );
    }),
    true,
  );
  await expect(
    dialog.getByText("/home/fixture/source.bin", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByText("/home/fixture/delivery/copy.bin", { exact: true }),
  ).toBeVisible();
  assert.equal(servers[0].metrics.readBytes, 0);
  assert.equal(servers[1].metrics.writes, 0);
  await expect(dialog.getByRole("button", { name: "Start copy" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Start copy" }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "All tasks" }).click();
  const record = page.getByRole("article", { name: "Server-to-server copy" });
  await expect(record).toHaveCount(1);
  await expect(record.locator(".task-phase")).toHaveText("Failed", {
    timeout: 45000,
  });
  const shelf = page.getByRole("complementary", { name: "Transfer status" });
  await expect(shelf).toContainText(/Failed\/stopped 1 · Needs review 1/);
  await expect(record.getByRole("status")).toContainText("Destination server");
  await expect(record.getByText(/Local working path/)).toContainText(
    payload.length.toLocaleString("en-US"),
  );
  await expect(
    record.getByRole("button", { name: "Clean up local staging file" }),
  ).toBeVisible();
  await assert.rejects(fs.stat(destinationPath), { code: "ENOENT" });
  const sourceRead = servers[0].metrics.readBytes;
  // Act as the server operator, reviewing the task-owned remnant before acknowledging it.
  const receipt = await page.evaluate(
    async () => (await window.sshOS.relay.list())[0],
  );
  assert.match(
    receipt.remoteTempPath,
    /^\/home\/fixture\/delivery\/\.sshos-[0-9a-f-]{36}\.part$/,
  );
  const remnant = join(fixtureRoot, "B", receipt.remoteTempPath);
  assert.deepEqual(await fs.readFile(remnant), payload);
  await fs.unlink(remnant);
  await record.getByRole("button", { name: "Inspect destination" }).click();
  await expect(record.getByText(/Destination at time of inspection/)).toContainText(
    "File absent",
  );
  await record.getByRole("button", { name: "Acknowledge and close record" }).click();
  await page
    .getByRole("dialog", { name: "Confirm copy action" })
    .getByRole("button", { name: "Mark as reviewed" })
    .click();
  await record.getByRole("button", { name: "Preview resend" }).click();
  await dialog
    .getByRole("button", { name: "Preview copy", exact: true })
    .click();
  await expect(
    dialog.getByText("Reuse the verified staging file."),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Start copy" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(record.locator(".task-phase")).toHaveText("Copy complete", {
    timeout: 45000,
  });
  await expect(shelf).toContainText(/Failed\/stopped 0 · Needs review 0/);
  await record.getByRole("button", { name: "Inspect destination" }).click();
  await expect(record.getByRole("status")).toContainText("File exists");
  await expect(record).toHaveCount(1);
  assert.equal(servers[0].metrics.readBytes, sourceRead);
  assert.deepEqual(await fs.readFile(sourcePath), payload);
  assert.deepEqual(await fs.readFile(destinationPath), payload);
  assert.equal(
    await fs.readFile(occupiedPath, "utf8"),
    "preserve existing content",
  );
  console.log(
    "Relay GUI passed: keyboard, bow and B-card drops, bounded desktop layout, conflict, preflight, retained-stage B retry, single parent and destination inspection.",
  );
} finally {
  if (application) await closeTestApplication(application);
  for (const server of servers) await server.close();
  await fs.rm(fixtureRoot, { recursive: true, force: true });
  await fs.rm(env.SSHOS_RUNTIME_ROOT, { recursive: true, force: true });
}
