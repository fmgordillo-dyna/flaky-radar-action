import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { flutterEvents, isFlutterReport, parseFlutterReport, reportStartMs } from "../src/flutter.ts";
import { CONTEXT } from "./runContext.ts";

// package:test 1.33.0 run with retry: 1. Paths are relative in this fixture.
const REPORT = readFileSync(new URL("fixtures/flutter-retries.jsonl", import.meta.url), "utf8");

test("recognises the json reporter output", () => {
  assert.equal(isFlutterReport(REPORT), true);
  assert.equal(isFlutterReport('{"suites":[]}'), false);
});

test("converts a Flutter reporter log into one event per test attempt", () => {
  const events = flutterEvents(parseFlutterReport(REPORT), CONTEXT, 0);

  assert.deepEqual(
    events.map((event) => [event["test.case.name"], event["flaky.test.attempt"], event["test.case.result.status"]]),
    [
      ["outer group inner passes", 1, "pass"],
      ["outer group flaky retried", 1, "fail"],
      ["outer group flaky retried", 2, "pass"],
      ["always fails", 1, "fail"],
      ["always fails", 2, "fail"],
      ["skipped one", 1, "skipped"],
      ["top level", 1, "pass"],
    ],
  );
  const flaky = events.filter((event) => event["test.case.name"] === "outer group flaky retried");
  assert.deepEqual(flaky[0]?.["flaky.test.title_path"], ["test/probe_test.dart", "outer group", "flaky retried"]);
  assert.equal(flaky[0]?.["flaky.test.id"], flaky[1]?.["flaky.test.id"]);
  assert.equal(flaky[0]?.["flaky.test.framework"], "flutter");
});

test("anchors relative reporter times at the file's last write", () => {
  const events = parseFlutterReport(REPORT);
  const lastTime = Math.max(...events.map((event) => ("time" in event ? event.time : 0)));
  assert.equal(reportStartMs(events, 10_000_000), 10_000_000 - lastTime);
});
