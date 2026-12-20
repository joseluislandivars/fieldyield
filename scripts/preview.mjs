import { randomBytes } from "node:crypto";

// Keep the development and production previews loopback-only on Windows and Unix.
process.env.FIELDYIELD_LOCAL_PREVIEW = "1";
process.env.FIELDYIELD_PREVIEW_KEY = randomBytes(32).toString("hex");
process.argv.splice(2, process.argv.length - 2, process.argv[2] === "dev" ? "dev" : "start", "-H", "127.0.0.1", "-p", "3457");
await import("next/dist/bin/next");
