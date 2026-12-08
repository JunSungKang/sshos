/** Only native OS file gestures give the shell access to a local File. */
export function nativeDropFile(event: DragEvent): File | null {
  const data = event.dataTransfer;
  if (!data?.types.includes("Files")) return null;
  if (!event.isTrusted) throw new Error("Select the file again using the system file picker.");
  const items = Array.from(data.items);
  if (
    data.files.length !== 1 ||
    items.length !== 1 ||
    items[0]?.kind !== "file" ||
    data.types.some((type) => type !== "Files")
  )
    throw new Error("Drop one regular text file.");
  const entry = items[0].webkitGetAsEntry();
  if (!entry?.isFile) throw new Error("This is a folder or an unreadable item.");
  return data.files[0]!;
}

export async function readLocalTextFile(
  file: File,
  limit: number,
): Promise<string> {
  const size = file.size;
  const modified = file.lastModified;
  if (!Number.isSafeInteger(size) || size < 0 || size > limit)
    throw new Error("The local file exceeds the input size limit.");
  // A bounded slice also handles a provider that returns more than its reported size.
  let bytes: ArrayBuffer;
  try {
    bytes = await file.slice(0, limit + 1).arrayBuffer();
  } catch {
    throw new Error(
      "Could not read the local file. Check its location and permissions.",
    );
  }
  if (
    bytes.byteLength !== size ||
    file.size !== size ||
    file.lastModified !== modified
  )
    throw new Error(
      "The local file changed while being read. Select it again.",
    );
  let text: string;
  try {
    // The default decoder consumes exactly one leading UTF-8 BOM.
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Choose a UTF-8 text file.");
  }
  if (/\0|\r(?!\n)/u.test(text))
    throw new Error("Unsupported control character or line ending.");
  return text.replace(/\r\n/gu, "\n");
}
