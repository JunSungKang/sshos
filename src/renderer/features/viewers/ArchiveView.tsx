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
      <pre className="archive-member-text">{content || "This file is empty."}</pre>
    );
  } catch {
    return <p>This item cannot be previewed as text or a supported image.</p>;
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
        a.path.localeCompare(b.path, "en-US", { numeric: true }),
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
            Parent folder
          </button>
          <strong>{folder || "Archive contents"}</strong>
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
                ? "Folder"
                : item.size.toLocaleString("en-US") + " B"}
            </small>
          </button>
        ))}
        {!rows.length && <p>No items to display.</p>}
        {archive.partial && (
          <p role="status">Showing a partial list because the scan limit was reached.</p>
        )}
      </div>
      <section className="archive-member">
        <h3>{selected || "Preview contents"}</h3>
        {selected &&
        archive.entries.find((x) => x.path === selected)?.kind === "folder" ? (
          <button
            onClick={() => {
              setFolder(selected);
              setSelected("");
            }}
          >
            Open folder
          </button>
        ) : member && member.path === selected ? (
          <Member bytes={member.bytes} path={member.path} />
        ) : (
          <p>
            {selected
              ? reading
                ? "Reading contents…"
                : "Could not load the contents."
              : "Select a file to preview."}
          </p>
        )}
      </section>
    </section>
  );
}
