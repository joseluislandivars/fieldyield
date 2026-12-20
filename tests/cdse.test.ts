import { describe, expect, it } from "vitest";
import { cdseConfigured, cdseReflectanceOffset, eodataObjectKey, processingBaseline, safeCdseDiagnostic, unpackDecodedSamples } from "@/lib/cdse";
import { notice } from "@/lib/notices";
import { buildCroppedCodestream, readJp2Index, tilesForWindow, type SizInfo } from "@/lib/jp2";

const RED_KEY = "Sentinel-2/MSI/L2A_N0500/2022/03/22/S2A_MSIL2A_20220322T170001_N0510_R069_T14RPR_20240526T014726.SAFE/GRANULE/L2A_T14RPR_A035244_20220322T170817/IMG_DATA/R10m/T14RPR_20220322T170001_B04_10m.jp2";

describe("Copernicus keys", () => {
  it("keeps Copernicus fallback unavailable until both keys are set", () => {
    const previousAccess = process.env.CDSE_S3_ACCESS_KEY;
    const previousSecret = process.env.CDSE_S3_SECRET_KEY;
    try {
      delete process.env.CDSE_S3_ACCESS_KEY;
      delete process.env.CDSE_S3_SECRET_KEY;
      expect(cdseConfigured()).toBe(false);
      process.env.CDSE_S3_ACCESS_KEY = "test-access";
      expect(cdseConfigured()).toBe(false);
      process.env.CDSE_S3_SECRET_KEY = "   ";
      expect(cdseConfigured()).toBe(false);
      process.env.CDSE_S3_SECRET_KEY = "test-secret";
      expect(cdseConfigured()).toBe(true);
    } finally {
      restore("CDSE_S3_ACCESS_KEY", previousAccess);
      restore("CDSE_S3_SECRET_KEY", previousSecret);
    }
  });

  it("accepts only Sentinel-2 eodata band keys", () => {
    expect(eodataObjectKey(`s3://eodata/${RED_KEY}`)).toBe(RED_KEY);
    expect(eodataObjectKey(`s3://eodata/${RED_KEY.replace("B04", "B08")}`)).toBe(RED_KEY.replace("B04", "B08"));
    expect(eodataObjectKey(`s3://eodata/${RED_KEY.replace("R10m/T14RPR_20220322T170001_B04_10m.jp2", "R20m/T14RPR_20220322T170001_B05_20m.jp2")}`)).toBe(RED_KEY.replace("R10m/T14RPR_20220322T170001_B04_10m.jp2", "R20m/T14RPR_20220322T170001_B05_20m.jp2"));
    expect(eodataObjectKey(`s3://eodata/${RED_KEY.replace("R10m/T14RPR_20220322T170001_B04_10m.jp2", "R20m/T14RPR_20220322T170001_B06_20m.jp2")}`)).toBe(RED_KEY.replace("R10m/T14RPR_20220322T170001_B04_10m.jp2", "R20m/T14RPR_20220322T170001_B06_20m.jp2"));
    expect(eodataObjectKey(`s3://eodata/${RED_KEY.replace("B04", "B02")}`)).toBe(RED_KEY.replace("B04", "B02"));
    expect(eodataObjectKey(`s3://eodata/${RED_KEY.replace("B04", "B03")}`)).toBe(RED_KEY.replace("B04", "B03"));
    const sclKey = RED_KEY.replace("R10m/T14RPR_20220322T170001_B04_10m.jp2", "R20m/T14RPR_20220322T170001_SCL_20m.jp2");
    expect(eodataObjectKey(`s3://eodata/${sclKey}`)).toBe(sclKey);
    expect(eodataObjectKey("https://download.dataspace.copernicus.eu/odata/v1/Products")).toBeNull();
    expect(eodataObjectKey("s3://other/Sentinel-2/MSI/L2A/2022/03/22/tile_B04_10m.jp2")).toBeNull();
    expect(eodataObjectKey(`s3://eodata/Sentinel-2/../../${RED_KEY}`)).toBeNull();
  });
});

