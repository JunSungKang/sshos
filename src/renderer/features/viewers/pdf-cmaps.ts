// Vite embeds the licensed maps in this lazy local module. A PDF can select
// an exact bundled filename, never a URL or a filesystem path.
const assets = import.meta.glob<string>(
  "../../../../node_modules/pdfjs-dist/cmaps/*.bcmap",
  {
    eager: true,
    import: "default",
    query: "?url&inline",
  },
);
const namedMaps = new Map(
  Object.entries(assets).map(([path, data]) => [
    path.slice(path.lastIndexOf("/") + 1),
    data,
  ]),
);
export function decodeNamedCMap(filename: string): Uint8Array<ArrayBuffer> {
  const data = namedMaps.get(filename);
  if (!data) throw new Error("VIEW_FORMAT_UNSUPPORTED");
  const encoded = data.slice(data.indexOf(",") + 1);
  return Uint8Array.from(atob(encoded), (ch) => ch.charCodeAt(0));
}
