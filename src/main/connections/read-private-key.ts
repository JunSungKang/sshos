import { readBoundedRegularFile } from "../../platform/local-files/regular-file";

export const MAX_PRIVATE_KEY_BYTES = 512 * 1024;

/** Called only with a main-owned OS dialog capability, never a renderer path. */
export async function readPrivateKeyFile(path: string): Promise<Buffer> {
  try {
    const key = await readBoundedRegularFile(path, MAX_PRIVATE_KEY_BYTES);
    if (!key.length) throw new Error("KEY_INVALID");
    return key;
  } catch {
    throw new Error("KEY_INVALID");
  }
}
