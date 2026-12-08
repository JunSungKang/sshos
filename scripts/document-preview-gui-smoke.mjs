import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import * as XLSX from "xlsx";
import {
  root,
  localPath,
  runtimeEnvironment,
  closeTestApplication,
} from "./environment.mjs";
import { startSSHFixture } from "./fixtures/ssh-server.mjs";

// Two pages with distinct painted colors. A correct xref avoids PDF.js repair mode.
function pdfDocument() {
  const stream = (color) => {
    const content = color + " rg 0 0 128 128 re f\n";
    return (
      "<< /Length " + content.length + " >>\nstream\n" + content + "endstream"
    );
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
    ...[5, 6].map(
      (n) =>
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 128 128] /Resources << >> /Contents " +
        n +
        " 0 R >>",
    ),
    stream("0 1 0"),
    stream("0 0 1"),
  ];
  return buildPdf(objects);
}

function koreanTextPDF() {
  // The two KS X 1001 codes are 가 and 각. This file has no embedded ToUnicode
  // map. PDF.js must consult both KSC-EUC-H and Adobe-Korea1-UCS2 locally.
  const paint = "BT /F1 32 Tf 8 34 Td <B0A1B0A2> Tj ET\n";
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 96 96] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Length " + paint.length + " >>\nstream\n" + paint + "endstream",
    "<< /Type /Font /Subtype /Type0 /BaseFont /HYSMyeongJo-Medium /Encoding /KSC-EUC-H /DescendantFonts [6 0 R] >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYSMyeongJo-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 0 >> /FontDescriptor 7 0 R >>",
    "<< /Type /FontDescriptor /FontName /HYSMyeongJo-Medium /Flags 6 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>",
  ]);
}

function buildPdf(objects) {
  let source = "%PDF-1.4\n";
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(source.length);
    source += i + 1 + " 0 obj\n" + object + "\nendobj\n";
  }
  const xref = source.length;
  source += "xref\n0 " + offsets.length + "\n0000000000 65535 f \n";
  for (const offset of offsets.slice(1))
    source += String(offset).padStart(10, "0") + " 00000 n \n";
  return Buffer.from(
    source +
      "trailer\n<< /Size " +
      offsets.length +
      " /Root 1 0 R >>\nstartxref\n" +
      xref +
      "\n%%EOF\n",
  );
}

