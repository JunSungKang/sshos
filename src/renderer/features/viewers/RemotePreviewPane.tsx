import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ErrorPanel } from "../../ErrorPanel";
import { errorCodeOf } from "../../../shared/errors";
import type { SessionView } from "../../../shared/session-contracts";
import type { WindowModel } from "../../../shared/windows";
import type {
  ViewerDescriptor,
  ViewerMetadata,
} from "../../../shared/viewers/reader";
import {
  ARCHIVE_INPUT_BYTES,
  LOG_PAGE_BYTES,
  viewerByteLimit,
  type ViewerKind,
} from "../../../shared/viewers/preview-policy";
import type { ArchivePreview } from "../../../shared/viewers/archive-preview";
import type { WorkbookPreview } from "../../../shared/viewers/workbook-preview";
import { TEXT_LIMIT } from "../../../shared/viewers/text";
import { TransferDialog } from "../transfers/TransferDialog";
import { MutationDialog } from "../file-explorer/MutationDialog";
import { DocumentParser } from "./document-parser";
import { readPreviewFrames } from "./preview-frames";
import { MediaView } from "./MediaView";
import { ArchiveView } from "./ArchiveView";
import { WorkbookView } from "./WorkbookView";
import "./preview.css";
const PdfView = lazy(() => import("./PdfView"));
type Props = {
  windowId: string;
  kind: ViewerKind;
  session?: SessionView;
  active: boolean;
  onClose?(): void;
  registerTextWindow?(model: WindowModel): void;
  onName(name: string, serverName: string): void;
};
type Content =
  | { type: "workbook"; book: WorkbookPreview }
  | { type: "archive"; archive: ArchivePreview }
  | { type: "log"; text: string; end: number }
  | { type: "pdf" | "media"; bytes: Uint8Array<ArrayBuffer> };
const size = (n: number) =>
  n >= 1048576
    ? (n / 1048576).toFixed(1) + " MiB"
    : n >= 1024
      ? (n / 1024).toFixed(1) + " KiB"
      : n + " B";