describe("Copernicus reflectance offset", () => {
  it("applies the baseline 04.00 offset once", () => {
    const product = "S2A_MSIL2A_20220322T170001_N0510_R069_T14RPR_20240526T014726";
    expect(processingBaseline(product)).toBeCloseTo(5.1, 5);
    expect(cdseReflectanceOffset(product, -0.1)).toBe(-0.1);
    expect(cdseReflectanceOffset(product, 0)).toBe(-0.1);
    expect(cdseReflectanceOffset("S2A_MSIL2A_20190101T000000_N0400_R069_T14RPR_20190101T000000", null)).toBe(-0.1);
    expect(cdseReflectanceOffset("S2A_MSIL2A_20170101T000000_N0301_R069_T14RPR_20170101T000000", -0.1)).toBe(0);
    expect(cdseReflectanceOffset("no-baseline", -0.1)).toBe(-0.1);
    expect(cdseReflectanceOffset("no-baseline", 0)).toBe(0);
    const offset = cdseReflectanceOffset(product, -0.1);
    const red = 2132 * 0.0001 + offset;
    const nir = 2732 * 0.0001 + offset;
    expect((nir - red) / (nir + red)).toBeCloseTo(0.209, 2);
    expect(red).toBeCloseTo(0.1132, 4);
  });
});

describe("Copernicus read diagnostic", () => {
  it("names an S3 status and code without a signed URL or key", () => {
    const error = Object.assign(new Error("GET https://eodata.dataspace.copernicus.eu/eodata/secret?X-Amz-Signature=abc failed"), {
      name: "AccessDenied",
      Code: "AccessDenied",
      $metadata: { httpStatusCode: 403 },
    });
    const text = safeCdseDiagnostic(error, "s3-header", "B04");
    expect(text).toContain("s3");
    expect(text).toContain("stage s3-header");
    expect(text).toContain("band B04");
    expect(text).toContain("HTTP 403");
    expect(text).toContain("code AccessDenied");
    expect(text).not.toContain("https://");
    expect(text).not.toContain("X-Amz-Signature");
    expect(text).not.toContain("abc");
  });

  it("names a timeout, a decoder failure, and a memory error", () => {
    expect(safeCdseDiagnostic(Object.assign(new Error("timeout"), { name: "TimeoutError" }), "scene-read", "unknown")).toContain("timeout");
    expect(safeCdseDiagnostic(Object.assign(new Error("Aborted"), { name: "RuntimeError", code: "wasm-load" }), "decoder-load", "B02")).toContain("decoder");
    expect(safeCdseDiagnostic(new RangeError("Array buffer allocation failed"), "decoder-decode", "B08")).toContain("memory");
  });

  it("keeps the pixel-read diagnostic in the translated notice", () => {
    const text = "Copernicus scenes were found, but the field pixels could not be read. decoder; stage decoder-load; band B02; code ERR_MODULE_NOT_FOUND";
    expect(notice(text, "EN")).toBe(text);
    expect(notice(text, "ES")).toContain("decoder; stage decoder-load; band B02");
    expect(notice(text, "ES")).not.toContain("claves");
  });
});

describe("Copernicus sample unpacking", () => {
  it("unpacks 15-bit and other 9 to 16 bit samples as 16-bit values", () => {
    const bytes = Uint8Array.of(0x34, 0x12, 0xff, 0x7f);
    for (const bits of [9, 15, 16]) {
      const samples = unpackDecodedSamples(bytes, 2, bits, false);
      expect(Array.from(samples ?? [])).toEqual([0x1234, 0x7fff]);
    }
    expect(unpackDecodedSamples(bytes, 2, 7, false)).toBeNull();
    expect(unpackDecodedSamples(bytes, 2, 17, false)).toBeNull();
  });
});

