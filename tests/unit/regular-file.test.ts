import type { BigIntStats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { lstat, open } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { openRegularFile, readBoundedRegularFile, regularFileFlags } from "../../src/platform/local-files/regular-file";
import { constants } from "node:fs";

vi.mock("node:fs/promises", () => ({ lstat: vi.fn(), open: vi.fn() }));
afterEach(() => vi.resetAllMocks());

function snapshot(change: Partial<BigIntStats> = {}) {
  return { dev: 1n, ino: 10n, size: 4n, ctimeNs: 3n, mtimeNs: 2n, isFile: () => true, ...change } as BigIntStats;
}

function fixture() {
  const stat = snapshot();
  vi.mocked(lstat).mockResolvedValue(stat);
  const handle = {
    stat: vi.fn().mockResolvedValue(stat),
    close: vi.fn().mockResolvedValue(undefined),
    read: vi.fn(async (bytes: Buffer, offset: number, length: number) => {
      const bytesRead = Math.min(2, length);
      bytes.fill(65, offset, offset + bytesRead);
      return { bytesRead };
    }),
  };
  vi.mocked(open).mockResolvedValue(handle as unknown as FileHandle);
  return handle;
}

it("bounds allocation and reads exact stable bytes across short reads with platform-supported native flags", async () => {
  const handle = fixture();
  expect(await readBoundedRegularFile("document", 4)).toEqual(Buffer.from("AAAA"));
  expect(open).toHaveBeenCalledWith("document", constants.O_RDONLY | regularFileFlags);
  expect(regularFileFlags).toEqual((constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  expect(handle.read).toHaveBeenCalledTimes(2);
  expect(handle.close).toHaveBeenCalledOnce();
});

it.each([
  { dev: 2n }, { ino: 9n }, { size: 5n }, { ctimeNs: 7n }, { mtimeNs: 7n }, { isFile: () => false },
])("closes without reading when the opened descriptor does not match the selected file (%#)", async (change) => {
  const handle = fixture();
  handle.stat.mockResolvedValueOnce(snapshot(change));
  await expect(openRegularFile("document")).rejects.toThrow("SOURCE_CHANGED");
  expect(handle.read).not.toHaveBeenCalled();
  expect(handle.close).toHaveBeenCalledOnce();
});

it("refuses special entries before opening and refuses a changed directory entry on platforms that follow links", async () => {
  const handle = fixture();
  vi.mocked(lstat).mockResolvedValueOnce(snapshot({ isFile: () => false }));
  await expect(openRegularFile("document")).rejects.toThrow("PATH_UNSUPPORTED");
  expect(open).not.toHaveBeenCalled();
  vi.mocked(lstat).mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(snapshot({ ino: 20n }));
  await expect(openRegularFile("document")).rejects.toThrow("SOURCE_CHANGED");
  expect(handle.close).toHaveBeenCalledOnce();
});

it("rejects an oversized snapshot before reading a byte", async () => {
  const handle = fixture();
  await expect(readBoundedRegularFile("document", 3)).rejects.toThrow("FILE_LIMIT");
  expect(handle.read).not.toHaveBeenCalled();
  expect(handle.close).toHaveBeenCalledOnce();
});

it.each(["short", "metadata", "entry", "close"])("wipes buffered bytes on %s failure", async (failure) => {
  const handle = fixture();
  if (failure === "short") handle.read.mockResolvedValueOnce({ bytesRead: 0 });
  if (failure === "metadata") handle.stat.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(snapshot({ mtimeNs: 20n }));
  if (failure === "entry") vi.mocked(lstat).mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(snapshot({ ino: 20n }));
  if (failure === "close") handle.close.mockRejectedValueOnce(new Error("CLOSE_ERROR"));
  await expect(readBoundedRegularFile("document", 4)).rejects.toThrow(failure === "close" ? "CLOSE_ERROR" : "SOURCE_CHANGED");
  expect(handle.read.mock.calls[0]?.[0]).toEqual(Buffer.alloc(4));
  expect(handle.close).toHaveBeenCalledOnce();
});