export function RemotePreviewPane({
  windowId,
  kind,
  session,
  onName,
  active,
  onClose,
  registerTextWindow,
}: Props) {
  const [descriptor, setDescriptor] = useState<ViewerDescriptor | null>(null),
    desc = useRef<ViewerDescriptor | null>(null);
  const [content, setContent] = useState<Content | null>(null),
    [status, setStatus] = useState("Checking file details…"),
    [progress, setProgress] = useState<{ bytes: number; total: number } | null>(
      null,
    ),
    [busy, setBusy] = useState(true),
    [error, setError] = useState("");
  const [member, setMember] = useState<{
    path: string;
    bytes: Uint8Array<ArrayBuffer>;
  } | null>(null);
  const [transfer, setTransfer] = useState(""),
    [extract, setExtract] = useState(""),
    [picking, setPicking] = useState(false);
  const parser = useRef<DocumentParser | null>(null),
    aborter = useRef<AbortController | null>(null),
    alive = useRef(false);
  const info = useRef<ViewerMetadata | null>(null),
    decoder = useRef<TextDecoder | null>(null),
    callback = useRef(onName);
  const archiveOpening = useRef<Promise<ViewerDescriptor> | null>(null);
  const lifecycle = useRef(0),
    seenWindow = useRef("");
  callback.current = onName;
  function stop(reason = "closed") {
    aborter.current?.abort(reason);
    aborter.current = null;
    parser.current?.dispose();
    parser.current = null;
    const current = desc.current;
    if (current)
      void window.sshOS.viewer
        .stopRead(current.viewerToken, current.readGeneration)
        .catch(() => {});
  }
  async function read(
    mode: "initial" | "again" | "next" | "member",
    path?: string,
  ) {
    const epoch = lifecycle.current;
    const prior = desc.current;
    const expected = mode === "member" || mode === "next" ? info.current : null;
    aborter.current?.abort();
    parser.current?.dispose();
    parser.current = null;
    const controller = new AbortController();
    aborter.current = controller;
    const signal = controller.signal;
    setBusy(true);
    setProgress(null);
    setStatus("Checking file details…");
    setError("");
    if (mode !== "member") {
      setContent(null);
      setMember(null);
    } else setMember(null);
    if (mode !== "next") decoder.current = null;
    let current: ViewerDescriptor | undefined;
    try {
      if (mode === "initial") current = await window.sshOS.viewer.get(windowId);
      else if (mode === "next") {
        if (!prior) throw new Error("TOKEN_EXPIRED");
        current = await window.sshOS.viewer.nextLogPage(
          prior.viewerToken,
          prior.readGeneration,
        );
      } else if (mode === "member") {
        const bound = archiveOpening.current
          ? await archiveOpening.current
          : prior;
        signal.throwIfAborted();
        if (!bound || bound.viewerToken !== prior?.viewerToken)
          throw new Error("TOKEN_EXPIRED");
        const opening = window.sshOS.viewer.readArchiveMember(
          bound.viewerToken,
          bound.readGeneration,
        );
        archiveOpening.current = opening;
        try {
          current = await opening;
        } finally {
          if (archiveOpening.current === opening) archiveOpening.current = null;
        }
      } else {
        const source = prior ?? (await window.sshOS.viewer.get(windowId));
        current = await window.sshOS.viewer.reread(source.viewerToken);
      }
      if (signal.aborted) {
        const cancelled =
          signal.reason === "user" &&
          alive.current &&
          lifecycle.current === epoch &&
          !aborter.current;
        if (cancelled) {
          desc.current = current;
          setDescriptor(current);
          callback.current(current.name, current.serverName);
        }
        if (
          cancelled ||
          !alive.current ||
          mode !== "initial" ||
          !aborter.current
        )
          void window.sshOS.viewer
            .stopRead(current.viewerToken, current.readGeneration)
            .catch(() => {});
        return;
      }
      desc.current = current;
      setDescriptor(current);
      callback.current(current.name, current.serverName);
      if (current.readState !== "pending" || current.nextSequence !== 0)
        throw new Error("REQUEST_CANCELLED");
      if (kind === "archive" || kind === "workbook") {
        parser.current = new DocumentParser();
        if (kind === "archive")
          await parser.current.call("begin", path ? { path } : {});
      }
      let bytes: Uint8Array<ArrayBuffer> | undefined,
        offset = 0;
      const result = await readPreviewFrames(
        current,
        signal,
        async (chunk, meta) => {
          if (kind === "archive") {
            return parser.current!.call<boolean>("push", { bytes: chunk }, [
              chunk.buffer as ArrayBuffer,
            ]);
          }
          const length =
            kind === "log"
              ? Math.min(LOG_PAGE_BYTES, meta.size - (current?.offset ?? 0))
              : meta.size;
          if (
            length < 0 ||
            length > viewerByteLimit(kind) ||
            offset + chunk.length > length
          )
            throw new Error("VIEW_LIMIT");
          bytes ??= new Uint8Array(length);
          bytes.set(chunk, offset);
          offset += chunk.length;
          return true;
        },
        (received, total) => {
          if (!signal.aborted) {
            setStatus("Reading from server");
            setProgress({ bytes: received, total });
          }
        },
        expected ?? undefined,
      );
      signal.throwIfAborted();
      setStatus("Preparing preview…");
      setProgress(null);
      info.current = result.metadata;
      const buffer = bytes ?? new Uint8Array(0);
      if (kind === "archive") {
        const a = await parser.current!.call<ArchivePreview>("finish", {
          truncated:
            result.metadata.size > ARCHIVE_INPUT_BYTES &&
            result.received >= ARCHIVE_INPUT_BYTES,
        });
        signal.throwIfAborted();
        if (path) {
          if (!a.member) throw new Error("VIEW_FORMAT_UNSUPPORTED");
          setMember({ path, bytes: a.member });
        } else setContent({ type: "archive", archive: a });
        parser.current?.dispose();
        parser.current = null;
      } else if (kind === "workbook") {
        const book = await parser.current!.call<WorkbookPreview>(
          "book",
          { bytes: buffer },
          [buffer.buffer],
        );
        signal.throwIfAborted();
        setContent({ type: "workbook", book });
      } else if (kind === "log") {
        decoder.current ??= new TextDecoder("utf-8", { fatal: true });
        const end = (current.offset ?? 0) + result.received;
        const text = decoder.current.decode(buffer, {
          stream: end < result.metadata.size,
        });
        if (text.includes("\0")) throw new Error("VIEW_FORMAT_UNSUPPORTED");
        setContent({ type: "log", text, end });
      } else if (kind === "media" || kind === "pdf") {
        if (
          kind === "pdf" &&
          !new TextDecoder().decode(buffer.subarray(0, 1024)).includes("%PDF-")
        )
          throw new Error("VIEW_FORMAT_UNSUPPORTED");
        setContent({ type: kind, bytes: buffer });
      }
      setStatus("Read-only");
    } catch (e) {
      if (!signal.aborted) {
        const code = errorCodeOf(e);
        setError(e instanceof TypeError ? "VIEW_FORMAT_UNSUPPORTED" : code);
        setStatus("Stop preview");
        if (mode === "member" && code === "SOURCE_CHANGED") {
          setContent(null);
          setMember(null);
        }
        parser.current?.dispose();
        parser.current = null;
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    lifecycle.current++;
    alive.current = true;
    desc.current = null;
    info.current = null;
    setDescriptor(null);
    setContent(null);
    setMember(null);
    const key = windowId + "/" + session?.generation;
    setError("");
    setProgress(null);
    setExtract("");
    setTransfer("");
    if (
      active &&
      session?.status === "connected" &&
      seenWindow.current !== key
    ) {
      seenWindow.current = key;
      void read("initial");
    } else {
      setBusy(false);
      setStatus(
        session?.status === "connected"
          ? "Select Reload to open the preview."
          : "Connection closed.",
      );
    }
    return () => {
      alive.current = false;
      stop();
      decoder.current = null;
    };
  }, [active, windowId, session?.status, session?.generation]);
  async function selectSheet(index: number) {
    const proc = parser.current,
      signal = aborter.current?.signal;
    if (!proc || !signal) return;
    setBusy(true);
    setStatus("Preparing sheet preview…");
    try {
      const book = await proc.call<WorkbookPreview>("sheet", { index });
      if (!signal.aborted) {
        setContent({ type: "workbook", book });
        setStatus("Read-only");
      }
    } catch (e) {
      if (!signal.aborted) {
        setError(errorCodeOf(e));
        setStatus("Stop reading sheet");
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  function cancelPreview() {
    stop("user");
    setBusy(false);
    setContent(null);
    setMember(null);
    setProgress(null);
    setStatus("Canceled");
  }
  async function download() {
    if (!descriptor || picking) return;
    const epoch = lifecycle.current;
    setPicking(true);
    try {
      const dir = await window.sshOS.transfer.pickDownloadDirectory();
      if (!dir || !alive.current || lifecycle.current !== epoch) return;
      const entryToken = await window.sshOS.viewer.actionEntry(
        descriptor.viewerToken,
      );
      const p = await window.sshOS.transfer.previewDownload({
        directoryToken: dir.token,
        entryTokens: [entryToken],
      });
      if (alive.current && epoch === lifecycle.current)
        setTransfer(p.previewId);
      else await window.sshOS.transfer.releasePreview(p.previewId);
    } catch (e) {
      if (alive.current) setError(errorCodeOf(e));
    } finally {
      if (alive.current) setPicking(false);
    }
  }
  const connected =
    active &&
    session?.status === "connected" &&
    (!descriptor || session.generation === descriptor.generation);
  async function requestExtract() {
    if (!descriptor || picking) return;
    const epoch = lifecycle.current;
    setPicking(true);
    try {
      const token = await window.sshOS.viewer.actionEntry(
        descriptor.viewerToken,
      );
      if (alive.current && epoch === lifecycle.current) setExtract(token);
    } catch (e) {
      if (alive.current && epoch === lifecycle.current)
        setError(errorCodeOf(e));
    } finally {
      if (alive.current) setPicking(false);
    }
  }
  return (
    <section className="remote-preview" aria-label="File preview">
      <header>
        <button onClick={onClose}>Go to folder</button>
        <code>{descriptor?.path}</code>
        <button
          disabled={!connected || !descriptor || picking}
          onClick={() => void download()}
        >
          Download to this computer
        </button>
        {kind === "archive" && (
          <button
            disabled={!connected || !descriptor || picking}
            onClick={() => void requestExtract()}
          >
            Extract entire archive…
          </button>
        )}
      </header>
      <div className="preview-status" role="status">
        <span>{status}</span>
        {busy && (
          <>
            {progress?.total ? (
              <>
                <progress max={progress.total} value={progress.bytes} />
                <span>
                  {size(progress.bytes)} / {size(progress.total)} (
                  {Math.min(
                    100,
                    Math.floor((100 * progress.bytes) / progress.total),
                  )}
                  %)
                </span>
              </>
            ) : (
              <progress aria-label={status} />
            )}
            <button onClick={cancelPreview}>Cancel</button>
          </>
        )}
        {!busy && connected && (!content || kind === "archive") && (
          <button onClick={() => void read("again")}>
            {kind === "archive" ? "Refresh archive list" : "Reload"}
          </button>
        )}
      </div>
      {error && <ErrorPanel error={error} download />}
      {content?.type === "workbook" && (
        <WorkbookView
          key={content.book.sheetIndex}
          book={content.book}
          switchSheet={(i) => void selectSheet(i)}
          busy={busy}
        />
      )}
      {content?.type === "archive" && (
        <ArchiveView
          archive={content.archive}
          member={member}
          reading={busy}
          openMember={(p) => void read("member", p)}
        />
      )}
      {content?.type === "media" && (
        <MediaView
          bytes={content.bytes}
          name={descriptor?.name ?? "Image"}
          onCancel={cancelPreview}
        />
      )}
      {content?.type === "pdf" && (
        <Suspense fallback={<p>Preparing PDF preview…</p>}>
          <PdfView bytes={content.bytes} onCancel={cancelPreview} />
        </Suspense>
      )}
      {content?.type === "log" && (
        <>
          <pre className="log-page">{content.text}</pre>
          <footer>
            {size(descriptor?.offset ?? 0)}–{size(content.end)} /{" "}
            {size(info.current?.size ?? 0)}
            <button
              disabled={busy || content.end >= (info.current?.size ?? 0)}
              onClick={() => void read("next")}
            >
              Read more
            </button>
            {registerTextWindow &&
              descriptor &&
              (info.current?.size ?? Infinity) <= TEXT_LIMIT && (
                <button
                  disabled={busy || !connected}
                  onClick={() => {
                    void window.sshOS.viewer
                      .openEditableText(descriptor.viewerToken)
                      .then(registerTextWindow)
                      .catch((e) => setError(errorCodeOf(e)));
                  }}
                >
                  Open full document
                </button>
              )}
          </footer>
        </>
      )}
      {transfer && (
        <TransferDialog
          id={transfer}
          close={() => setTransfer("")}
          started={() => setStatus("Transfer queued.")}
        />
      )}
      {extract && descriptor && (
        <MutationDialog
          operation="extract"
          initialName={descriptor.name}
          targetToken={extract}
          close={() => setExtract("")}
          started={() => setStatus("Archive extraction queued.")}
        />
      )}
    </section>
  );
}
