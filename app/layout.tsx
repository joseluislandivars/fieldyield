import type { Metadata, Viewport } from "next";
import { LocalServerStatus } from "@/components/local-server-status";
import "./globals.css";

// A unique script nonce is generated on every document request.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "FieldYield",
  description: "Estimate yield from Sentinel-2 imagery and past harvests. Tested only on cotton.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#d5d8dc",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <LocalServerStatus />
        {children}
      </body>
    </html>
  );
}
