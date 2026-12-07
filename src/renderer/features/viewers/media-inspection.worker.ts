import { IMAGE_LIMIT, imageSignature, parseImageHeader } from "../../../shared/viewers/image-header";
import { inspectMediaPreview } from "../../../shared/viewers/media-preview";

// Structured cloning a Blob shares its immutable backing data with the viewer.
self.onmessage = async (event: MessageEvent<{ id: number; blob: Blob }>) => {
  const { id, blob } = event.data;
  try {
    if (!(blob instanceof Blob) || blob.size > IMAGE_LIMIT) throw new Error("VIEW_LIMIT");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const header = imageSignature(bytes) ? parseImageHeader(bytes) : inspectMediaPreview(bytes);
    self.postMessage({ id, result: { width: header.width, height: header.height, mime: header.mime } });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error && error.message === "VIEW_LIMIT" ? "VIEW_LIMIT" : "VIEW_FORMAT_UNSUPPORTED" });
  }
};
