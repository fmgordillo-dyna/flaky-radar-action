import { existsSync, readFileSync, statSync } from "node:fs";

import { githubContext, type PullRequestEvent, type RunContext } from "./context.ts";
import { flutterEvents, isFlutterReport, parseFlutterReport, reportStartMs } from "./flutter.ts";
import { isPlaywrightReport, playwrightEvents } from "./playwright.ts";
import type { AttemptEventV0 } from "./schemaV0.ts";

// shortcut: 1000 events (about 1 MB) per request is a guess under the ingest request limit; check it on a 413.
const BATCH_SIZE = 1000;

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
  for (let start = 0; start < parsed.events.length; start += BATCH_SIZE) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(parsed.events.slice(start, start + BATCH_SIZE)),
    });
    if (!response.ok) {
      // The server names the right host when dt-url is the app domain (*.apps.*), so pass its message on.
      const body = (await response.text()).slice(0, 1000);
      command("warning", `Flaky Radar upload failed: HTTP ${response.status} from ${endpoint.origin}. ${body}`);
      return;
    }
  }
  console.log(`Flaky Radar: uploaded ${parsed.events.length} ${parsed.format} attempts to ${endpoint.origin}`);
}
