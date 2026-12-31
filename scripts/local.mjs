import { spawn, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, globSync, unlinkSync } from "node:fs";
import { connect, createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import { localPort } from "./port.mjs";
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
  // Keep concurrent double-clicks from running two installs in the same folder.
  const lock = createServer();
  const key = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 16);
  const socket = windows ? "\\\\.\\pipe\\setup-" + key : "/tmp/setup-" + key + ".sock";
  const openError = () => new Error("This folder is already open. Check the other terminal window.");
  const listen = () => new Promise((resolve, reject) => {
    const fail = () => reject(openError());
    lock.once("error", fail);
    lock.listen(socket, () => { lock.off("error", fail); lock.unref(); resolve(); });
  });
  try {
    await listen();
  } catch (error) {
    if (windows) throw error;
    const live = await new Promise((resolve) => {
      const probe = connect(socket);
      probe.once("connect", () => { probe.end(); resolve(true); });
      probe.once("error", () => resolve(false));
    });
    if (live) throw openError();
    try { unlinkSync(socket); } catch { /* The stale lock is already gone. */ }
    await listen();
  }
  const release = () => {
    lock.close();
    if (!windows) try { unlinkSync(socket); } catch { /* The lock file is already gone. */ }
  };
  process.once("exit", release);
  const stamp = "node_modules/.installed-local";
  const dependencies = fingerprint(["package*.json", "scripts/copy-*.mjs"]);
  if (!existsSync(next) || !existsSync(stamp) || readFileSync(stamp, "utf8") !== dependencies) {
    console.log("Installing packages. The first launch may take a few minutes.");
    npm("ci", "--no-audit", "--no-fund", "--include=dev");
    writeFileSync(stamp, dependencies);
  }
  const build = ".next/.built-local";
  let commit = "";
  try { commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(); } catch { /* The local folder may have no git checkout. */ }
  const source = fingerprint(["package*.json", "*.config.*", "proxy.ts", "tsconfig.json", "{app,lib,components,hooks,types,scripts,data}/**/*.*"]) + commit;
  if (!existsSync(".next/BUILD_ID") || !existsSync(build) || readFileSync(build, "utf8") !== source) {
    npm("run", "build");
    writeFileSync(build, source);
  }
  const requested = Number(process.env.FIELDYIELD_PORT);
  const port = await localPort(Number.isInteger(requested) && requested > 0 ? requested : 3457);
  const url = "http://127.0.0.1:" + port;
  process.env.FIELDYIELD_PREVIEW_KEY = randomBytes(32).toString("hex");
  const server = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", String(port)], { stdio: "inherit" });
  const stop = () => {
    if (server.exitCode === null && !server.killed) server.kill("SIGTERM");
    release();
    process.exit(0);
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  process.once("SIGHUP", stop);
  for (let i = 0; i < 120 && server.exitCode === null && !server.signalCode; i++) {
    await delay(500);
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) }).catch(() => null);
    if (!response?.ok) continue;
    const html = await response.text();
    if (!html.toLowerCase().includes("fieldyield")) break;
    if (check) {
      try {
        const cookie = response.headers.getSetCookie().find(value => value.startsWith("fy-preview="));
        if (!cookie) throw new Error("No local guest cookie.");
        // An empty query exercises the guest guard without contacting the geocoder.
        const probe = await fetch(url + "/api/geocode", {
          headers: { cookie: cookie.split(";")[0], "sec-fetch-site": "same-origin" },
          signal: AbortSignal.timeout(5000),
        });
        if (!probe.ok || !Array.isArray((await probe.json()).places)) throw new Error("Local guest check failed.");
      } finally {
        stop();
      }
      console.log("FieldYield page and guest API ready at " + url);
      return;
    }
    console.log("Ready at " + url + " — keep this window open. Press Ctrl+C to stop.");
    if (!process.argv.includes("--no-open")) {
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
