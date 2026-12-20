/** JPEG 2000 window helpers. Sentinel-2 bands are tiled JP2 files, so a field read fetches the tiles that cover the field instead of the whole 110 km scene. */

export type ComponentInfo = { ssiz: number; xRsiz: number; yRsiz: number };

export type SizInfo = {
  rsiz: number;
  xSiz: number;
  ySiz: number;
  xOsiz: number;
  yOsiz: number;
  xtSiz: number;
  ytSiz: number;
  xtOsiz: number;
  ytOsiz: number;
  components: ComponentInfo[];
};

export type TilePart = { index: number; fileOffset: number; length: number };

export type Jp2Index = {
  siz: SizInfo;
  /** Absolute file offset of the first tile-part. */
  tilesStart: number;
  /** Main-header markers other than SIZ and the tile index, each including its FF marker. */
  markers: Uint8Array[];
  tiles: TilePart[];
  indexed: boolean;
};

export type CroppedCodestream = {
  bytes: Uint8Array;
  originCol: number;
  originRow: number;
  width: number;
  height: number;
};

const TLM = 0xff55;
const SIZ = 0xff51;
const SOT = 0xff90;
const SOC = 0xff4f;
const EOC = 0xffd9;
const SKIP_INDEX = new Set([0xff55, 0xff57, 0xff60]);

export function locateCodestream(prefix: Uint8Array): number | "need-more" | null {
  if (prefix.length >= 2 && prefix[0] === 0xff && prefix[1] === 0x4f) return 0;
  let position = 0;
  while (position + 8 <= prefix.length) {
    const box = readBox(prefix, position);
    if (!box) return prefix.length < 1_048_576 ? "need-more" : null;
    if (box.end > prefix.length && box.type !== "jp2c") return "need-more";
    if (box.type === "jp2c") return box.contentStart;
    if (box.end <= position) return null;
    position = box.end;
  }
  return prefix.length < 1_048_576 ? "need-more" : null;
}

/** Reads the main header. Tile bodies are not required when a TLM marker gives their lengths. */
export function readJp2Index(filePrefix: Uint8Array): Jp2Index | "need-more" | null {
  const start = locateCodestream(filePrefix);
  if (start === "need-more") return "need-more";
  if (start == null || start < 0 || start + 2 > filePrefix.length) return start == null ? null : "need-more";
  if (filePrefix[start] !== 0xff || filePrefix[start + 1] !== 0x4f) return null;

  let position = start + 2;
  let siz: SizInfo | null = null;
  const markers: Uint8Array[] = [];
  const tlm: { index: number; length: number }[] = [];
  let sawTlm = false;

  while (position + 2 <= filePrefix.length) {
    const marker = (filePrefix[position] << 8) | filePrefix[position + 1];
    if (marker === SOT) {
      if (!siz) return null;
      const tiles = sawTlm ? tilePartsFromTlm(tlm, position) : [];
      return { siz, tilesStart: position, markers, tiles, indexed: sawTlm && tiles.length > 0 };
    }
    if (marker === EOC || marker === SOC) return null;
    if (position + 4 > filePrefix.length) return "need-more";
    const length = readU16(filePrefix, position + 2);
    if (length < 2 || position + 2 + length > filePrefix.length) return "need-more";
    const segment = filePrefix.subarray(position, position + 2 + length);
    if (marker === SIZ) {
      siz = parseSiz(filePrefix.subarray(position + 4, position + 2 + length));
      if (!siz) return null;
    } else if (marker === TLM) {
      const parts = parseTlm(filePrefix.subarray(position + 4, position + 2 + length), tlm.length);
      if (!parts) {
        sawTlm = false;
        tlm.length = 0;
      } else if (parts.length > 0) {
        sawTlm = true;
        tlm.push(...parts);
      }
    } else if (!SKIP_INDEX.has(marker)) {
      markers.push(segment);
    }
    position += 2 + length;
  }
  return "need-more";
}

export function tilesForWindow(
  siz: SizInfo,
  left: number,
  top: number,
  right: number,
  bottom: number,
): { index: number; tx: number; ty: number }[] {
  const chosen: { index: number; tx: number; ty: number }[] = [];
  const columns = tileColumns(siz);
  const rows = tileRows(siz);
  for (let ty = 0; ty < rows; ty += 1) {
    for (let tx = 0; tx < columns; tx += 1) {
      const rect = tilePixelRect(siz, tx, ty);
      if (rect.right <= left || rect.left >= right || rect.bottom <= top || rect.top >= bottom) continue;
      chosen.push({ index: ty * columns + tx, tx, ty });
    }
  }
  return chosen;
}

