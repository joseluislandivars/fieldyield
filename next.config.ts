import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { NextConfig } from "next";
import { APP_COMMIT } from "./lib/app-commit";

function shortCommit() {
  try {
    const fromGit = execSync("git rev-parse --short=7 HEAD", { encoding: "utf8" }).trim();
    if (fromGit) return fromGit;
  } catch {
    // The published build has no git checkout.
  }
  return APP_COMMIT;
}

const version = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version as string;

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_APP_VERSION: version,
    NEXT_PUBLIC_APP_COMMIT: shortCommit(),
  },
  serverExternalPackages: ["geotiff", "proj4", "@aws-sdk/client-s3", "@cornerstonejs/codec-openjpeg"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "geolocation=(self)" },
        ],
      },
    ];
  },
};

export default nextConfig;
