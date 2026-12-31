import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { NextConfig } from "next";

function shortCommit() {
  const commit = execSync("node scripts/resolve-app-commit.mjs", { encoding: "utf8" }).trim();
  if (!/^[0-9a-f]{7}$/.test(commit)) {
    throw new Error("Could not resolve the short commit for this build.");
  }
  return commit;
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