export function buildCroppedCodestream(
  index: Jp2Index,
  tiles: { index: number; parts: Uint8Array[] }[],
  left: number,
  top: number,
  right: number,
  bottom: number,
): CroppedCodestream | null {
  const covering = tilesForWindow(index.siz, left, top, right, bottom);
  if (covering.length === 0) return null;
  const byIndex = new Map(tiles.map((tile) => [tile.index, tile.parts]));
  const columns = new Set(covering.map((tile) => tile.tx));
  const rows = new Set(covering.map((tile) => tile.ty));
  const tx0 = Math.min(...columns);
  const tx1 = Math.max(...columns);
  const ty0 = Math.min(...rows);
  const ty1 = Math.max(...rows);
  const cropColumns = tx1 - tx0 + 1;
  const first = tilePixelRect(index.siz, tx0, ty0);
  const last = tilePixelRect(index.siz, tx1, ty1);
  const width = last.right - first.left;
  const height = last.bottom - first.top;
  if (width <= 0 || height <= 0 || width > 8192 || height > 8192) return null;

  const siz = writeSiz(croppedSiz(index.siz, tx0, ty0, tx1, ty1));
  const parts: Uint8Array[] = [Uint8Array.of(0xff, 0x4f), siz, ...index.markers];
  for (const tile of covering) {
    const bodies = byIndex.get(tile.index);
    if (!bodies || bodies.length === 0) return null;
    const isot = (tile.ty - ty0) * cropColumns + (tile.tx - tx0);
    for (const body of bodies) {
      if (body.length < 12 || body[0] !== 0xff || body[1] !== 0x90) return null;
      const copy = new Uint8Array(body);
      copy[4] = (isot >> 8) & 0xff;
      copy[5] = isot & 0xff;
      const length = copy.length;
      copy[6] = (length >>> 24) & 0xff;
      copy[7] = (length >>> 16) & 0xff;
      copy[8] = (length >>> 8) & 0xff;
      copy[9] = length & 0xff;
      parts.push(copy);
    }
  }
  parts.push(Uint8Array.of(0xff, 0xd9));
  const bytes = concat(parts);
  return { bytes, originCol: first.left, originRow: first.top, width, height };
}

function tilePartsFromTlm(parts: { index: number; length: number }[], tilesStart: number): TilePart[] {
  const tiles: TilePart[] = [];
  let cursor = tilesStart;
  for (const part of parts) {
    if (part.length < 12 || part.length > 40_000_000) return [];
    tiles.push({ index: part.index, fileOffset: cursor, length: part.length });
    cursor += part.length;
  }
  return tiles;
}

export function walkTileParts(file: Uint8Array, tilesStart: number): TilePart[] | null {
  const found: TilePart[] = [];
  let position = tilesStart;
  while (position + 2 <= file.length) {
    if (file[position] === 0xff && file[position + 1] === 0xd9) return found.length > 0 ? found : null;
    if (position + 12 > file.length || file[position] !== 0xff || file[position + 1] !== 0x90) return null;
    const index = readU16(file, position + 4);
    const length = readU32(file, position + 6);
    if (length < 12 || position + length > file.length) return null;
    found.push({ index, fileOffset: position, length });
    position += length;
  }
  return found.length > 0 ? found : null;
}

function parseTlm(body: Uint8Array, startIndex: number): { index: number; length: number }[] | null {
  if (body.length < 2) return null;
  const st = (body[1] >> 4) & 0x3;
  const sp = (body[1] >> 6) & 0x1;
  if (st === 3) return null;
  const entry = (sp + 1) * 2 + st;
  const payload = body.subarray(2);
  if (entry <= 0 || payload.length % entry !== 0) return null;
  const parts: { index: number; length: number }[] = [];
  for (let offset = 0; offset < payload.length; offset += entry) {
    let index = startIndex + parts.length;
    let cursor = offset;
    if (st > 0) {
      index = 0;
      for (let byte = 0; byte < st; byte += 1) index = (index << 8) | payload[cursor + byte];
      cursor += st;
    }
    let length = 0;
    const lengthBytes = (sp + 1) * 2;
    for (let byte = 0; byte < lengthBytes; byte += 1) length = (length << 8) | payload[cursor + byte];
    parts.push({ index, length });
  }
  return parts;
}

function parseSiz(body: Uint8Array): SizInfo | null {
  if (body.length < 36) return null;
  const components = readU16(body, 34);
  if (components < 1 || components > 8 || body.length < 36 + components * 3) return null;
  const parsed: ComponentInfo[] = [];
  for (let index = 0; index < components; index += 1) {
    const at = 36 + index * 3;
    parsed.push({ ssiz: body[at], xRsiz: body[at + 1], yRsiz: body[at + 2] });
  }
  const siz = {
    rsiz: readU16(body, 0),
    xSiz: readU32(body, 2),
    ySiz: readU32(body, 6),
    xOsiz: readU32(body, 10),
    yOsiz: readU32(body, 14),
    xtSiz: readU32(body, 18),
    ytSiz: readU32(body, 22),
    xtOsiz: readU32(body, 26),
    ytOsiz: readU32(body, 30),
    components: parsed,
  };
  if (siz.xtSiz < 1 || siz.ytSiz < 1 || siz.xSiz <= siz.xOsiz || siz.ySiz <= siz.yOsiz) return null;
  return siz;
}

