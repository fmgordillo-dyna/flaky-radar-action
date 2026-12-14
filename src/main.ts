import { existsSync, readFileSync, statSync } from "node:fs";

import { githubContext, type PullRequestEvent, type RunContext } from "./context.ts";
import { flutterEvents, isFlutterReport, parseFlutterReport, reportStartMs } from "./flutter.ts";
import { isPlaywrightReport, playwrightEvents } from "./playwright.ts";
import type { AttemptEventV0 } from "./schemaV0.ts";

// shortcut: 1 MB is a guess under the ingest request limit; confirm it on the pilot tenant.
export const MAX_REQUEST_BYTES = 1_000_000;

/** Packs events into as few JSON array bodies as possible, each at most MAX_REQUEST_BYTES. An oversized single event gets its own body. */
function batches(events: AttemptEventV0[]): { body: string; count: number }[] {
  const result: { body: string; count: number }[] = [];
  let parts: string[] = [];
  let bytes = 2; // "[" and "]"
  for (const event of events) {
    const part = JSON.stringify(event);
    const size = Buffer.byteLength(part) + 1; // plus the comma
    if (parts.length > 0 && bytes + size > MAX_REQUEST_BYTES) {
      result.push({ body: `[${parts.join(",")}]`, count: parts.length });
      parts = [];
      bytes = 2;
    }
    parts.push(part);
    bytes += size;
  }
  if (parts.length > 0) result.push({ body: `[${parts.join(",")}]`, count: parts.length });
  return result;
}

/** Picks the parser from the report content, so the workflow does not name the framework. */
export function toEvents(
  text: string,
  context: RunContext,
  fileMtimeMs: number,
): { format: string; events: AttemptEventV0[] } | null {
  if (isFlutterReport(text)) {
    const events = parseFlutterReport(text);
    return { format: "flutter", events: flutterEvents(events, context, reportStartMs(events, fileMtimeMs)) };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  return isPlaywrightReport(json) ? { format: "playwright", events: playwrightEvents(json, context) } : null;
}

function command(name: "notice" | "warning", message: string): void {
  const escaped = message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  console.log(`::${name}::${escaped}`);
}

function input(env: NodeJS.ProcessEnv, name: string): string {
  return (env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
}

/** Parses the report and posts it once. Every problem is a warning: a flaky-test tool must not fail CI. */
export async function run(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const reportPath = input(env, "report");
  const dtUrl = input(env, "dt-url");
  const token = input(env, "dt-token");
  if (dtUrl === "" || token === "") {
    command("notice", "Flaky Radar upload skipped: dt-url or dt-token is empty (pull requests from forks get no secrets).");
    return;
  }
  if (!existsSync(reportPath)) {
    command("warning", `Flaky Radar upload skipped: no test report at '${reportPath}'.`);
    return;
  }
  const event = (env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) : {}) as PullRequestEvent;
  const parsed = toEvents(readFileSync(reportPath, "utf8"), githubContext(env, event), statSync(reportPath).mtimeMs);
  if (parsed === null) {
    command("warning", `Flaky Radar upload skipped: '${reportPath}' is not a Playwright JSON or Flutter JSON report.`);
    return;
  }
  const endpoint = new URL("/platform/ingest/v1/events", dtUrl);
  const total = parsed.events.length;
  let sent = 0;
  for (const { body, count } of batches(parsed.events)) {
    let failure: string;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body,
      });
      if (response.ok) {
        sent += count;
        continue;
      }
      // The server names the right host when dt-url is the app domain (*.apps.*), so pass its message on.
      const message = (await response.text()).slice(0, 1000);
      const cap = response.status === 413 ? ` Each request is capped at ${MAX_REQUEST_BYTES} bytes.` : "";
      failure = `HTTP ${response.status} from ${endpoint.origin}. ${message}${cap}`.replace(/\s+/g, " ");
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : "";
      failure = `${endpoint.origin} is unreachable (${error instanceof Error ? error.message : String(error)}${cause}).`;
    }
    command("warning", `Flaky Radar upload failed: ${failure} ${total - sent} of ${total} events not sent.`);
    return;
  }
  console.log(`Flaky Radar: uploaded ${parsed.events.length} ${parsed.format} attempts to ${endpoint.origin}`);
}
