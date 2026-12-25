#!/usr/bin/env node
/**
 * Runs the scripted UI checks (`just e2e`): starts Vite on the project's E2E
 * port, drives the harness page in headless Chrome over the devtools protocol,
 * and reports the scenarios' checks.
 *
 * No test-runner dependency: Chrome and Node's built-in WebSocket are enough.
 * The dev server uses port 1421 so it never collides with `just dev` (1420).
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = 1421;
const PAGE = `http://127.0.0.1:${PORT}/tests/e2e/harness.html`;
const CHROME = process.env.CHROME ?? "google-chrome-stable";
const READY_TIMEOUT_MS = 60_000;
const RESULT_TIMEOUT_MS = 180_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(what, check, timeout = READY_TIMEOUT_MS) {
  const deadline = Date.now() + timeout;
  for (; ;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

/** A minimal devtools-protocol client over one page target. */
function connect(wsUrl) {
  const socket = new WebSocket(wsUrl);
  const pending = new Map();
  const logs = [];
  let nextId = 1;
  let opened = false;
  let closedError = null;
  const failPending = (error) => {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };
  const ready = new Promise((resolve, reject) => {
    socket.addEventListener("open", () => {
      opened = true;
      resolve();
    });
    socket.addEventListener("error", (event) => {
      const error = new Error(String(event.message ?? event));
      failPending(error);
      if (!opened) reject(error);
    });
    socket.addEventListener("close", () => {
      const error = new Error("devtools connection closed");
      closedError = error;
      failPending(error);
      if (!opened) reject(error);
    });
  });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const entry = pending.get(message.id);
      if (!entry) {
        logs.push(`protocol: response ${message.id} has no pending request`);
        return;
      }
      pending.delete(message.id);
      if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
      return;
    }
    if (message.method === "Runtime.consoleAPICalled") {
      logs.push(
        `console.${message.params.type}: ${message.params.args
          .map((arg) => arg.value ?? arg.description ?? "")
          .join(" ")}`,
      );
    }
    if (message.method === "Runtime.exceptionThrown") {
      const details = message.params.exceptionDetails;
      logs.push(`exception: ${details.exception?.description ?? details.text}`);
    }
    if (message.method === "Log.entryAdded") {
      logs.push(`log.${message.params.entry.level}: ${message.params.entry.text}`);
    }
  });
  return {
    logs,
    ready,
    send(method, params = {}) {
      if (closedError) return Promise.reject(closedError);
      if (socket.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error(`cannot send ${method}: devtools connection is not open`));
      }
      const id = nextId++;
      const response = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
      socket.send(JSON.stringify({ id, method, params }));
      return response;
    },
    async evaluate(expression) {
      const result = await this.send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.text);
      }
      return result.result.value;
    },
    close() {
      socket.close();
    },
  };
}

async function waitForProcess(child, name, check) {
  let output = "";
  let launchError;
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk) => {
      output = (output + chunk).slice(-16_384);
    });
  }
  child.on("error", (error) => { launchError = error; });
  try {
    return await waitFor(name, async () => {
      if (launchError) throw launchError;
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`${name} exited (${child.exitCode ?? child.signalCode})`);
      }
      return check();
    });
  } catch (error) {
    throw new Error(`${error.message}\n${output}`, { cause: error });
  }
}

async function startVite() {
  const cli = fileURLToPath(new URL("./bin/vite.js", import.meta.resolve("vite/package.json")));
  // Match PAGE's address, regardless of how localhost resolves on the runner.
  // Spawn Vite directly so cleanup owns it, not a package-manager wrapper.
  server = spawn(process.execPath, [cli, "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let lastProbeFailure = null;
  await waitForProcess(server, "the dev server", async () => {
    try {
      const response = await fetch(PAGE, { signal: AbortSignal.timeout(1_000) });
      if (!response.ok) throw new Error(`${PAGE} returned HTTP ${response.status}`);
      return true;
    } catch (error) {
      const transient =
        error.name === "TimeoutError" ||
        error.cause?.code === "ECONNREFUSED" ||
        error.cause?.code === "ECONNRESET";
      if (!transient) throw error;
      lastProbeFailure = error;
      return false;
    }
  }).catch((error) => {
    const probe = lastProbeFailure ? `\nlast readiness probe: ${lastProbeFailure.message}` : "";
    throw new Error(`${error.message}${probe}`, { cause: error });
  });
}

async function startChrome() {
  profile = await mkdtemp(join(tmpdir(), "marky-e2e-"));
  chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1280,900",
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const portFile = join(profile, "DevToolsActivePort");
  port = await waitForProcess(chrome, "chrome's debug port", async () => {
    try {
      return (await readFile(portFile, "utf8")).split("\n")[0] || null;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  });
}

async function stop(child) {
  if (!child) return;
  if (!child.pid) {
    child.stdout?.destroy();
    child.stderr?.destroy();
    return;
  }
  if (child.exitCode === null && child.signalCode === null) {
    let timer;
    const exited = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`${child.spawnfile ?? "child process"} did not exit after SIGTERM and SIGKILL`));
      }, 5_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    const force = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, 2_000);
    try {
      child.kill("SIGTERM");
      await exited;
    } finally {
      clearTimeout(force);
      clearTimeout(timer);
    }
  }
  child.stdout?.destroy();
  child.stderr?.destroy();
}

