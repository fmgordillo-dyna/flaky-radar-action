import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { isPlaywrightReport, type PlaywrightReport, playwrightEvents } from "../src/playwright.ts";
import type { AttemptEventV0 } from "../src/schemaV0.ts";
import { CONTEXT } from "./runContext.ts";

// flaky-radar-demo run with retries: 2, rootDir /repo/tests. 16 tests, 22 attempts: 12 pass first time,
// 2 broken (3 fails each), 1 flaky (fail, pass), 1 timeout then pass.
const FIXTURE = JSON.parse(
  readFileSync(new URL("fixtures/playwright-retries.json", import.meta.url), "utf8"),
) as PlaywrightReport;

function byTest(events: AttemptEventV0[]): AttemptEventV0[][] {
  const tests = Map.groupBy(events, (event) => event["flaky.test.id"]);
  return [...tests.values()];
}

describe("playwrightEvents", () => {
  const events = playwrightEvents(FIXTURE, CONTEXT);

  test("recognises the json reporter output", () => {
    assert.equal(isPlaywrightReport(FIXTURE), true);
    assert.equal(isPlaywrightReport({ suites: [] }), false);
  });

  test("emits one event per attempt, numbered from 1", () => {
    assert.equal(events.length, 22);
    const tests = byTest(events);
    assert.equal(tests.length, 16);
    for (const attempts of tests) {
      assert.deepEqual(
        attempts.map((event) => event["flaky.test.attempt"]),
        attempts.map((_, index) => index + 1),
      );
      assert.deepEqual(new Set(attempts.map((event) => event["flaky.test.execution_count"])), new Set([attempts.length]));
    }
  });

  test("keeps every outcome of flaky and timed-out tests", () => {
    const outcomes = byTest(events).map((attempts) => attempts.map((event) => event["test.case.result.status"]).join());
    assert.equal(outcomes.filter((outcome) => outcome === "fail,pass").length, 1);
    assert.equal(outcomes.filter((outcome) => outcome === "timed_out,pass").length, 1);
    assert.equal(outcomes.filter((outcome) => outcome === "fail,fail,fail").length, 2);
    assert.equal(outcomes.filter((outcome) => outcome === "pass").length, 12);
  });

  test("makes the file path relative to the checkout", () => {
    const event = events.find((candidate) => candidate["test.case.name"] === "loads the cart");
    assert.ok(event);
    assert.equal(event["code.file.path"], "tests/flaky.spec.ts");
    assert.deepEqual(event["flaky.test.title_path"], ["tests/flaky.spec.ts", "flaky", "loads the cart"]);
    assert.equal(event["test.suite.name"], "flaky");
    assert.equal(event["flaky.test.project"], "node");
    assert.equal(event["flaky.test.max_attempts"], 3);
    assert.equal(event["flaky.test.framework"], "playwright");
  });

  test("strips ANSI codes from failure messages", () => {
    const failures = events.filter((event) => event["test.case.result.status"] === "fail");
    assert.ok(failures.length > 0);
    assert.ok(failures.every((event) => event["flaky.test.error.message"] && !event["flaky.test.error.message"].includes("\u001b")));
    assert.ok(events.filter((event) => event["test.case.result.status"] === "pass").every((event) => event["flaky.test.error.message"] === null));
  });

  test("records the shard without changing the test id", () => {
    const sharded = playwrightEvents({ ...FIXTURE, config: { ...FIXTURE.config, shard: { current: 2, total: 4 } } }, CONTEXT);
    assert.deepEqual(new Set(sharded.map((event) => event["flaky.test.shard"])), new Set(["2/4"]));
    assert.deepEqual(
      sharded.map((event) => event["flaky.test.id"]),
      events.map((event) => event["flaky.test.id"]),
    );
  });

  test("marks snapshot update runs", () => {
    const updating = playwrightEvents({ ...FIXTURE, config: { ...FIXTURE.config, updateSnapshots: "all" } }, CONTEXT);
    assert.deepEqual(new Set(updating.map((event) => event["flaky.test.invocation"])), new Set(["snapshot-update"]));
  });
});
