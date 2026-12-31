import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it } from "vitest";
import { countyPolygon } from "./real-data";
import { countyYields } from "./calhoun";

const chromePath = "/usr/bin/google-chrome";

function launchLocal(port?: number) {
  const child = spawn(process.execPath, ["scripts/local.mjs", "--no-open"], {
    cwd: process.cwd(),
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, FIELDYIELD_PORT: port ? String(port) : "", CI: "1" },
  });
  let output = "";
  child.stdout?.on("data", (chunk) => { output += chunk; });
  child.stderr?.on("data", (chunk) => { output += chunk; });
  return {
    child,
    ready: async () => {
      const started = Date.now();
      while (Date.now() - started < 120_000) {
        const match = output.match(/Ready at (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) return match[1];
        if (child.exitCode !== null) throw new Error(output || "The local server exited.");
        await delay(250);
      }
      throw new Error(output || "The local server did not start.");
    },
  };
}

function stopLocal(child: ChildProcess) {
  if (!child.pid) return;
  try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill("SIGTERM"); }
}

async function waitFor(check: () => Promise<boolean>, timeoutMs: number) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return;
    await delay(200);
  }
  throw new Error("Timed out waiting for the local page.");
}

const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) stopLocal(child);
});

it("shows the stopped banner after the local server exits and clears it after restart", async () => {
  const first = launchLocal();
  children.push(first.child);
  const url = await first.ready();
  const port = Number(new URL(url).port);
  const health = await fetch(url + "/api/local-health");
  expect(health.headers.get("cache-control")).toBe("no-store");
  expect(await health.json()).toEqual({ ok: true, app: "FieldYield", version: "1.1.4" });

  const debugPort = 9334;
  const profile = mkdtempSync(path.join(tmpdir(), "fieldyield-status-"));
  const chrome = spawn(chromePath, [
    "--headless=new", "--disable-gpu", "--no-sandbox", "--enable-unsafe-swiftshader",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ], { stdio: "ignore" });
  children.push(chrome);

  const page = await openPage(debugPort);
  await page.send("Page.navigate", { url });
  await waitFor(async () => (await page.eval("document.title")) === "FieldYield", 20_000);
  await delay(1000);
  expect(await page.eval("document.querySelector('[role=alert][aria-live=assertive]') === null")).toBe(true);

  const boundary = path.join(profile, "calhoun-county.geojson");
  writeFileSync(boundary, JSON.stringify(countyPolygon));
  await page.eval(`document.querySelector('[aria-label="Upload an area"]').click()`);
  await waitFor(async () => await page.eval("document.querySelector('input[type=file]') !== null"), 5000);
  const documentNode = await page.send("DOM.getDocument", { depth: 1 });
  const fileNode = await page.send("DOM.querySelector", {
    nodeId: documentNode.result.root.nodeId,
    selector: "input[type=file]",
  });
  await page.send("DOM.setFileInputFiles", { nodeId: fileNode.result.nodeId, files: [boundary] });
  await waitFor(async () => await page.eval("document.querySelector('.yield-row input') !== null"), 10_000);

  await page.eval(`(() => {
    const years = document.querySelector('input[placeholder="2020, 2022, 2024"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(years, "2025,2023,2021,2019");
    years.dispatchEvent(new Event("input", { bubbles: true }));
    const date = document.querySelector('input[type="date"]');
    setter.call(date, "2025-03-15");
    date.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(async () => (await page.eval("document.querySelectorAll('.yield-row input').length")) >= 2, 5000);
  const yields = countyYields([2025, 2023, 2021, 2019]);
  await page.eval(`(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    const values = ${JSON.stringify(Object.fromEntries(yields.map((row) => [row.year, row.lbsPerAcre])))};
    for (const input of document.querySelectorAll(".yield-row input")) {
      const year = input.getAttribute("aria-label").slice(0, 4);
      setter.call(input, String(values[year]));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  })()`);
  await waitFor(async () => await page.eval("!document.querySelector('.results-sheet .primary').disabled"), 5000);
  await page.eval("document.querySelector('.results-sheet .primary').click()");
  await waitFor(async () => String(await page.eval("document.querySelector('.results-sheet .primary').textContent")).includes("%"), 15_000);

  stopLocal(first.child);
  const stoppedAt = Date.now();
  await waitFor(async () => {
    const banner = await page.eval("document.querySelector('[role=alert][aria-live=assertive]')?.textContent ?? ''");
    const status = await page.eval("[...document.querySelectorAll('[role=status]')].map((node) => node.textContent).join(' ')");
    return String(banner).includes("FieldYield stopped running") && String(status).includes("Stopped");
  }, 12_000);
  expect(Date.now() - stoppedAt).toBeLessThanOrEqual(12_000);
  expect(await page.eval("document.querySelector('[role=alert][aria-live=assertive] button')?.textContent")).toBe("Reload page");
  expect(await page.eval("document.querySelector('.results-sheet .primary').disabled")).toBe(true);

  const second = launchLocal(port);
  children.push(second.child);
  expect(await second.ready()).toBe(url);
  await waitFor(async () => await page.eval("document.querySelector('[role=alert][aria-live=assertive]') === null"), 15_000);
  expect(await page.eval("document.querySelector('.results-sheet .primary').textContent")).not.toContain("Stopped");

  await page.close();
  chrome.kill("SIGTERM");
}, 180_000);

async function openPage(debugPort: number) {
  const started = Date.now();
  let version: { webSocketDebuggerUrl?: string } | null = null;
  while (Date.now() - started < 15_000) {
    version = await fetch(`http://127.0.0.1:${debugPort}/json/version`).then((response) => response.json()).catch(() => null);
    if (version?.webSocketDebuggerUrl) break;
    await delay(200);
  }
  if (!version?.webSocketDebuggerUrl) throw new Error("Chrome did not start.");
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const target = targets.find((item) => item.type === "page") ?? targets[0];
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("Chrome debug socket failed.")); });
  let id = 0;
  const pending = new Map<number, (message: { result?: Record<string, unknown>; error?: { message: string } }) => void>();
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id && pending.has(message.id)) pending.get(message.id)!(message);
  };
  function send(method: string, params: Record<string, unknown> = {}) {
    const next = ++id;
    ws.send(JSON.stringify({ id: next, method, params }));
    return new Promise<{ result: Record<string, any> }>((resolve, reject) => {
      pending.set(next, (message) => {
        if (message.error) reject(new Error(message.error.message));
        else resolve(message as { result: Record<string, any> });
      });
    });
  }
  await send("Runtime.enable");
  await send("Page.enable");
  await send("DOM.enable");
  return {
    send,
    async eval(expression: string) {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      return result.result?.result?.value;
    },
    close() { ws.close(); },
  };
}