function tarFile(path, bytes) {
  const header = Buffer.alloc(512);
  header.write(path, 0, 100);
  header.write(bytes.length.toString(8).padStart(11, "0"), 124);
  header.fill(32, 148, 156);
  header[156] = 48;
  header.write("ustar", 257);
  header.write(
    header
      .reduce((sum, n) => sum + n, 0)
      .toString(8)
      .padStart(6, "0") + "\0 ",
    148,
  );
  return Buffer.concat([
    header,
    bytes,
    Buffer.alloc((512 - (bytes.length % 512)) % 512),
  ]);
}
function bitmap() {
  const file = Buffer.alloc(70);
  file.write("BM");
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(54, 10);
  file.writeUInt32LE(40, 14);
  file.writeInt32LE(2, 18);
  file.writeInt32LE(2, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(24, 28);
  file.fill(230, 54);
  return file;
}
function icon() {
  const b = Buffer.alloc(22 + 40 + 4 + 4);
  b.writeUInt16LE(1, 2);
  b.writeUInt16LE(1, 4);
  b[6] = 1;
  b[7] = 1;
  b.writeUInt16LE(1, 10);
  b.writeUInt16LE(32, 12);
  b.writeUInt32LE(48, 14);
  b.writeUInt32LE(22, 18);
  b.writeUInt32LE(40, 22);
  b.writeInt32LE(1, 26);
  b.writeInt32LE(2, 30);
  b.writeUInt16LE(1, 34);
  b.writeUInt16LE(32, 36);
  b.fill(255, 62, 66);
  return b;
}
const base = localPath("fixtures/document-preview-" + randomUUID()),
  remote = join(base, "home/fixture"),
  env = runtimeEnvironment("document-preview-" + randomUUID());
Object.assign(process.env, env);
const { default: executablePath } = await import("electron");
let app, fixture;
try {
  await fs.mkdir(remote, { recursive: true });
  await fs.mkdir(join(base, "etc"));
  await fs.writeFile(
    join(base, "etc/os-release"),
    "ID=ubuntu\nVERSION_ID=24.04\n",
  );
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["실제 합계", 7],
    [null, 5],
  ]);
  sheet.B3 = { t: "n", v: 12, f: "SUM(B1:B2)" };
  sheet["!ref"] = "A1:B3";
  XLSX.utils.book_append_sheet(book, sheet, "합계");
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([["분기 실적"]]),
    "Details",
  );
  for (const [filename, bookType] of [
    ["office.xlsx", "xlsx"],
    ["legacy.xls", "biff8"],
  ])
    await fs.writeFile(
      join(remote, filename),
      XLSX.write(book, { type: "buffer", bookType, compression: true }),
    );
  const gif = Buffer.from(
    "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
    "base64",
  );
  await fs.writeFile(join(remote, "report.pdf"), pdfDocument());
  const swappedPDF = join(remote, "replacement.pdf");
  await fs.writeFile(swappedPDF, pdfDocument());
  const fixedTime = new Date("2024-04-01T02:03:04Z");
  await fs.utimes(swappedPDF, fixedTime, fixedTime);
  await fs.writeFile(join(remote, "korean.pdf"), koreanTextPDF());
  await fs.writeFile(join(remote, "pixel.gif"), gif);
  await fs.writeFile(join(remote, "bitmap.bmp"), bitmap());
  await fs.writeFile(join(remote, "app.ico"), icon());
  await fs.writeFile(
    join(remote, "drawing.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="18"><rect width="12" height="18" fill="red"/></svg>',
  );
  // Two red pixels squared, encoded once from an original generated canvas.
  await fs.writeFile(
    join(remote, "photo.avif"),
    Buffer.from(
      "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUEAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAJwAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAgAAAAIAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBIAAAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAL21kYXQSAAoHOAA2kBDQaTIaE8JjJoAA8IAAAABIWRQ/+8R2mLamU2DsFrA=",
      "base64",
    ),
  );
  await fs.writeFile(
    join(remote, "lengthy.pdf"),
    Buffer.concat([pdfDocument(), Buffer.alloc(12 * 1024 * 1024, 32)]),
  );
  await fs.writeFile(
    join(remote, "bundle.tar.gz"),
    gzipSync(
      Buffer.concat([
        tarFile("docs/note.txt", Buffer.from("Archive contents의 실제 Text")),
        tarFile("docs/pixel.gif", gif),
        Buffer.alloc(1024),
      ]),
    ),
  );
  const changedArchive = join(remote, "changing.tar.gz");
  const archiveWith = (text) =>
    gzipSync(
      Buffer.concat([
        tarFile("member.txt", Buffer.from(text)),
        Buffer.alloc(1024),
      ]),
      { level: 0 },
    );
  const originalArchive = archiveWith("original"),
    replacementArchive = archiveWith("replaced");
  assert.equal(originalArchive.length, replacementArchive.length);
  await fs.writeFile(changedArchive, originalArchive);
  await fs.utimes(changedArchive, 1700000000, 1700000000);
  // First byte of the 3-byte UTF-8 character lands at the end of the first page.
  await fs.writeFile(
    join(remote, "events.log"),
    Buffer.concat([
      Buffer.from(("A".repeat(1023) + "\n").repeat(255) + "A".repeat(1023)),
      Buffer.from("끝.Next page"),
    ]),
  );
  const { ARCHIVE_PROBE_COMMAND } = createRequire(import.meta.url)(
    "../dist/worker/remote-files/archive-extraction.js",
  );
  fixture = await startSSHFixture(base, {
    exec: ({ command, accept, reject }) => {
      if (command !== ARCHIVE_PROBE_COMMAND) return reject();
      const stream = accept();
      stream.exit(0);
      stream.end();
    },
  });
  app = await electron.launch({
    executablePath,
    args: ["--user-data-dir=" + env.SSHOS_RUNTIME_ROOT, root],
    cwd: root,
    env,
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error("renderer:", msg.text());
  });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1500, 960),
  );
  await page
    .getByTestId("engine-state")
    .filter({ hasText: "Connection engine ready" })
    .waitFor();
  await page.evaluate(async (port) => {
    const profile = await window.sshOS.profile.create({
      name: "Preview QA",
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
  const open = async (name) => {
    await home.getByRole("listitem").filter({ hasText: name }).dblclick();
  };
  const pane = page.getByRole("region", { name: "File preview", exact: true });
  const relist = () =>
    page.evaluate(async () => {
      const home = (await window.sshOS.desktop.getWindowSnapshot()).find(
        (row) => row.kind === "home",
      );
      await window.sshOS.file.atPath(home.windowId, "/home/fixture");
    });
  const close = async () => {
    await pane.getByRole("button", { name: "Go to folder", exact: true }).click();
    await expect(pane).toHaveCount(0);
  };
  for (const name of ["office.xlsx", "legacy.xls"]) {
    await open(name);
    const table = pane.getByRole("table", { name: "합계" });
    await expect(
      table.getByRole("button", { name: "A1 실제 합계" }),
    ).toBeVisible({ timeout: 15000 });
    if (name.endsWith("xlsx")) {
      await table.getByRole("button", { name: "B3 12" }).click();
      await expect(pane.locator(".formula-bar output")).toHaveText(
        "=SUM(B1:B2)",
      );
      await table.getByRole("button", { name: "B3 12" }).press("ArrowUp");
      await expect(table.getByRole("button", { name: "B2 5" })).toBeFocused();
      await page.screenshot({
        path: join(localPath("evidence"), "desktop-office-workbook.png"),
      });
    }
    await pane.getByRole("button", { name: "Details", exact: true }).click();
    await expect(pane.getByRole("table", { name: "Details" })).toContainText(
      "분기 실적",
    );
    await close();
  }
  await open("report.pdf");
  const pdf = pane.locator(".pdf-view");
  async function pixelColor() {
    const c = pdf.locator("canvas");
    if (!(await c.count())) return [];
    return c.evaluate((canvas) =>
      Array.from(
        canvas
          .getContext("2d")
          .getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data,
      ),
    );
  }
  await expect.poll(pixelColor, { timeout: 15000 }).toEqual([0, 255, 0, 255]);
  await pdf.getByRole("button", { name: "Next page" }).click();
  await expect.poll(pixelColor).toEqual([0, 0, 255, 255]);
  await relist();
  const downloads = join(env.SSHOS_RUNTIME_ROOT, "selected-downloads");
  await fs.mkdir(downloads);
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, downloads);
  await pane.getByRole("button", { name: "Download to this computer" }).click();
  const download = page.getByRole("dialog", { name: "Confirm file transfer" });
  await expect(
    download.getByRole("button", { name: /Transfer 1 valid item/ }),
  ).toBeEnabled();
  await download.getByRole("button", { name: "Cancel all" }).click();
  await close();
  await home.getByRole("button", { name: "Refresh", exact: true }).click();
  await open("replacement.pdf");
  await expect.poll(pixelColor).toEqual([0, 255, 0, 255]);
  const beforeSwap = await fs.stat(swappedPDF);
  const newBytes = Buffer.from(pdfDocument());
  const color = newBytes.indexOf("0 1 0 rg");
  assert.ok(color >= 0);
  newBytes.write("1 0 0 rg", color);
  const stagedPDF = join(remote, "staged.pdf");
  await fs.writeFile(stagedPDF, newBytes);
  await fs.utimes(stagedPDF, fixedTime, fixedTime);
  await fs.rename(stagedPDF, swappedPDF);
  const replacement = await fs.stat(swappedPDF);
  assert.equal(replacement.size, beforeSwap.size);
  assert.equal(replacement.mtimeMs, beforeSwap.mtimeMs);
  assert.notEqual(replacement.ino, beforeSwap.ino);
  await pane.getByRole("button", { name: "Download to this computer" }).click();
  await expect(
    pane.getByRole("alert", { name: "Request failed" }).locator("code"),
  ).toHaveText("SOURCE_CHANGED");
  await expect(download).toHaveCount(0);
  assert.deepEqual(await fs.readdir(downloads), []);
  await close();

  const externalRequests = [];
  const recordExternal = (request) => {
    if (/^https?:/u.test(request.url())) externalRequests.push(request.url());
  };
  page.on("request", recordExternal);
  await page.evaluate(() => {
    const draw = CanvasRenderingContext2D.prototype.fillText;
    window.__koreanPDFGlyphs = [];
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (this.canvas.closest(".pdf-view")) window.__koreanPDFGlyphs.push(text);
      return draw.call(this, text, ...args);
    };
    window.__restorePDFCanvas = () => {
      CanvasRenderingContext2D.prototype.fillText = draw;
    };
  });
  await open("korean.pdf");
  await expect(pane.locator(".pdf-view output")).toHaveText("Read-only");
  assert.ok(
    await page.evaluate(() =>
      window.__koreanPDFGlyphs.join("").includes("가각"),
    ),
  );
  const painted = await pane.locator(".pdf-view canvas").evaluate((canvas) => {
    const data = canvas
      .getContext("2d")
      .getImageData(0, 0, canvas.width, canvas.height).data;
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 100 && data[i + 3] === 255) ink++;
    }
    return ink;
  });
  assert.ok(painted > 100, "Korean page contains visible glyph strokes");
  page.off("request", recordExternal);
  assert.deepEqual(externalRequests, []);
  await page.evaluate(() => {
    window.__restorePDFCanvas();
    delete window.__restorePDFCanvas;
    delete window.__koreanPDFGlyphs;
  });
  await close();
  await open("bundle.tar.gz");
  const index = pane.locator(".archive-index");
  await index.getByRole("button", { name: /docs/ }).dblclick();
  await index.getByRole("button", { name: /note\.txt/ }).click();
  await expect(pane.locator(".archive-member-text")).toHaveText(
    "Archive contents의 실제 Text",
  );
  await page.screenshot({
    path: join(localPath("evidence"), "desktop-office-archive.png"),
  });
  const bytesAfterMember = fixture.metrics.readBytes;
  await index.getByRole("button", { name: "Parent folder" }).click();
  await index.getByRole("button", { name: /docs/ }).dblclick();
  await index.getByRole("button", { name: /note\.txt/ }).click();
  await expect(pane.locator(".archive-member-text")).toHaveText(
    "Archive contents의 실제 Text",
  );
  assert.equal(fixture.metrics.readBytes, bytesAfterMember);
  await index.getByRole("button", { name: /pixel\.gif/ }).click();
  await expect
    .poll(async () => pane.locator("img").evaluate((img) => img.naturalWidth))
    .toBe(1);
  await relist();
  await pane.getByRole("button", { name: "Extract entire archive…" }).click();
  const extraction = page.getByRole("dialog", { name: "Confirm archive extraction" });
  await extraction
    .getByRole("button", { name: "Preview server and paths" })
    .click();
  await expect(
    extraction.getByRole("button", { name: "Confirm and start" }),
  ).toBeEnabled();
  await extraction.getByRole("button", { name: "Cancel", exact: true }).click();
  await close();
  // relist() above deliberately invalidated the original home entry tokens.
  await home.getByRole("button", { name: "Refresh", exact: true }).click();
  await open("changing.tar.gz");
  const changedMember = pane
    .locator(".archive-index")
    .getByRole("button", { name: /member\.txt/ });
  await expect(changedMember).toBeVisible();
  const oldArchiveStat = await fs.stat(changedArchive);
  await fs.rename(changedArchive, join(base, "initial-archive"));
  await fs.writeFile(changedArchive, replacementArchive);
  await fs.utimes(changedArchive, 1700000000, 1700000000);
  const newArchiveStat = await fs.stat(changedArchive);
  assert.equal(oldArchiveStat.size, newArchiveStat.size);
  assert.equal(oldArchiveStat.mtimeMs, newArchiveStat.mtimeMs);
  assert.notEqual(oldArchiveStat.ino, newArchiveStat.ino);
  await changedMember.click();
  await expect(pane.getByRole("alert")).toContainText("SOURCE_CHANGED");
  await expect(pane.locator(".archive-member-text")).toHaveCount(0);
  await pane.getByRole("button", { name: "Extract entire archive…" }).click();
  await expect(pane.getByRole("alert")).toContainText("TOKEN_EXPIRED");
  await expect(extraction).toHaveCount(0);
  await pane.getByRole("button", { name: "Refresh archive list" }).click();
  await changedMember.click();
  await expect(pane.locator(".archive-member-text")).toHaveText("replaced");
  await close();
  await home.getByRole("button", { name: "Refresh", exact: true }).click();
  for (const [name, width] of [
    ["pixel.gif", 1],
    ["bitmap.bmp", 2],
    ["app.ico", 1],
    ["drawing.svg", 12],
    ["photo.avif", 2],
  ]) {
    await open(name);
    await expect
      .poll(async () => pane.locator("img").evaluate((img) => img.naturalWidth))
      .toBe(width);
    await close();
  }
  await open("lengthy.pdf");
  const progress = pane.locator("progress[value]");
  await expect(progress).toBeVisible({ timeout: 10000 });
  const state = await progress.evaluate((p) => [p.value, p.max]);
  assert.ok(state[0] > 0 && state[0] < state[1]);
  await page.getByRole("button", { name: "Console", exact: true }).click();
  await expect(pane).toHaveCount(0);
  await page.getByRole("button", { name: "Desktop", exact: true }).click();
  await expect(pane.getByRole("button", { name: "Reload" })).toBeEnabled();
  await expect(pane.locator("canvas,progress")).toHaveCount(0);
  const reads = fixture.metrics.openedPaths.filter(
    (p) => p === "/home/fixture/lengthy.pdf",
  ).length;
  await page.waitForTimeout(300);
  assert.equal(
    fixture.metrics.openedPaths.filter((p) => p === "/home/fixture/lengthy.pdf")
      .length,
    reads,
  );
  await pane.getByRole("button", { name: "Reload" }).click();
  await expect(progress).toBeVisible();
  await pane.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(pane.getByRole("status")).toContainText("Canceled");
  await expect(pane.locator("canvas")).toHaveCount(0);
  await close();
  // Hold only the descriptor response in this isolated test process. The actual
  // SFTP stream, cancellation and user retry still use the production IPC path.
  await app.evaluate(({ ipcMain, app }) => {
    const original = ipcMain._invokeHandlers.get("viewer:get");
    if (typeof original !== "function")
      throw Error("Missing viewer:get test adapter");
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    ipcMain.removeHandler("viewer:get");
    ipcMain.handle("viewer:get", async (...args) => {
      const value = await original(...args);
      await gate;
      return value;
    });
    app.__releaseViewerFixture = () => {
      ipcMain.removeHandler("viewer:get");
      ipcMain.handle("viewer:get", original);
      release();
      delete app.__releaseViewerFixture;
    };
  });
  await open("lengthy.pdf");
  await pane.getByRole("button", { name: "Cancel", exact: true }).click();
  await app.evaluate(({ app }) => app.__releaseViewerFixture());
  await expect(pane.getByRole("status")).toContainText("Canceled");
  await pane.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(progress).toBeVisible();
  await pane.getByRole("button", { name: "Cancel", exact: true }).click();
  await close();
  await open("events.log");
  await expect(pane.getByRole("button", { name: "Read more" })).toBeEnabled();
  await pane.getByRole("button", { name: "Read more" }).click();
  await expect(pane.locator(".log-page")).toHaveText("끝.Next page");
  await expect(pane.getByRole("button", { name: "Read more" })).toBeDisabled();
  await pane.getByRole("button", { name: "Open full document" }).click();
  const edit = page.getByRole("button", { name: "Edit", exact: true });
  await expect(edit).toBeEnabled();
  await edit.click();
  assert.equal(
    await page.locator("textarea:visible").inputValue(),
    await fs.readFile(join(remote, "events.log"), "utf8"),
  );
  assert.deepEqual(errors, []);
  console.log(
    "Real loopback SSH and Electron previews passed for XLSX, BIFF8, PDF pixels, GIF, SVG, BMP, ICO, AVIF, gzip tar members, paginated UTF-8, real byte progress and cancellation.",
  );
} catch (error) {
  if (app)
    console.error(
      (await (await app.firstWindow()).locator("body").innerText()).slice(
        -1400,
      ),
    );
  throw error;
} finally {
  if (app) await closeTestApplication(app);
  if (fixture) await fixture.close();
  await fs.rm(base, { recursive: true, force: true });
  await fs.rm(env.SSHOS_RUNTIME_ROOT, { recursive: true, force: true });
}
