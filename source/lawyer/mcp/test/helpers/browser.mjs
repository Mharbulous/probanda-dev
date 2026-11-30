// A headless Chrome or Edge driven over the DevTools Protocol with Node's built-in WebSocket: no
// browser-automation package, per the repo's no-external-packages rule. Shared by the e2e tests
// that open a page in a real browser. BROWSERS is empty on a machine with neither browser, and
// CANDIDATES names where it looked, for the test's skip line.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const CANDIDATES = [
  ["Chrome", process.env.CHROME_PATH],
  ["Chrome", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"],
  ["Chrome", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"],
  ["Chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  ["Chrome", "/usr/bin/google-chrome"],
  ["Edge", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"],
  ["Edge", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"],
  ["Edge", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
];
export const BROWSERS = [...new Map(CANDIDATES.filter(([, path]) => path && existsSync(path)).reverse()).entries()].reverse();

async function waitForDevToolsPort(profile, child) {
  const portFile = join(profile, "DevToolsActivePort");
  for (let waited = 0; waited < 30000; waited += 100) {
    if (child.exitCode !== null) throw new Error(`browser exited with code ${child.exitCode} before opening its debugging port`);
    if (existsSync(portFile)) {
      try {
        const port = readFileSync(portFile, "utf-8").split("\n")[0].trim();
        if (port !== "") return port;
      } catch (err) {
        // The browser can still hold the file open while it writes it (seen on the CI runner, #701).
        if (err.code !== "EBUSY") throw err;
      }
    }
    await sleep(100);
  }
  throw new Error("browser never wrote DevToolsActivePort");
}

export function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const pending = new Map();
    const listeners = [];
    let nextId = 0;
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id === undefined) {
        for (const listener of listeners) listener(msg);
        return;
      }
      const call = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) call.reject(new Error(`${call.method}: ${msg.error.message}`));
      else call.resolve(msg.result);
    });
    ws.addEventListener("error", () => reject(new Error(`could not open the DevTools socket at ${url}`)));
    ws.addEventListener("open", () =>
      resolve({
        send(method, params = {}) {
          const id = ++nextId;
          ws.send(JSON.stringify({ id, method, params }));
          return new Promise((res, rej) => pending.set(id, { resolve: res, reject: rej, method }));
        },
        on(listener) {
          listeners.push(listener);
        },
        close() {
          ws.close();
        },
      })
    );
  });
}

export async function withBrowser(executable, fn) {
  const profile = mkdtempSync(join(tmpdir(), "coclerk-workboard-browser-"));
  const child = spawn(
    executable,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "about:blank",
    ],
    { stdio: "ignore" }
  );
  try {
    const port = await waitForDevToolsPort(profile, child);
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find((target) => target.type === "page");
    assert.ok(page, "expected the browser to open one page target");
    const cdp = await connect(page.webSocketDebuggerUrl);
    try {
      return await fn(cdp);
    } finally {
      cdp.close();
    }
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await exited;
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

export async function evaluate(cdp, expression) {
  const { result } = await cdp.send("Runtime.evaluate", { returnByValue: true, expression: `JSON.stringify(${expression})` });
  return JSON.parse(result.value);
}

/** Polls the page every 100 ms; resolves with the elapsed ms once `expression` is truthy. */
export async function waitForPage(cdp, expression, what, timeoutMs) {
  const started = Date.now();
  while (!(await evaluate(cdp, expression))) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(100);
  }
  return Date.now() - started;
}
