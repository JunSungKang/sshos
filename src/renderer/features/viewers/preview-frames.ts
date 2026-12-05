import type {
  ViewerDescriptor,
  ViewerMetadata,
} from "../../../shared/viewers/reader";
import { scheduleViewerFrame } from "./viewer-stream-scheduler";

export async function readPreviewFrames(
  descriptor: ViewerDescriptor,
  signal: AbortSignal,
  chunk: (bytes: Uint8Array, meta: ViewerMetadata) => Promise<boolean>,
  progress: (received: number, total: number) => void,
  expected?: Pick<ViewerMetadata, "size" | "mtime">,
) {
  let received = 0,
    sequence = 0,
    end = false,
    lastPaint = -Infinity;
  const offset = descriptor.offset ?? 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const frame = await scheduleViewerFrame(() => {
        signal.throwIfAborted();
        return window.sshOS.viewer.next(
          descriptor.viewerToken,
          descriptor.readGeneration,
          sequence,
        );
      });
      signal.throwIfAborted();
      if (frame.status === "waiting") {
        await new Promise<void>((resolve) => setTimeout(resolve, 150));
        continue;
      }
      if (
        expected &&
        (expected.size !== frame.metadata.size ||
          expected.mtime !== frame.metadata.mtime)
      )
        throw new Error("SOURCE_CHANGED");
      if (frame.status === "end") {
        end = true;
        progress(offset + received, frame.metadata.size);
        return { metadata: frame.metadata, received, early: false };
      }
      const count = frame.bytes.byteLength;
      const more = await chunk(frame.bytes, frame.metadata);
      received += count;
      sequence++;
      if (performance.now() - lastPaint >= 100) {
        progress(offset + received, frame.metadata.size);
        lastPaint = performance.now();
      }
      if (!more) return { metadata: frame.metadata, received, early: true };
    }
  } finally {
    if (!end)
      void window.sshOS.viewer
        .stopRead(descriptor.viewerToken, descriptor.readGeneration)
        .catch(() => {});
  }
}
