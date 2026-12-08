import { useEffect, useState } from "react";
import { DocumentParser } from "./document-parser";
import { errorCodeOf, userMessage } from "../../../shared/errors";

export function MediaView({
  bytes,
  name,
  onCancel,
}: {
  bytes: Uint8Array<ArrayBuffer>;
  name: string;
  onCancel?(): void;
}) {
  const [image, setImage] = useState<{
      url: string;
      width: number;
      height: number;
    } | null>(null),
    [error, setError] = useState(""),
    [fit, setFit] = useState(true),
    [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setError("");
    setImage(null);
    setLoaded(false);
    let url: string | undefined;
    let active = true;
    let parser: DocumentParser | undefined;
    void (async () => {
      try {
        parser = new DocumentParser(new Worker(new URL("./media-inspection.worker.ts", import.meta.url), { type: "module" }));
        const blob = new Blob([bytes]);
        const info = await parser.call<{ mime: string; width: number; height: number }>("inspect", { blob });
        if (active) {
          url = URL.createObjectURL(blob.slice(0, blob.size, info.mime));
          setImage({ url, width: info.width, height: info.height });
        }
      } catch (e) {
        if (active) setError(userMessage(errorCodeOf(e)));
      } finally {
        parser?.dispose();
        parser = undefined;
      }
    })();
    return () => {
      active = false;
      parser?.dispose();
      parser = undefined;
      if (url) URL.revokeObjectURL(url);
    };
  }, [bytes]);
  return (
    <div className="media-preview">
      <div>
        <button aria-pressed={fit} onClick={() => setFit((x) => !x)}>
          {fit ? "Fit to window" : "Original size"}
        </button>{" "}
        {image && image.width + " × " + image.height}
      </div>
      {!error && !loaded && (
        <div role="status">
          Preparing image preview…{" "}
          <progress aria-label="Preparing image preview" />{" "}
          {onCancel && <button onClick={onCancel}>Cancel preview</button>}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {image && !error && (
        <div className="media-stage">
          <img
            src={image.url}
            alt={name}
            style={{
              maxWidth: fit ? "100%" : "none",
              maxHeight: fit ? "100%" : "none",
            }}
            onLoad={() => setLoaded(true)}
            onError={() => setError("Could not display this image.")}
          />
        </div>
      )}
    </div>
  );
}