describe("JPEG 2000 tiles", () => {
  it("keeps the tile that covers the field", () => {
    const file = sampleJp2();
    const indexed = readJp2Index(file);
    expect(indexed).not.toBe("need-more");
    if (indexed === "need-more" || indexed == null) throw new Error("index");
    expect(indexed.indexed).toBe(true);
    expect(indexed.tiles).toHaveLength(2);
    expect(indexed.tiles[1]?.fileOffset).toBe((indexed.tiles[0]?.fileOffset ?? 0) + 16);
    expect(readJp2Index(file.subarray(0, 40))).toBe("need-more");
    const right = tilesForWindow(indexed.siz, 1100, 0, 1500, 100);
    expect(right.map((tile) => tile.index)).toEqual([1]);
    const tile = file.subarray(indexed.tiles[1].fileOffset, indexed.tiles[1].fileOffset + indexed.tiles[1].length);
    const crop = buildCroppedCodestream(indexed, [{ index: 1, parts: [tile] }], 1100, 0, 1500, 100);
    expect(crop?.originCol).toBe(1024);
    expect(crop?.width).toBe(1024);
    expect(crop?.height).toBe(1024);
    expect(crop?.bytes[8]).toBe(0);
    expect(crop?.bytes[9]).toBe(0);
    expect(crop?.bytes[10]).toBe(0x08);
    expect(crop?.bytes[11]).toBe(0x00);
    expect(crop?.bytes.includes(0xb1)).toBe(true);
    expect(crop?.bytes.includes(0xa1)).toBe(false);
  });

  it("selects one 1024 tile inside a Sentinel-2 scene", () => {
    const siz: SizInfo = {
      rsiz: 0,
      xSiz: 10980,
      ySiz: 10980,
      xOsiz: 0,
      yOsiz: 0,
      xtSiz: 1024,
      ytSiz: 1024,
      xtOsiz: 0,
      ytOsiz: 0,
      components: [{ ssiz: 15, xRsiz: 1, yRsiz: 1 }],
    };
    expect(tilesForWindow(siz, 5130, 20, 5200, 90).map((tile) => tile.index)).toEqual([5]);
    expect(tilesForWindow(siz, 10240, 0, 10900, 40).map((tile) => tile.index)).toEqual([10]);
  });
});

function restore(name: "CDSE_S3_ACCESS_KEY" | "CDSE_S3_SECRET_KEY", value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function sampleJp2(): Uint8Array {
  const siz = sizMarker({
    rsiz: 0,
    xSiz: 2048,
    ySiz: 1024,
    xOsiz: 0,
    yOsiz: 0,
    xtSiz: 1024,
    ytSiz: 1024,
    xtOsiz: 0,
    ytOsiz: 0,
    components: [{ ssiz: 15, xRsiz: 1, yRsiz: 1 }],
  });
  const cod = marker(0xff52, new Uint8Array(10));
  const tlmBody = new Uint8Array(2 + 12);
  tlmBody[1] = 0x60;
  writeU16(tlmBody, 2, 0);
  writeU32(tlmBody, 4, 16);
  writeU16(tlmBody, 8, 1);
  writeU32(tlmBody, 10, 16);
  const tlm = marker(0xff55, tlmBody);
  const tile0 = tilePart(0, [0xa1, 0xa2, 0xa3, 0xa4]);
  const tile1 = tilePart(1, [0xb1, 0xb2, 0xb3, 0xb4]);
  const codestream = concat([Uint8Array.of(0xff, 0x4f), siz, cod, tlm, tile0, tile1, Uint8Array.of(0xff, 0xd9)]);
  const signature = Uint8Array.of(0x00, 0x00, 0x00, 0x0c, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a);
  const ftyp = box("ftyp", Uint8Array.of(0x6a, 0x70, 0x32, 0x20, 0x00, 0x00, 0x00, 0x00));
  return concat([signature, ftyp, box("jp2c", codestream)]);
}

function tilePart(index: number, payload: number[]): Uint8Array {
  const bytes = new Uint8Array(12 + payload.length);
  bytes[0] = 0xff;
  bytes[1] = 0x90;
  bytes[3] = 10;
  bytes[4] = (index >> 8) & 0xff;
  bytes[5] = index & 0xff;
  const length = bytes.length;
  bytes[6] = (length >>> 24) & 0xff;
  bytes[7] = (length >>> 16) & 0xff;
  bytes[8] = (length >>> 8) & 0xff;
  bytes[9] = length & 0xff;
  bytes[11] = 1;
  bytes.set(payload, 12);
  return bytes;
}

function sizMarker(siz: SizInfo): Uint8Array {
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

function marker(code: number, body: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(4 + body.length);
  bytes[0] = (code >> 8) & 0xff;
  bytes[1] = code & 0xff;
  writeU16(bytes, 2, body.length + 2);
  bytes.set(body, 4);
  return bytes;
}

function box(type: string, content: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(8 + content.length);
  writeU32(bytes, 0, bytes.length);
  bytes.set(new TextEncoder().encode(type), 4);
  bytes.set(content, 8);
  return bytes;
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
