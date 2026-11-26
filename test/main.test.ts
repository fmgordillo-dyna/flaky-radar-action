import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { run } from "../src/main.ts";

const PLAYWRIGHT = new URL("fixtures/playwright-retries.json", import.meta.url).pathname;

let status = 202;
let responseBody = "";
const requests: { url: string; auth: string; events: unknown[] }[] = [];
const server = createServer((request: IncomingMessage, response) => {
  let body = "";
  request.on("data", (chunk: Buffer) => (body += chunk.toString()));
  request.on("end", () => {
    requests.push({ url: request.url ?? "", auth: request.headers.authorization ?? "", events: JSON.parse(body) as unknown[] });
    response.writeHead(status).end(responseBody);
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
