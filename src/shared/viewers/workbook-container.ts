import { WORKBOOK_EXPANDED } from "./preview-policy";

function invalid(): never {
  throw new Error("VIEW_FORMAT_UNSUPPORTED");
}
function limited(): never {
  throw new Error("VIEW_LIMIT");
}
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const b of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ b) & 255]!;
  return (crc ^ 0xffffffff) >>> 0;
}
type Member = {
  name: Uint8Array;
  payload: Uint8Array;
  method: number;
  length: number;
  crc: number;
};
/** Rebuild a stored ZIP from verified actual output so the spreadsheet parser never inflates untrusted entries. */
export async function boundedWorkbookZip(
  bytes: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (a: number) => view.getUint16(a, true),
    u32 = (a: number) => view.getUint32(a, true);
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length)
      break;
  }
  if (
    end < 0 ||
    end < Math.max(0, bytes.length - 65557) ||
    u16(end + 4) ||
    u16(end + 6) ||
    u16(end + 8) !== u16(end + 10)
  )
    invalid();
  let at = u32(end + 16),
    total = 0,
    storeBytes = 22;
  if (at + u32(end + 12) !== end) invalid();
  const count = u16(end + 10),
    startCentral = at;
  if (count > 8192) limited();
  const members: Member[] = [],
    names = new Set<string>();
  const text = new TextDecoder("utf-8", { fatal: true });
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || u32(at) !== 0x02014b50) invalid();
    const method = u16(at + 10),
      flags = u16(at + 8),
      crc = u32(at + 16),
      compressed = u32(at + 20),
      length = u32(at + 24),
      nameLen = u16(at + 28),
      extra = u16(at + 30),
      comment = u16(at + 32),
      local = u32(at + 42);
    if (
      (flags & ~0x080e) !== 0 ||
      ![0, 8].includes(method) ||
      u16(at + 34) !== 0 ||
      !nameLen ||
      nameLen > 1024
    )
      invalid();
    const name = bytes.subarray(at + 46, at + 46 + nameLen),
      key = text.decode(name);
    if (
      key.startsWith("/") ||
      key.includes("\\") ||
      key.includes("\0") ||
      key.split("/").some((s) => s === ".." || s === ".") ||
      names.has(key.toLowerCase())
    )
      invalid();
    names.add(key.toLowerCase());
    at += 46 + nameLen + extra + comment;
    if (
      at > end ||
      local + 30 > startCentral ||
      u32(local) !== 0x04034b50 ||
      u16(local + 6) !== flags ||
      u16(local + 8) !== method ||
      u16(local + 26) !== nameLen ||
      (!(flags & 8) &&
        (u32(local + 14) !== crc ||
          u32(local + 18) !== compressed ||
          u32(local + 22) !== length))
    )
      invalid();
    const data = local + 30 + nameLen + u16(local + 28);
    if (
      data + compressed > startCentral ||
      name.some((v, n) => v !== bytes[local + 30 + n])
    )
      invalid();
    total += length;
    if (total > WORKBOOK_EXPANDED) limited();
    storeBytes += 76 + nameLen * 2 + length;
    members.push({
      name,
      payload: bytes.subarray(data, data + compressed),
      method,
      length,
      crc,
    });
  }
  if (
    at !== end ||
    !names.has("[content_types].xml") ||
    !names.has("xl/workbook.xml")
  )
    invalid();
  const result = new Uint8Array(storeBytes),
    out = new DataView(result.buffer);
  let loc = 0,
    central = members.reduce((n, m) => n + 30 + m.name.length + m.length, 0);
  const directory = central;
  for (const m of members) {
    const data = loc + 30 + m.name.length,
      decoded = result.subarray(data, data + m.length);
    if (m.method === 0) {
      if (m.payload.length !== m.length) invalid();
      decoded.set(m.payload);
    } else {
      const input = m.payload.slice();
      const reader = new Blob([input])
        .stream()
        .pipeThrough(new DecompressionStream("deflate-raw"))
        .getReader();
      let offset = 0;
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          if (offset + part.value.length > m.length) {
            await reader.cancel();
            limited();
          }
          decoded.set(part.value, offset);
          offset += part.value.length;
        }
      } finally {
        reader.releaseLock();
      }
      if (offset !== m.length) invalid();
    }
    if (crc32(decoded) !== m.crc) invalid();
    out.setUint32(loc, 0x04034b50, true);
    out.setUint16(loc + 4, 20, true);
    out.setUint16(loc + 6, 0x800, true);
    out.setUint32(loc + 14, m.crc, true);
    out.setUint32(loc + 18, m.length, true);
    out.setUint32(loc + 22, m.length, true);
    out.setUint16(loc + 26, m.name.length, true);
    result.set(m.name, loc + 30);
    out.setUint32(central, 0x02014b50, true);
    out.setUint16(central + 4, 20, true);
    result.set(result.subarray(loc + 4, loc + 28), central + 6);
    out.setUint32(central + 42, loc, true);
    result.set(m.name, central + 46);
    loc = data + m.length;
    central += 46 + m.name.length;
  }
  out.setUint32(central, 0x06054b50, true);
  out.setUint16(central + 8, count, true);
  out.setUint16(central + 10, count, true);
  out.setUint32(central + 12, central - directory, true);
  out.setUint32(central + 16, directory, true);
  return result;
}
