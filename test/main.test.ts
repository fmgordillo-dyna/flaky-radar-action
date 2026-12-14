import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { MAX_REQUEST_BYTES, run } from "../src/main.ts";

const PLAYWRIGHT = new URL("fixtures/playwright-retries.json", import.meta.url).pathname;

let status = 202;
let responseBody = "";
// Requests answered 202 before `status` applies.
let okRequests = 0;
const requests: { url: string; auth: string; events: unknown[]; bytes: number }[] = [];
const server = createServer((request: IncomingMessage, response) => {
  let body = "";
  request.on("data", (chunk: Buffer) => (body += chunk.toString()));
  request.on("end", () => {
    requests.push({
      url: request.url ?? "",
      auth: request.headers.authorization ?? "",
      events: JSON.parse(body) as unknown[],
      bytes: Buffer.byteLength(body),
    });
    const accepted = requests.length <= okRequests;
    response.writeHead(accepted ? 202 : status).end(accepted ? "" : responseBody);
  });
});
let dtUrl = "";
let output: string[] = [];
const log = console.log;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  dtUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  console.log = log;
});
beforeEach(() => {
  status = 202;
  responseBody = "";
  okRequests = 0;
  requests.length = 0;
  output = [];
  console.log = (line: string) => output.push(line);
});

function env(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    "INPUT_REPORT": PLAYWRIGHT,
    "INPUT_DT-URL": dtUrl,
    "INPUT_DT-TOKEN": "dt0s16.secret",
    GITHUB_REPOSITORY: "acme/shop",
    GITHUB_RUN_ID: "1",
    GITHUB_SHA: "aaaa",
    GITHUB_REF_NAME: "main",
    GITHUB_EVENT_NAME: "push",
    GITHUB_WORKSPACE: "/repo",
    ...overrides,
  };
}

test("posts every attempt to the built-in events endpoint with the token", async () => {
  await run(env());

  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.url, "/platform/ingest/v1/events");
  assert.equal(requests[0]?.auth, "Bearer dt0s16.secret");
  assert.equal(requests[0]?.events.length, 22);
  assert.match(output.join("\n"), /uploaded 22 playwright attempts/);
});

test("passes the server's message on as a warning and does not throw", async () => {
  status = 404;
  responseBody = "Most likely the request should go to 'https://abc.dev.dynatracelabs.com' instead.";

  await run(env());

  assert.match(output.join("\n"), /^::warning::Flaky Radar upload failed: HTTP 404 .*should go to 'https:\/\/abc/m);
});

test("skips with a notice when the token is empty, as on pull requests from forks", async () => {
  await run(env({ "INPUT_DT-TOKEN": "" }));

  assert.equal(requests.length, 0);
  assert.match(output.join("\n"), /^::notice::Flaky Radar upload skipped/m);
});

test("warns about a missing or unknown report without posting", async () => {
  const dir = mkdtempSync(join(tmpdir(), "flaky-radar-"));
  const junit = join(dir, "junit.xml");
  writeFileSync(junit, "<testsuites/>");

  await run(env({ INPUT_REPORT: join(dir, "missing.json") }));
  await run(env({ INPUT_REPORT: junit }));

  assert.equal(requests.length, 0);
  assert.match(output[0] ?? "", /^::warning::.*no test report/);
  assert.match(output[1] ?? "", /^::warning::.*not a Playwright JSON or Flutter JSON report/);
});

/** A Playwright report whose first spec has 600 retries with a long error each: a few MB of events, so several requests at a 1 MB cap. */
function bigReport(): string {
  const report = JSON.parse(readFileSync(PLAYWRIGHT, "utf8"));
  const first = (suites: any[]): any => {
    for (const suite of suites) {
      const spec = suite.specs?.[0] ?? first(suite.suites ?? []);
      if (spec) return spec;
    }
  };
  const test = first(report.suites).tests[0];
  const result = { ...test.results[0], error: { message: "x".repeat(4000) } };
  test.results = Array.from({ length: 600 }, (_, retry) => ({ ...result, retry }));
  const file = join(mkdtempSync(join(tmpdir(), "flaky-radar-")), "big.json");
  writeFileSync(file, JSON.stringify(report));
  return file;
}

test("splits a large report into the fewest requests under the byte cap", async () => {
  await run(env({ INPUT_REPORT: bigReport() }));

  const bytes = requests.reduce((sum, request) => sum + request.bytes, 0);
  assert.equal(requests.length, Math.ceil(bytes / MAX_REQUEST_BYTES));
  assert.ok(requests.length > 1);
  assert.ok(requests.every((request) => request.bytes <= MAX_REQUEST_BYTES));
  assert.equal(requests.reduce((sum, request) => sum + request.events.length, 0), 600 + 19);
  assert.match(output.join("\n"), /uploaded 619 playwright attempts/);
});

for (const code of [413, 500]) {
  test(`stops at the first ${code} and warns with the server message and the events not sent`, async () => {
    status = code;
    responseBody = "nope from server";

    await run(env({ INPUT_REPORT: bigReport() }));

    assert.equal(requests.length, 1);
    const warning = output.join("\n");
    assert.match(warning, new RegExp(`^::warning::Flaky Radar upload failed: HTTP ${code} .*nope from server`, "m"));
    assert.match(warning, /619 of 619 events not sent/);
    assert.equal(warning.includes(`capped at ${MAX_REQUEST_BYTES} bytes`), code === 413);
    assert.ok(!warning.includes("dt0s16.secret"));
  });
}

test("counts only the events of requests the server did not accept", async () => {
  okRequests = 1;
  status = 500;

  await run(env({ INPUT_REPORT: bigReport() }));

  assert.equal(requests.length, 2);
  const notSent = 619 - (requests[0]?.events.length ?? 0);
  assert.match(output.join("\n"), new RegExp(`${notSent} of 619 events not sent`));
});

test("warns and does not throw when the endpoint is unreachable", async () => {
  await run(env({ "INPUT_DT-URL": "http://127.0.0.1:1" }));

  assert.match(output.join("\n"), /^::warning::Flaky Radar upload failed: http:\/\/127\.0\.0\.1:1 is unreachable .*22 of 22 events not sent/m);
});
