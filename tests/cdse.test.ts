import { describe, expect, it } from "vitest";
import { cdseConfigured, cdseReflectanceOffset, eodataObjectKey, processingBaseline, safeCdseDiagnostic } from "@/lib/cdse";
import { notice } from "@/lib/notices";
import { tilesForWindow, type SizInfo } from "@/lib/jp2";
import { sentinelCounty } from "./real-data";

const RED_KEY = "Sentinel-2/MSI/L2A/2025/06/19/S2B_MSIL2A_20250619T165849_N0511_R069_T14RQS_20250619T215706.SAFE/GRANULE/L2A_T14RQS_A043281_20250619T171528/IMG_DATA/R10m/T14RQS_20250619T165849_B04_10m.jp2";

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
    expect(eodataObjectKey(`s3://eodata/${RED_KEY.replace("R10m/T14RQS_20250619T165849_B04_10m.jp2", "R20m/T14RQS_20250619T165849_B05_20m.jp2")}`)).toBe(RED_KEY.replace("R10m/T14RQS_20250619T165849_B04_10m.jp2", "R20m/T14RQS_20250619T165849_B05_20m.jp2"));
    expect(eodataObjectKey(`s3://eodata/${RED_KEY.replace("R10m/T14RQS_20250619T165849_B04_10m.jp2", "R20m/T14RQS_20250619T165849_B06_20m.jp2")}`)).toBe(RED_KEY.replace("R10m/T14RQS_20250619T165849_B04_10m.jp2", "R20m/T14RQS_20250619T165849_B06_20m.jp2"));
    expect(eodataObjectKey(`s3://eodata/${RED_KEY.replace("B04", "B02")}`)).toBe(RED_KEY.replace("B04", "B02"));
    expect(eodataObjectKey(`s3://eodata/${RED_KEY.replace("B04", "B03")}`)).toBe(RED_KEY.replace("B04", "B03"));
    const sclKey = RED_KEY.replace("R10m/T14RQS_20250619T165849_B04_10m.jp2", "R20m/T14RQS_20250619T165849_SCL_20m.jp2");
    expect(eodataObjectKey(`s3://eodata/${sclKey}`)).toBe(sclKey);
    expect(eodataObjectKey("https://download.dataspace.copernicus.eu/odata/v1/Products")).toBeNull();
    expect(eodataObjectKey("s3://other/Sentinel-2/MSI/L2A/2022/03/22/tile_B04_10m.jp2")).toBeNull();
    expect(eodataObjectKey(`s3://eodata/Sentinel-2/../../${RED_KEY}`)).toBeNull();
  });
});

describe("Copernicus reflectance offset", () => {
  it("applies the baseline 04.00 offset once", () => {
    const product = "S2B_MSIL2A_20250619T165849_N0511_R069_T14RQS_20250619T215706";
    expect(processingBaseline(product)).toBeCloseTo(5.11, 5);
    expect(cdseReflectanceOffset(product, -0.1)).toBe(-0.1);
    expect(cdseReflectanceOffset(product, 0)).toBe(-0.1);
    expect(cdseReflectanceOffset("S2B_MSIL2A_20220205T170459_N0400_R069_T14RQS_20220205T205337", null)).toBe(-0.1);
    expect(cdseReflectanceOffset("S2A_MSIL2A_20220121T170621_N0301_R069_T14RQS_20220121T194921", -0.1)).toBe(0);
    expect(cdseReflectanceOffset("no-baseline", -0.1)).toBe(-0.1);
    expect(cdseReflectanceOffset("no-baseline", 0)).toBe(0);
    const offset = cdseReflectanceOffset(product, -0.1);
    const pixel = sentinelCounty.june.pixels.find((row) => row.scl === 4)!;
    const red = pixel.red * 0.0001 + offset;
    const nir = pixel.nir * 0.0001 + offset;
    expect((nir - red) / (nir + red)).toBeGreaterThan(-1);
    expect(red).toBeCloseTo(pixel.red * 0.0001 - 0.1, 6);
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

describe("JPEG 2000 tiles", () => {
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
