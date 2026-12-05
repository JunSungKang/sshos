import { useState } from "react";
import type {
  ArchivePreview,
  ArchiveEntry,
} from "../../../shared/viewers/archive-preview";
import { MediaView } from "./MediaView";
import { TEXT_LIMIT } from "../../../shared/viewers/text";

function Member({
  bytes,
  path,
}: {
  bytes: Uint8Array<ArrayBuffer>;
  path: string;
}) {
  if (/\.(?:png|jpe?g|webp|avif|bmp|gif|ico|svg)$/iu.test(path))
    return <MediaView bytes={bytes} name={path} />;
  try {
    if (bytes.length > TEXT_LIMIT) throw Error();
    const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (content.includes("\0")) throw Error();
    return (
      <pre className="archive-member-text">{content || "빈 파일입니다."}</pre>
    );
  } catch {
    return <p>이 항목은 텍스트나 지원 이미지로 표시할 수 없습니다.</p>;
  }
}
export function ArchiveView({
  archive,
  member,
  openMember,
  reading,
}: {
  archive: ArchivePreview;
  member: { path: string; bytes: Uint8Array<ArrayBuffer> } | null;
  openMember: (path: string) => void;
  reading: boolean;
}) {
  const [folder, setFolder] = useState(""),
    [selected, setSelected] = useState("");
  const parent = (path: string) =>
    path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const rows = archive.entries
    .filter((x) => parent(x.path) === folder)
    .sort(
      (a, b) =>
        Number(b.kind === "folder") - Number(a.kind === "folder") ||
        a.path.localeCompare(b.path, "ko", { numeric: true }),
    );
  function open(item: ArchiveEntry) {
    setSelected(item.path);
    if (item.kind === "folder") {
      setFolder(item.path);
      setSelected("");
    } else openMember(item.path);
  }
  return (
    <section className="archive-browser">
      <div className="archive-index">
        <nav>
          <button
            disabled={!folder}
            onClick={() => {
              setFolder(parent(folder));
              setSelected("");
            }}
          >
            상위 폴더
          </button>
          <strong>{folder || "압축 내부"}</strong>
        </nav>
        {rows.map((item) => (
          <button
            key={item.path}
            aria-pressed={selected === item.path}
            onClick={() => {
              setSelected(item.path);
              if (
                item.kind === "file" &&
                member?.path !== item.path &&
                !(reading && selected === item.path)
              )
                openMember(item.path);
            }}
            onDoubleClick={() => {
              if (item.kind === "folder") open(item);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && item.kind === "folder") {
                e.preventDefault();
                open(item);
              }
            }}
          >
            <span>
              {item.kind === "folder" ? "▸ " : ""}
              {item.path.split("/").pop()}
            </span>
            <small>
              {item.kind === "folder"
                ? "폴더"
                : item.size.toLocaleString() + " B"}
            </small>
          </button>
        ))}
        {!rows.length && <p>표시할 항목이 없습니다.</p>}
        {archive.partial && (
          <p role="status">탐색 한도에 도달하여 목록 일부만 표시합니다.</p>
        )}
      </div>
      <section className="archive-member">
        <h3>{selected || "내용 미리보기"}</h3>
        {selected &&
        archive.entries.find((x) => x.path === selected)?.kind === "folder" ? (
          <button
            onClick={() => {
              setFolder(selected);
              setSelected("");
            }}
          >
            폴더 열기
          </button>
        ) : member && member.path === selected ? (
          <Member bytes={member.bytes} path={member.path} />
        ) : (
          <p>
            {selected
              ? reading
                ? "내용을 읽는 중…"
                : "내용을 불러올 수 없습니다."
              : "내용을 볼 파일을 선택하세요."}
          </p>
        )}
      </section>
    </section>
  );
}
