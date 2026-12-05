import { ArchivePreviewStream } from "../../../shared/viewers/archive-preview";
import { readWorkbookPreview } from "../../../shared/viewers/workbook-preview";
import { WORKBOOK_BYTES } from "../../../shared/viewers/preview-policy";

let workbook: Uint8Array | undefined;
let archive: ArchivePreviewStream | undefined;
let tail = Promise.resolve();
self.onmessage = (event) => {
  const message = event.data;
  tail = tail.then(async () => {
    try {
      let result: unknown;
      let transfer: ArrayBuffer[] = [];
      switch (message.action) {
        case "book":
          if (
            !(message.bytes instanceof Uint8Array) ||
            message.bytes.length > WORKBOOK_BYTES
          )
            throw new Error("VIEW_LIMIT");
          workbook = message.bytes;
          result = await readWorkbookPreview(message.bytes, 0);
          break;
        case "sheet":
          if (!workbook) throw new Error("TOKEN_EXPIRED");
          result = await readWorkbookPreview(workbook, message.index);
          break;
        case "begin":
          archive = new ArchivePreviewStream(message.path);
          break;
        case "push":
          if (!archive) throw new Error("TOKEN_EXPIRED");
          result = await archive.push(message.bytes);
          break;
        case "finish": {
          if (!archive) throw new Error("TOKEN_EXPIRED");
          const record = await archive.finish(message.truncated);
          result = record;
          if (record.member) transfer = [record.member.buffer as ArrayBuffer];
          archive = undefined;
          break;
        }
        default:
          throw new Error("INPUT_INVALID");
      }
      self.postMessage({ id: message.id, result }, { transfer });
    } catch (e) {
      self.postMessage({
        id: message.id,
        error:
          e instanceof Error && /^[A-Z_]+$/.test(e.message)
            ? e.message
            : "VIEW_FORMAT_UNSUPPORTED",
      });
    }
  });
};
