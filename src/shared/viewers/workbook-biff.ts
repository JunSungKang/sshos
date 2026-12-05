// MS-CFB sections 2.2–2.6. Read only the root Workbook/Book stream.
// Sector references and allocations are bounded by the bytes actually received.
const END = -2,
  FREE = -1;
function invalid(): never {
  throw new Error("VIEW_FORMAT_UNSUPPORTED");
}
const dataView = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function chain(
  start: number,
  next: (index: number) => number,
  block: (index: number) => Uint8Array,
  unit: number,
  capacity: number,
  length?: number,
) {
  if (length !== undefined && (length < 0 || length > capacity * unit))
    invalid();
  const max = length === undefined ? capacity : Math.ceil(length / unit);
  const parts: Uint8Array[] = [],
    visited = new Set<number>();
  for (let i = start; i !== END; i = next(i)) {
    if (i < 0 || i >= capacity || visited.has(i) || parts.length === max)
      invalid();
    visited.add(i);
    parts.push(block(i));
  }
  if (length !== undefined && parts.length !== max) invalid();
  const output = new Uint8Array(length ?? parts.length * unit);
  for (const [n, part] of parts.entries())
    output.set(part.subarray(0, output.length - n * unit), n * unit);
  return output;
}

export function readWorkbookStream(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const header = dataView(bytes),
    u16 = (p: number) => header.getUint16(p, true),
    i32 = (p: number) => header.getInt32(p, true);
  const version = u16(26),
    shift = u16(30);
  if (
    (version !== 3 && version !== 4) ||
    shift !== (version === 3 ? 9 : 12) ||
    u16(28) !== 0xfffe ||
    u16(32) !== 6 ||
    i32(56) !== 4096
  )
    invalid();
  const width = 1 << shift,
    sectors = bytes.length / width - 1,
    words = width / 4;
  if (!Number.isInteger(sectors) || sectors < 2) invalid();
  const sector = (i: number) => {
    if (i < 0 || i >= sectors) invalid();
    return bytes.subarray((i + 1) * width, (i + 2) * width);
  };
  const fatCount = i32(44),
    chunks = i32(72);
  if (
    fatCount < Math.ceil(sectors / words) ||
    fatCount > sectors ||
    chunks < 0 ||
    chunks > sectors
  )
    invalid();
  const fatIds: number[] = [],
    reserved = new Set<number>();
  function reserve(i: number) {
    if (i < 0 || i >= sectors || reserved.has(i)) invalid();
    reserved.add(i);
  }
  function add(i: number) {
    if (i === FREE) return;
    reserve(i);
    if (fatIds.length === fatCount) invalid();
    fatIds.push(i);
  }
  for (let p = 76; p < 512; p += 4) add(i32(p));
  let difat = i32(68);
  for (let n = 0; n < chunks; n++) {
    reserve(difat);
    const page = dataView(sector(difat));
    for (let p = 0; p < width - 4; p += 4) add(page.getInt32(p, true));
    difat = page.getInt32(width - 4, true);
  }
  if ((difat !== END && difat !== FREE) || fatIds.length !== fatCount)
    invalid();
  const pages = fatIds.map((i) => dataView(sector(i)));
  const fat = (i: number) =>
    pages[Math.floor(i / words)]!.getInt32((i % words) * 4, true);
  const normal = (i: number, length?: number) =>
    chain(
      i,
      fat,
      (n) => {
        if (reserved.has(n)) invalid();
        return sector(n);
      },
      width,
      sectors,
      length,
    );
  const dir = normal(i32(48)),
    directory = dataView(dir);
  if (dir.length < 128 || dir[66] !== 5) invalid();
  const value = (offset: number) => directory.getInt32(offset, true);
  const size = (at: number) => {
    if (version === 4 && directory.getUint32(at + 124, true) !== 0) invalid();
    return directory.getUint32(at + 120, true);
  };
  const names = new TextDecoder("utf-16le", { fatal: true }),
    pending = [value(76)],
    visited = new Set<number>();
  let entry = -1,
    priority = 0;
  while (pending.length) {
    const id = pending.pop()!;
    if (id === FREE) continue;
    if (id <= 0 || id >= dir.length / 128 || visited.has(id)) invalid();
    visited.add(id);
    const at = id * 128;
    pending.push(value(at + 68), value(at + 72));
    if (dir[at + 66] !== 2) continue;
    const chars = directory.getUint16(at + 64, true);
    if (
      chars < 2 ||
      chars > 64 ||
      chars % 2 ||
      directory.getUint16(at + chars - 2, true)
    )
      invalid();
    const name = names.decode(dir.subarray(at, at + chars - 2)).toLowerCase();
    if (name === "encryptioninfo" || name === "encryptedpackage") invalid();
    const rank = name === "workbook" ? 2 : name === "book" ? 1 : 0;
    if (rank > priority) {
      entry = at;
      priority = rank;
    } else if (rank && rank === priority) invalid();
  }
  if (entry < 0) invalid();
  const length = size(entry),
    start = value(entry + 116);
  let workbook: Uint8Array<ArrayBuffer>;
  if (length >= 4096) workbook = normal(start, length);
  else {
    const root = normal(value(116), size(0)),
      mini = dataView(normal(i32(60), i32(64) * width));
    const capacity = Math.min(
      Math.floor(root.length / 64),
      mini.byteLength / 4,
    );
    workbook = chain(
      start,
      (i) => mini.getInt32(i * 4, true),
      (i) => root.subarray(i * 64, (i + 1) * 64),
      64,
      capacity,
      length,
    );
  }
  // BIFF5/8 BOF for workbook globals. Other OLE documents aren't spreadsheets.
  const biff = dataView(workbook);
  if (
    workbook.length < 8 ||
    biff.getUint16(0, true) !== 0x0809 ||
    biff.getUint16(6, true) !== 5
  )
    invalid();
  return workbook;
}
