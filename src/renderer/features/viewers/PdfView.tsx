import { useEffect, useRef, useState } from "react";
import {
  getDocument,
  PDFWorker,
  AnnotationMode,
  type PDFDocumentProxy,
  type RenderTask,
} from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";
import { PDF_PAGE_PIXELS } from "../../../shared/viewers/preview-policy";

class OfflinePDFResources {
  async fetch({
    kind,
    filename,
  }: {
    kind: string;
    filename: string;
  }): Promise<Uint8Array> {
    if (kind !== "cMapUrl") throw new Error("VIEW_FORMAT_UNSUPPORTED");
    return (await import("./pdf-cmaps")).decodeNamedCMap(filename);
  }
}

export default function PdfView({
  bytes,
  onCancel,
}: {
  bytes: Uint8Array<ArrayBuffer>;
  onCancel(): void;
}) {
  const area = useRef<HTMLDivElement>(null),
    target = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null),
    [number, setNumber] = useState(1),
    [width, setWidth] = useState(0),
    [zoom, setZoom] = useState(1),
    [status, setStatus] = useState("PDF 미리보기 생성 중…"),
    [error, setError] = useState("");
  useEffect(() => {
    const native = new PdfWorker(),
      worker = PDFWorker.create({ port: native });
    // PDF.js takes ownership of this bounded copy. Keep original bytes for a StrictMode remount.
    const loader = getDocument({
      data: bytes.slice(),
      worker,
      stopAtErrors: true,
      useWasm: false,
      useSystemFonts: true,
      disableFontFace: true,
      enableXfa: false,
      useWorkerFetch: false,
      BinaryDataFactory: OfflinePDFResources,
      cMapPacked: true,
      disableAutoFetch: true,
      maxImageSize: PDF_PAGE_PIXELS,
      canvasMaxAreaInBytes: PDF_PAGE_PIXELS * 4,
    });
    let live = true;
    setError("");
    setDoc(null);
    setNumber(1);
    setStatus("PDF 미리보기 생성 중…");
    loader.onPassword = () => {
      if (live) {
        setError("암호로 보호된 PDF입니다.");
        void loader.destroy().catch(() => {});
      }
    };
    void loader.promise.then(
      (d) => {
        if (live) setDoc(d);
      },
      () => {
        if (live) setError((old) => old || "PDF 파일을 열 수 없습니다.");
      },
    );
    return () => {
      live = false;
      void loader
        .destroy()
        .catch(() => {})
        .finally(() => {
          worker.destroy();
          native.terminate();
        });
    };
  }, [bytes]);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const holder = target.current;
    if (!doc || !holder || width <= 0) return;
    let live = true,
      task: RenderTask | undefined;
    const c = document.createElement("canvas");
    c.setAttribute("aria-label", number + "페이지");
    holder.replaceChildren(c);
    setStatus("페이지를 표시하는 중…");
    setError("");
    void (async () => {
      const page = await doc.getPage(number);
      if (!live) return;
      const base = page.getViewport({ scale: 1 });
      if (
        !(
          base.width > 0 &&
          base.height > 0 &&
          Number.isFinite(base.width * base.height)
        )
      )
        throw new Error("VIEW_LIMIT");
      const fit = Math.min(4, Math.max(1, width - 12) / base.width) * zoom;
      const scale = Math.min(
        fit * (devicePixelRatio || 1),
        Math.sqrt(PDF_PAGE_PIXELS / (base.width * base.height)),
        16384 / base.width,
        16384 / base.height,
      );
      const viewport = page.getViewport({ scale });
      c.width = Math.max(1, Math.floor(viewport.width));
      c.height = Math.max(1, Math.floor(viewport.height));
      c.style.width = Math.max(1, base.width * fit) + "px";
      c.style.height = "auto";
      task = page.render({
        canvas: c,
        viewport,
        annotationMode: AnnotationMode.DISABLE,
      });
      try {
        await task.promise;
        if (live) setStatus("읽기 전용");
      } finally {
        page.cleanup();
      }
    })().catch(() => {
      if (live) setError("PDF 페이지를 표시할 수 없습니다.");
    });
    return () => {
      live = false;
      task?.cancel();
      c.width = 0;
      c.height = 0;
      c.remove();
    };
  }, [doc, number, width, zoom]);
  return (
    <section className="pdf-view">
      <nav>
        <button
          disabled={!doc || number <= 1}
          onClick={() => setNumber((p) => p - 1)}
        >
          이전 페이지
        </button>
        <span>
          {number} / {doc?.numPages ?? "…"}
        </span>
        <button
          disabled={!doc || number >= doc.numPages}
          onClick={() => setNumber((p) => p + 1)}
        >
          다음 페이지
        </button>
        <label>
          배율{" "}
          <select
            aria-label="PDF 배율"
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
          >
            <option value={1}>너비 맞춤</option>
            <option value={0.75}>75%</option>
            <option value={1.5}>150%</option>
          </select>
        </label>
      </nav>
      <div className="pdf-page" ref={area}>
        <div ref={target} />
      </div>
      <output>
        {error || status}{" "}
        {!error && status !== "읽기 전용" && (
          <>
            <progress aria-label={status} />{" "}
            <button onClick={onCancel}>표시 취소</button>
          </>
        )}
      </output>
    </section>
  );
}
