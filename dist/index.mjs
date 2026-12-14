// src/main.ts
import { existsSync, readFileSync, statSync } from "node:fs";

// src/context.ts
import { createHash } from "node:crypto";
function githubContext(env, event) {
  const server = env.GITHUB_SERVER_URL ?? "https://github.com";
  const repo = env.GITHUB_REPOSITORY ?? "";
  const runId = env.GITHUB_RUN_ID ?? "";
  const sha = env.GITHUB_SHA ?? "";
  const pr = event.pull_request;
  return {
    repoUrl: `${server}/${repo}`,
    repoName: repo,
    headRef: env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || "",
    headSha: pr?.head.sha ?? sha,
    baseRef: pr?.base.ref ?? null,
    baseSha: pr?.base.sha ?? null,
    // pull_request_target runs on the base branch, so its GITHUB_SHA is not a merge commit.
    mergeSha: pr !== void 0 && env.GITHUB_EVENT_NAME === "pull_request" ? sha : null,
    changeId: pr === void 0 ? null : String(pr.number),
    runId,
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT ?? "1"),
    runUrl: `${server}/${repo}/actions/runs/${runId}`,
    trigger: env.GITHUB_EVENT_NAME ?? null,
    workflow: env.GITHUB_WORKFLOW ?? null,
    job: env.GITHUB_JOB ?? null,
    workspace: env.GITHUB_WORKSPACE ?? process.cwd()
  };
}
function runFields(context) {
  return {
    "flaky.schema.version": "0",
    "flaky.source.name": "flaky-radar-action",
    "flaky.source.has_attempt_data": true,
    "vcs.repository.url.full": context.repoUrl,
    "vcs.repository.name": context.repoName,
    "vcs.provider.name": "github",
    "vcs.ref.head.name": context.headRef,
    "vcs.ref.head.revision": context.headSha,
    "vcs.ref.base.revision": context.baseSha,
    "flaky.vcs.ref.merge.revision": context.mergeSha,
    "vcs.ref.base.name": context.baseRef,
    "vcs.change.id": context.changeId,
    "flaky.vcs.revision.author": null,
    "flaky.cicd.provider": "github-actions",
    "cicd.pipeline.name": context.workflow,
    "cicd.pipeline.task.name": context.job,
    "cicd.pipeline.run.id": context.runId,
    "cicd.pipeline.run.url.full": context.runUrl,
    "flaky.cicd.pipeline.run.attempt": context.runAttempt,
    "flaky.cicd.trigger": context.trigger,
    "flaky.cicd.environment": null,
    "flaky.test.invocation": "normal",
    "flaky.test.shard": null,
    "flaky.test.tags": null,
    "flaky.test.owner": null,
    "flaky.synthetic": false
  };
}
function testId(context, project, titlePath) {
  return createHash("sha256").update([context.repoUrl, project, ...titlePath].join("|")).digest("hex").slice(0, 32);
}

// src/flutter.ts
import { isAbsolute, relative } from "node:path";

// src/schemaV0.ts
var ERROR_MESSAGE_LIMIT = 4096;