function croppedSiz(siz: SizInfo, tx0: number, ty0: number, tx1: number, ty1: number): SizInfo {
  const xtOsiz = siz.xtOsiz + tx0 * siz.xtSiz;
  const ytOsiz = siz.ytOsiz + ty0 * siz.ytSiz;
  return {
    ...siz,
    xOsiz: Math.max(siz.xOsiz, xtOsiz),
    yOsiz: Math.max(siz.yOsiz, ytOsiz),
    xSiz: Math.min(siz.xSiz, siz.xtOsiz + (tx1 + 1) * siz.xtSiz),
    ySiz: Math.min(siz.ySiz, siz.ytOsiz + (ty1 + 1) * siz.ytSiz),
    xtOsiz,
    ytOsiz,
    components: siz.components.map((component) => ({ ...component })),
  };
}

function writeSiz(siz: SizInfo): Uint8Array {
  const length = 38 + siz.components.length * 3;
  const bytes = new Uint8Array(2 + length);
  bytes[0] = 0xff;
  bytes[1] = 0x51;
  writeU16(bytes, 2, length);
  writeU16(bytes, 4, siz.rsiz);
  writeU32(bytes, 6, siz.xSiz);
  writeU32(bytes, 10, siz.ySiz);
  writeU32(bytes, 14, siz.xOsiz);
  writeU32(bytes, 18, siz.yOsiz);
  writeU32(bytes, 22, siz.xtSiz);
  writeU32(bytes, 26, siz.ytSiz);
  writeU32(bytes, 30, siz.xtOsiz);
  writeU32(bytes, 34, siz.ytOsiz);
  writeU16(bytes, 38, siz.components.length);
  siz.components.forEach((component, index) => {
    const at = 40 + index * 3;
    bytes[at] = component.ssiz;
    bytes[at + 1] = component.xRsiz;
    bytes[at + 2] = component.yRsiz;
  });
  return bytes;
}

function tileColumns(siz: SizInfo): number {
  return Math.ceil((siz.xSiz - siz.xtOsiz) / siz.xtSiz);
}

function tileRows(siz: SizInfo): number {
  return Math.ceil((siz.ySiz - siz.ytOsiz) / siz.ytSiz);
}

function tilePixelRect(siz: SizInfo, tx: number, ty: number): { left: number; top: number; right: number; bottom: number } {
  const component = siz.components[0];
  const x0 = Math.max(siz.xOsiz, siz.xtOsiz + tx * siz.xtSiz);
  const y0 = Math.max(siz.yOsiz, siz.ytOsiz + ty * siz.ytSiz);
  const x1 = Math.min(siz.xSiz, siz.xtOsiz + (tx + 1) * siz.xtSiz);
  const y1 = Math.min(siz.ySiz, siz.ytOsiz + (ty + 1) * siz.ytSiz);
  return {
    left: Math.floor((x0 - siz.xOsiz) / component.xRsiz),
    top: Math.floor((y0 - siz.yOsiz) / component.yRsiz),
    right: Math.ceil((x1 - siz.xOsiz) / component.xRsiz),
    bottom: Math.ceil((y1 - siz.yOsiz) / component.yRsiz),
  };
}

function readBox(bytes: Uint8Array, position: number): { type: string; contentStart: number; end: number } | null {
  const length32 = readU32(bytes, position);
  const type = String.fromCharCode(bytes[position + 4], bytes[position + 5], bytes[position + 6], bytes[position + 7]);
  if (length32 === 1) {
    if (position + 16 > bytes.length) return null;
    const extended = readExtendedLength(bytes, position + 8);
    if (!Number.isSafeInteger(extended) || extended < 16) return null;
    return { type, contentStart: position + 16, end: position + extended };
  }
  if (length32 === 0) return { type, contentStart: position + 8, end: bytes.length };
  if (length32 < 8) return null;
  return { type, contentStart: position + 8, end: position + length32 };
}

function readU16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] * 0x1000000) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3];
}

function readExtendedLength(bytes: Uint8Array, offset: number): number {
  let value = 0;
  for (let byte = 0; byte < 8; byte += 1) value = value * 256 + bytes[offset + byte];
  return value;
}

function writeU16(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = (value >> 8) & 0xff;
  bytes[offset + 1] = value & 0xff;
}

function writeU32(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
