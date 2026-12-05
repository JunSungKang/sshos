import { useEffect, useState } from "react";
import { parseImageHeader } from "../../../shared/viewers/image-header";
import { inspectMediaPreview } from "../../../shared/viewers/media-preview";
import { errorCodeOf, userMessage } from "../../../shared/errors";

export function mediaType(bytes: Uint8Array) {
  try {
    const h = parseImageHeader(bytes);
    return { ...h, mime: "image/" + (h.format === "jpeg" ? "jpeg" : h.format) };
  } catch {
    return inspectMediaPreview(bytes);
  }
}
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
    try {
      const h = mediaType(bytes);
      url = URL.createObjectURL(new Blob([bytes], { type: h.mime }));
      setImage({ url, width: h.width, height: h.height });
    } catch (e) {
      setError(userMessage(errorCodeOf(e)));
    }
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [bytes]);
  return (
    <div className="media-preview">
      <div>
        <button aria-pressed={fit} onClick={() => setFit((x) => !x)}>
          {fit ? "화면 맞춤" : "원본 크기"}
        </button>{" "}
        {image && image.width + " × " + image.height}
      </div>
      {!error && !loaded && (
        <div role="status">
          이미지 미리보기 생성 중…{" "}
          <progress aria-label="이미지 미리보기 생성 중" />{" "}
          {onCancel && <button onClick={onCancel}>표시 취소</button>}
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
            onError={() => setError("이 이미지를 표시할 수 없습니다.")}
          />
        </div>
      )}
    </div>
  );
}