// src/flutter.ts
var READ_TYPES = /* @__PURE__ */ new Set(["suite", "group", "testStart", "error", "print", "testDone"]);
function isFlutterReport(text) {
  const first = text.split("\n", 1)[0] ?? "";
  try {
    const event = JSON.parse(first);
    return event.type === "start" && typeof event.protocolVersion === "string";
  } catch {
    return false;
  }
}
function parseFlutterReport(text) {
  return text.split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line)).filter((event) => READ_TYPES.has(event.type));
}
function reportStartMs(events, fileMtimeMs) {
  return fileMtimeMs - Math.max(0, ...events.map((event) => "time" in event ? event.time : 0));
}
function localName(name, parent) {
  return parent !== "" && name.startsWith(`${parent} `) ? name.slice(parent.length + 1) : name;
}
function flutterEvents(events, context, startedAtMs) {
  const suites = /* @__PURE__ */ new Map();
  const groups = /* @__PURE__ */ new Map();
  const tests = /* @__PURE__ */ new Map();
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
        done: null
      });
    } else {
      const test = tests.get(event.testID);
      const attempt = test?.attempts.at(-1);
      if (test === void 0 || attempt === void 0 || test.done !== null) {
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
  const run2 = runFields(context);
  return [...tests.values()].flatMap((test) => {
    const suite = suites.get(test.suiteId);
    const { done } = test;
    if (done === null || done.hidden || suite?.path == null || test.groupIds.length === 0) {
      return [];
    }
    const file = isAbsolute(suite.path) ? relative(context.workspace, suite.path) : suite.path;
    const groupNames = test.groupIds.map((id2) => groups.get(id2) ?? "").filter((name) => name !== "");
    const localGroups = groupNames.map((name, index) => localName(name, groupNames[index - 1] ?? ""));
    const titlePath = [file, ...localGroups, localName(test.name, groupNames.at(-1) ?? "")];
    const id = testId(context, suite.platform, titlePath);
    const finalStatus = done.skipped ? "skipped" : done.result === "success" ? "pass" : "fail";
    return test.attempts.map(
      (attempt, index) => ({
        ...run2,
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
        "flaky.test.attempt.duration_ms": attempt.end - attempt.start
      })
    );
  });
}

// src/playwright.ts
import { isAbsolute as isAbsolute2, join, relative as relative2 } from "node:path";
var STATUS = {
  passed: "pass",
  failed: "fail",
  timedOut: "timed_out",
  skipped: "skipped",
  interrupted: "interrupted"
};
var ANSI = /\u001b\[[0-9;]*m/g;
function isPlaywrightReport(value) {
  const report = value;
  return Array.isArray(report?.suites) && Array.isArray(report?.config?.projects);
}
function* specsOf(suite, path) {
  for (const spec of suite.specs ?? []) {
    yield { spec, path };
  }
  for (const child of suite.suites ?? []) {
    yield* specsOf(child, [...path, child.title]);
  }
}
function playwrightEvents(report, context) {
  const run2 = runFields(context);
  const { config } = report;
  const rootDir = config.rootDir ?? context.workspace;
  const shard = config.shard ? `${config.shard.current}/${config.shard.total}` : null;
  const invocation = config.updateSnapshots === "all" || config.updateSnapshots === "changed" ? "snapshot-update" : "normal";
  return report.suites.flatMap(
    (root) => [...specsOf(root, [])].flatMap(({ spec, path }) => {
      const absolute = isAbsolute2(spec.file) ? spec.file : join(rootDir, spec.file);
      const file = relative2(context.workspace, absolute);
      const titlePath = [file, ...path, spec.title];
      return spec.tests.flatMap((test) => {
        const retries = config.projects.find((project) => project.name === test.projectName)?.retries ?? 0;
        const id = testId(context, test.projectName, titlePath);
        return test.results.map(
          (result) => ({
            ...run2,
            timestamp: result.startTime,
            "flaky.test.invocation": invocation,
            "flaky.test.shard": shard,
            "flaky.test.tags": spec.tags?.length ? spec.tags : null,
            "flaky.test.id": id,
            "flaky.test.framework": "playwright",
            "code.file.path": file,
            "test.suite.name": path.at(-1) ?? null,
            "test.case.name": spec.title,
            "flaky.test.title_path": titlePath,
            "flaky.test.project": test.projectName,
            "flaky.test.attempt": result.retry + 1,
            "flaky.test.max_attempts": retries + 1,
            "flaky.test.execution_count": test.results.length,
            "test.case.result.status": STATUS[result.status],
            "flaky.test.expected_status": test.expectedStatus,
            "flaky.test.error.message": result.error?.message?.replace(ANSI, "").slice(0, ERROR_MESSAGE_LIMIT) ?? null,
            "flaky.test.attempt.duration_ms": result.duration
          })
        );
      });
    })
  );
}

// src/main.ts
var MAX_REQUEST_BYTES = 1e6;
function batches(events) {
  const result = [];
  let parts = [];
  let bytes = 2;
  for (const event of events) {
    const part = JSON.stringify(event);
    const size = Buffer.byteLength(part) + 1;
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
function toEvents(text, context, fileMtimeMs) {
  if (isFlutterReport(text)) {
    const events = parseFlutterReport(text);
    return { format: "flutter", events: flutterEvents(events, context, reportStartMs(events, fileMtimeMs)) };
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  return isPlaywrightReport(json) ? { format: "playwright", events: playwrightEvents(json, context) } : null;
}
function command(name, message) {
  const escaped = message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  console.log(`::${name}::${escaped}`);
}
function input(env, name) {
  return (env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
}
async function run(env = process.env) {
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
  const event = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) : {};
  const parsed = toEvents(readFileSync(reportPath, "utf8"), githubContext(env, event), statSync(reportPath).mtimeMs);
  if (parsed === null) {
    command("warning", `Flaky Radar upload skipped: '${reportPath}' is not a Playwright JSON or Flutter JSON report.`);
    return;
  }
  const endpoint = new URL("/platform/ingest/v1/events", dtUrl);
  const total = parsed.events.length;
  let sent = 0;
  for (const { body, count } of batches(parsed.events)) {
    let failure;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body
      });
      if (response.ok) {
        sent += count;
        continue;
      }
      const message = (await response.text()).slice(0, 1e3);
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

// src/index.ts
run().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.log(`::warning::Flaky Radar upload failed: ${message.replaceAll("%", "%25").replaceAll("\n", "%0A")}`);
});
