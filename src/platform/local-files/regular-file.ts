import { constants, type BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";

// O_NONBLOCK keeps a substituted FIFO from holding the native I/O thread before fstat.
// On platforms without O_NOFOLLOW, compare the directory entry to the opened handle.
export const regularFileFlags =
  (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function sameVersion(expected: BigIntStats, actual: BigIntStats): boolean {
  return (
    actual.isFile() &&
    expected.dev === actual.dev &&
    expected.ino === actual.ino &&
    expected.size === actual.size &&
    expected.mtimeNs === actual.mtimeNs &&
    expected.ctimeNs === actual.ctimeNs
  );
}

async function verifyEntry(path: string, expected: BigIntStats): Promise<void> {
  if (!sameVersion(expected, await lstat(path, { bigint: true })))
    throw new Error("SOURCE_CHANGED");
}

/** Opens an existing regular file without truncating it. The caller owns the returned handle. */
export async function openRegularFile(
  path: string,
  mode: "read" | "append" = "read",
  inspected?: BigIntStats,
) {
  const before = inspected ?? await lstat(path, { bigint: true });
  if (!before.isFile()) throw new Error("PATH_UNSUPPORTED");
  const flags = mode === "append"
    ? constants.O_WRONLY | constants.O_APPEND
    : constants.O_RDONLY;
  const handle = await open(path, flags | regularFileFlags);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!sameVersion(before, stat)) throw new Error("SOURCE_CHANGED");
    await verifyEntry(path, stat);
    return { handle, stat };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** Reads a stable version with a fixed size limit. Never grows an allocation to match a changing file. */
export async function readBoundedRegularFile(
  path: string,
  limit: number,
): Promise<Buffer> {
  const { handle, stat } = await openRegularFile(path);
  let bytes: Buffer | undefined;
  try {
    try {
      if (stat.size > BigInt(limit)) throw new Error("FILE_LIMIT");
      bytes = Buffer.alloc(Number(stat.size));
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(
          bytes, offset, bytes.length - offset, offset,
        );
        if (bytesRead === 0) throw new Error("SOURCE_CHANGED");
        offset += bytesRead;
      }
      if (!sameVersion(stat, await handle.stat({ bigint: true })))
        throw new Error("SOURCE_CHANGED");
      await verifyEntry(path, stat);
    } finally {
      await handle.close();
    }
    return bytes;
  } catch (error) {
    bytes?.fill(0);
    throw error;
  }
}
