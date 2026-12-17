import type { NextConfig } from "next";

const nextConfig: NextConfig = {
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