async function openTarget(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(PAGE)}`, {
    method: "PUT",
  });
  if (!response.ok) throw new Error(`could not open a page target: ${response.status}`);
  const target = await response.json();
  if (typeof target.webSocketDebuggerUrl !== "string" || target.webSocketDebuggerUrl === "") {
    throw new Error("the browser returned a page target without a WebSocket debugger URL");
  }
  return target.webSocketDebuggerUrl;
}

const report = (outcome) => {
  if (!Array.isArray(outcome.scenarios) || !Array.isArray(outcome.problems)) {
    throw new Error("the harness returned an outcome without scenarios and problems arrays");
  }
  if (outcome.scenarios.length === 0) {
    throw new Error("the harness reported no scenarios");
  }
  for (const scenario of outcome.scenarios) {
    if (!Array.isArray(scenario.checks) || (scenario.ok && !scenario.checks.length)) {
      throw new Error(`the scenario ${JSON.stringify(scenario.name)} reported no checks`);
    }
    if (scenario.ok && (scenario.error || scenario.checks.some((check) => check.ok !== true))) {
      throw new Error(`the scenario ${JSON.stringify(scenario.name)} claimed success despite failed checks`);
    }
    console.log(`${scenario.ok ? "✔" : "✖"} ${scenario.name}`);
    if (scenario.error) console.log(`    threw: ${scenario.error}`);
    for (const check of scenario.checks) {
      if (check.ok) continue;
      console.log(`    ✖ ${check.label}${check.detail ? ` — got: ${check.detail}` : ""}`);
    }
  }
  const failed = outcome.scenarios.filter((scenario) => !scenario.ok).length;
  console.log(
    `\n${outcome.scenarios.length - failed}/${outcome.scenarios.length} scenarios passed`,
  );
  for (const problem of outcome.problems) console.log(`    page problem: ${problem}`);
  return failed === 0 && outcome.problems.length === 0;
};

const pageDiagnostic = async (client, expression, label) => {
  if (!client) return null;
  try {
    return await client.evaluate(expression);
  } catch (error) {
    console.error(`could not read ${label}: ${error.message}`);
    return null;
  }
};

let server;
let chrome;
let profile;
let client;
let port;
try {
  await startVite();
  await startChrome();
  client = connect(await openTarget(port));
  await client.ready;
  await client.send("Runtime.enable");

  await waitFor(
    "the scenarios to finish",
    async () => (await client.evaluate("window.markyHarness?.finished === true")) === true,
    RESULT_TIMEOUT_MS,
  );
  const outcome = await client.evaluate("JSON.stringify(window.markyHarness.outcome)");
  const ok = report(JSON.parse(outcome));
  if (!ok) {
    for (const log of client.logs.slice(-40)) console.log(`    ${log}`);
  }
  process.exitCode = ok ? 0 : 1;
} catch (error) {
  console.error(`e2e failed: ${error.message}`);
  // The page records its own failure and the errors it saw, so a timeout is
  // never the only clue.
  const failure = await pageDiagnostic(client, "window.markyHarness?.failure ?? null", "the page failure");
  if (failure) console.error(`page failure:\n${failure}`);
  const problems = await pageDiagnostic(
    client,
    "JSON.stringify(window.markyHarness?.state?.problems ?? [])",
    "page problems",
  );
  if (problems && problems !== "[]") console.error(`page problems: ${problems}`);
  for (const log of client?.logs?.slice(-40) ?? []) console.error(`    ${log}`);
  process.exitCode = 1;
} finally {
  client?.close();
  const stopped = await Promise.allSettled([stop(chrome), stop(server)]);
  for (const result of stopped) {
    if (result.status === "rejected") {
      console.error(`e2e cleanup failed: ${result.reason?.message ?? String(result.reason)}`);
      process.exitCode = 1;
    }
  }
  if (profile) {
    // Chrome helpers can finish writing to Default after the browser exits.
    // Retry transient removal errors, but still fail if the profile remains.
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch((error) => {
      console.error(`could not remove the browser profile ${profile}: ${error.message}`);
      process.exitCode = 1;
    });
  }
}
