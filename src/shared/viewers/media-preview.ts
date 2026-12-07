import { IMAGE_LIMIT, parseImageHeader } from "./image-header";
export type MediaPreview = {
  format: "gif" | "bmp" | "ico" | "avif" | "svg";
  mime: string;
  width: number;
  height: number;
};
const text = new TextDecoder();
const invalid = (): never => {
  throw new Error("VIEW_FORMAT_UNSUPPORTED");
};
function dimensions(w: number, h: number) {
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1)
    invalid();
  if (w > 16384 || h > 16384 || w * h > 40000000) throw new Error("VIEW_LIMIT");
}
function gif(bytes: Uint8Array, v: DataView) {
  const w = v.getUint16(6, true),
    h = v.getUint16(8, true);
  dimensions(w, h);
  let p = 13,
    frames = 0;
  const palette = (flags: number) => (flags & 128 ? 3 * (2 << (flags & 7)) : 0);
  p += palette(bytes[10]!);
  function skipBlocks() {
    while (p < bytes.length) {
      const n = bytes[p++]!;
      if (!n) return;
      p += n;
    }
    invalid();
  }
  while (p < bytes.length) {
    const marker = bytes[p++];
    if (marker === 0x3b && frames) return { width: w, height: h };
    if (marker === 0x21) {
      p++;
      skipBlocks();
      continue;
    }
    if (marker !== 0x2c || p + 9 > bytes.length) invalid();
    const x = v.getUint16(p, true),
      y = v.getUint16(p + 2, true),
      width = v.getUint16(p + 4, true),
      height = v.getUint16(p + 6, true);
    if (!width || !height || x + width > w || y + height > h) invalid();
    if (++frames > 256 || frames * w * h > 80000000)
      throw new Error("VIEW_LIMIT");
    p += 9 + palette(bytes[p + 8]!);
    if (p >= bytes.length) invalid();
    p++;
    skipBlocks();
  }
  return invalid();
}
function svg(bytes: Uint8Array) {
  if (bytes.length > 2 * 1024 * 1024) throw new Error("VIEW_LIMIT");
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
  const declaration = /^<\?xml\s+[^?]*\?>/iu.exec(source);
  let from = declaration?.[0].length ?? 0;
  const segments: string[] = [];
  for (let start = source.indexOf("<!--", from); start >= 0; start = source.indexOf("<!--", from)) {
    const end = source.indexOf("--", start + 4);
    if (end < 0 || source[end + 2] !== ">") invalid();
    if (segments.length === 100000) throw new Error("VIEW_LIMIT");
    segments.push(source.slice(from, start));
    from = end + 3;
  }
  segments.push(source.slice(from));
  const xml = segments.join("").trim();
  const root = /^<svg(?=[\s/>])([^>]*)>/u.exec(xml);
  // Only static geometry/paint/text. Reject active elements, external references, stylesheets and DTDs.
  if (
    !root ||
    /<[!?]|\son[\w:-]*\s*=|(?:href|src|style|xml:base)\s*=|url\s*\(\s*[^#\s]/iu.test(
      xml,
    )
  )
    invalid();
  const tags = new Set(
    "svg g defs path rect circle ellipse line polyline polygon text tspan title desc linearGradient radialGradient stop clipPath".split(
      " ",
    ),
  );
  let nodes = 0;
  for (const m of xml.matchAll(/<\/?([^\s/>]+)/gu)) {
    if (!tags.has(m[1]!)) invalid();
    if (++nodes > 100000) throw new Error("VIEW_LIMIT");
  }
  const attrs = root![1]!;
  const attr = (key: string) =>
    new RegExp("(?:^|\\s)" + key + "\\s*=\\s*([\"'])(.*?)\\1", "u").exec(
      attrs,
    )?.[2];
  const size = (value: string | undefined) => {
    if (value === undefined) return 0;
    if (/^\d+(?:\.\d+)?%$/u.test(value) && parseFloat(value) <= 100) return 0;
    if (!/^\d+(?:\.\d+)?(?:px)?$/u.test(value) || !(parseFloat(value) > 0))
      invalid();
    return Math.ceil(parseFloat(value));
  };
  const box = (attr("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/u, 5)
    .map(Number);
  const w =
      size(attr("width")) || (box.length === 4 ? Math.ceil(box[2]!) : 300),
    h = size(attr("height")) || (box.length === 4 ? Math.ceil(box[3]!) : 150);
  return { width: w, height: h };
}
function avif(bytes: Uint8Array, v: DataView) {
  const type = (at: number) =>
    String.fromCharCode(...bytes.subarray(at, at + 4));
  let width = 0,
    height = 0,
    count = 0,
    total = 0;
  function boxes(start: number, end: number, depth: number) {
    if (depth > 7) invalid();
    for (let p = start; p < end; ) {
      if (p + 8 > end || ++count > 10000) invalid();
      const n = v.getUint32(p) || end - p,
        t = type(p + 4);
      if (n < 8 || n > end - p) invalid();
      if (t === "ispe") {
        if (n < 20) invalid();
        const w = v.getUint32(p + 12),
          h = v.getUint32(p + 16);
        dimensions(w, h);
        total += w * h;
        if (total > 80000000) throw new Error("VIEW_LIMIT");
        if (w * h > width * height) {
          width = w;
          height = h;
        }
      } else if (t === "meta" || t === "iprp" || t === "ipco")
        boxes(p + (t === "meta" ? 12 : 8), p + n, depth + 1);
      else if (t === "moov") invalid();
      p += n;
    }
  }
  const length = v.getUint32(0);
  if (length < 16 || length > bytes.length || length % 4 !== 0) invalid();
  // ftyp contains a major brand, minor version and zero or more compatible brands.
  const brandCount = 1 + (length - 16) / 4;
  if (brandCount > 10000) throw new Error("VIEW_LIMIT");
  const staticBrand = 0x61766966; // avif
  const sequenceBrand = 0x61766973; // avis
  const major = v.getUint32(8);
  if (major === sequenceBrand) invalid();
  let compatible = major === staticBrand;
  for (let at = 16; at < length; at += 4) {
    const brand = v.getUint32(at);
    if (brand === sequenceBrand) invalid();
    compatible ||= brand === staticBrand;
  }
  if (!compatible) invalid();
  boxes(0, bytes.length, 0);
  if (!width || !height) invalid();
  return { width, height };
}
export function inspectMediaPreview(bytes: Uint8Array): MediaPreview {
  if (bytes.length > IMAGE_LIMIT) throw new Error("VIEW_LIMIT");
  try {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      magic = text.decode(bytes.subarray(0, 12));
    let size: { width: number; height: number },
      format: MediaPreview["format"],
      mime: string;
    if (/^GIF8[79]a/u.test(magic)) {
      format = "gif";
      mime = "image/gif";
      size = gif(bytes, v);
    } else if (magic.startsWith("BM")) {
      format = "bmp";
      mime = "image/bmp";
      const dib = v.getUint32(14, true);
      if (dib === 12)
        size = { width: v.getUint16(18, true), height: v.getUint16(20, true) };
      else if (dib >= 40 && 14 + dib <= bytes.length)
        size = {
          width: v.getInt32(18, true),
          height: Math.abs(v.getInt32(22, true)),
        };
      else return invalid();
      if (
        v.getUint32(10, true) < 14 + dib ||
        v.getUint32(10, true) >= bytes.length
      )
        invalid();
    } else if (v.getUint32(0) === 0x00000100) {
      format = "ico";
      mime = "image/x-icon";
      const n = v.getUint16(4, true);
      if (!n || n > 256 || 6 + 16 * n > bytes.length) invalid();
      size = { width: 0, height: 0 };
      for (let i = 0; i < n; i++) {
        const p = 6 + 16 * i,
          w = bytes[p] || 256,
          h = bytes[p + 1] || 256,
          len = v.getUint32(p + 8, true),
          off = v.getUint32(p + 12, true);
        if (off < 6 + 16 * n || len < 16 || off + len > bytes.length) invalid();
        if (v.getUint32(off) === 0x89504e47) {
          const head = parseImageHeader(bytes.subarray(off, off + len));
          if (head.width !== w || head.height !== h) invalid();
        } else if (
          v.getUint32(off, true) < 40 ||
          len < 40 ||
          v.getInt32(off + 4, true) !== w ||
          v.getInt32(off + 8, true) !== h * 2
        )
          invalid();
        if (w * h > size.width * size.height) size = { width: w, height: h };
      }
    } else if (
      bytes.length >= 16 &&
      text.decode(bytes.subarray(4, 8)) === "ftyp"
    ) {
      format = "avif";
      mime = "image/avif";
      size = avif(bytes, v);
    } else {
      format = "svg";
      mime = "image/svg+xml";
      size = svg(bytes);
    }
    dimensions(size.width, size.height);
    return { format, mime, ...size };
  } catch (error) {
    if (error instanceof Error && error.message === "VIEW_LIMIT") throw error;
    return invalid();
  }
}
