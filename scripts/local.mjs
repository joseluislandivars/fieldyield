import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, globSync } from "node:fs";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const port = 3457;
const url = "http://127.0.0.1:" + port;
const windows = process.platform === "win32";
const check = process.argv.includes("--check");
const next = "node_modules/next/dist/bin/next";
process.env.NEXT_TELEMETRY_DISABLED = "1";
process.env.FIELDYIELD_LOCAL_PREVIEW = "1";
// A desktop preview must never migrate a hosted database.
delete process.env.DATABASE_URL;
delete process.env.DATABASE_URL_UNPOOLED;
function npm(...args) {
  // All arguments are fixed by the launcher. npm.cmd requires a Windows shell.
  execFileSync(windows ? "npm.cmd" : "npm", args, { stdio: "inherit", shell: windows });
}

function fingerprint(patterns) {
  const hash = createHash("sha256").update(process.version + process.platform + process.arch);
  for (const file of globSync(patterns, { withFileTypes: false }).sort()) {
    hash.update(file).update(readFileSync(file));
  }
  return hash.digest("hex");
}

async function start() {
  // Reserve the port through setup to prevent two launches racing npm ci.
  const probe = createServer().unref();
  await new Promise((resolve, reject) => {
    probe.on("error", () => reject(new Error("Port " + port + " is busy. Close the previous session and try again.")));
    probe.listen(port, "127.0.0.1", resolve);
  });
  const stamp = "node_modules/.installed-local";
  const dependencies = fingerprint(["package*.json", "scripts/copy-*.mjs"]);
  if (!existsSync(next) || !existsSync(stamp) || readFileSync(stamp, "utf8") !== dependencies) {
    console.log("Installing packages. The first launch may take a few minutes.");
    npm("ci", "--no-audit", "--no-fund", "--include=dev");
    writeFileSync(stamp, dependencies);
  }
  const build = ".next/.built-local";
  const source = fingerprint(["package*.json", "*.config.*", "tsconfig.json", "{app,lib,components,hooks,types,scripts,data}/**/*.*"]);
  if (!existsSync(".next/BUILD_ID") || !existsSync(build) || readFileSync(build, "utf8") !== source) {
    npm("run", "build");
    writeFileSync(build, source);
  }
  await new Promise(resolve => probe.close(resolve));
  const server = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", String(port)], { stdio: "inherit" });
  const stop = () => server.kill();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  for (let i = 0; i < 120 && server.exitCode === null && !server.signalCode; i++) {
    await delay(500);
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) }).catch(() => null);
    if (!response?.ok) continue;
    const html = await response.text();
    if (!html.toLowerCase().includes("fieldyield")) break;
    console.log("Ready at " + url + " — keep this window open. Press Ctrl+C to stop.");
    if (check) stop();
    else if (!process.argv.includes("--no-open")) {
      const opener = windows ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open";
      spawn(opener, windows ? ["url.dll,FileProtocolHandler", url] : [url], { stdio: "ignore" })
        .on("error", () => console.log("Open " + url + " in your browser."));
    }
    return;
  }
  stop();
  throw new Error("The local server did not start. Check the messages above.");
}

start().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
