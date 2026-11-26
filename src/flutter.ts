import { isAbsolute, relative } from "node:path";

import { type RunContext, runFields, testId } from "./context.ts";
import { type AttemptEventV0, ERROR_MESSAGE_LIMIT } from "./schemaV0.ts";

/** The package:test `json` reporter events the parser reads; every other type is skipped. */
export type ReporterEvent =
  | { type: "suite"; suite: { id: number; platform: string; path: string | null } }
  | { type: "group"; group: { id: number; name: string } }
  | { type: "testStart"; time: number; test: { id: number; name: string; suiteID: number; groupIDs: number[] } }
  | { type: "error"; testID: number; error: string }
  | { type: "print"; time: number; testID: number; messageType: string; message: string }
  | {
      type: "testDone";
      time: number;
      testID: number;
      result: "success" | "failure" | "error";
      skipped: boolean;
      hidden: boolean;
    };

const READ_TYPES = new Set(["suite", "group", "testStart", "error", "print", "testDone"]);

/** `flutter test --file-reporter json:<file>`: one JSON object per line, starting with a `start` event. */
export function isFlutterReport(text: string): boolean {
  const first = text.split("\n", 1)[0] ?? "";
  try {
    const event = JSON.parse(first) as { type?: unknown; protocolVersion?: unknown };
    return event.type === "start" && typeof event.protocolVersion === "string";
  } catch {
    return false;
  }
}

export function parseFlutterReport(text: string): ReporterEvent[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as { type: string })
    .filter((event): event is ReporterEvent => READ_TYPES.has(event.type));
}

/** The reporter has only times relative to its start; the end of the report is the file's last write. */
export function reportStartMs(events: ReporterEvent[], fileMtimeMs: number): number {
  return fileMtimeMs - Math.max(0, ...events.map((event) => ("time" in event ? event.time : 0)));
}

interface Attempt {
  start: number;
  end: number;
  error: string | null;
}

interface TestRun {
  name: string;
  suiteId: number;
  groupIds: number[];
  attempts: Attempt[];
  done: Extract<ReporterEvent, { type: "testDone" }> | null;
}

function localName(name: string, parent: string): string {
  return parent !== "" && name.startsWith(`${parent} `) ? name.slice(parent.length + 1) : name;
}

/**
 * One event per test attempt. A retried test keeps one `testID`: package:test prints `Retry: <name>` after
 * each failed attempt and sends one `testDone` with the final result.
 * shortcut: a test that itself prints exactly `Retry: <its name>` reads as a retry; harmless while nobody does.
 */
export function flutterEvents(events: ReporterEvent[], context: RunContext, startedAtMs: number): AttemptEventV0[] {
  const suites = new Map<number, { platform: string; path: string | null }>();
  const groups = new Map<number, string>();
  const tests = new Map<number, TestRun>();
  for (const event of events) {
    if (event.type === "suite") {
      suites.set(event.suite.id, event.suite);
    } else if (event.type === "group") {
      groups.set(event.group.id, event.group.name);
    } else if (event.type === "testStart") {
      tests.set(event.test.id, {
        name: event.test.name,
        suiteId: event.test.suiteID,
        groupIds: event.test.groupIDs,
        attempts: [{ start: event.time, end: event.time, error: null }],
        done: null,
      });
    } else {
      const test = tests.get(event.testID);
      const attempt = test?.attempts.at(-1);
      if (test === undefined || attempt === undefined || test.done !== null) {
        continue;
      }
      if (event.type === "error") {
        attempt.error ??= event.error.slice(0, ERROR_MESSAGE_LIMIT);
      } else if (event.type === "print") {
        if (event.messageType === "print" && event.message === `Retry: ${test.name}`) {
          attempt.end = event.time;
          test.attempts.push({ start: event.time, end: event.time, error: null });
        }
      } else {
        attempt.end = event.time;
        test.done = event;
      }
    }
  }

  const run = runFields(context);
  return [...tests.values()].flatMap((test) => {
    const suite = suites.get(test.suiteId);
    const { done } = test;
    // Tests without groups are the runner's "loading <file>" steps, not tests.
    if (done === null || done.hidden || suite?.path == null || test.groupIds.length === 0) {
      return [];
    }
    const file = isAbsolute(suite.path) ? relative(context.workspace, suite.path) : suite.path;
    const groupNames = test.groupIds.map((id) => groups.get(id) ?? "").filter((name) => name !== "");
    const localGroups = groupNames.map((name, index) => localName(name, groupNames[index - 1] ?? ""));
    const titlePath = [file, ...localGroups, localName(test.name, groupNames.at(-1) ?? "")];
    const id = testId(context, suite.platform, titlePath);
    const finalStatus = done.skipped ? "skipped" : done.result === "success" ? "pass" : "fail";
    return test.attempts.map(
      (attempt, index): AttemptEventV0 => ({
        ...run,
        timestamp: new Date(startedAtMs + attempt.start).toISOString(),
        "flaky.test.id": id,
        "flaky.test.framework": "flutter",
        "code.file.path": file,
        "test.suite.name": localGroups.at(-1) ?? null,
        "test.case.name": test.name,
        "flaky.test.title_path": titlePath,
        "flaky.test.project": suite.platform,
        "flaky.test.attempt": index + 1,
        "flaky.test.max_attempts": null,
        "flaky.test.execution_count": test.attempts.length,
        "test.case.result.status": index === test.attempts.length - 1 ? finalStatus : "fail",
        "flaky.test.expected_status": null,
        "flaky.test.error.message": attempt.error,
        "flaky.test.attempt.duration_ms": attempt.end - attempt.start,
      }),
    );
  });
}
