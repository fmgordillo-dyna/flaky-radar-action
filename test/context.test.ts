import assert from "node:assert/strict";
import { test } from "node:test";

import { githubContext, runFields } from "../src/context.ts";

const ENV = {
  GITHUB_REPOSITORY: "acme/shop",
  GITHUB_RUN_ID: "7",
  GITHUB_RUN_ATTEMPT: "3",
  GITHUB_SHA: "merge-or-push",
  GITHUB_WORKFLOW: "ci",
  GITHUB_JOB: "test",
  GITHUB_WORKSPACE: "/repo",
};

const PR = { pull_request: { number: 12, head: { sha: "head" }, base: { sha: "base", ref: "main" } } };

// The SHA table of ADR 0022.
test("pull_request: head and base from the payload, GITHUB_SHA is the merge commit", () => {
  const env = { ...ENV, GITHUB_EVENT_NAME: "pull_request", GITHUB_HEAD_REF: "feature/x", GITHUB_REF_NAME: "12/merge" };
  const fields = runFields(githubContext(env, PR));
  assert.equal(fields["vcs.ref.head.name"], "feature/x");
  assert.equal(fields["vcs.ref.head.revision"], "head");
  assert.equal(fields["vcs.ref.base.revision"], "base");
  assert.equal(fields["vcs.ref.base.name"], "main");
  assert.equal(fields["flaky.vcs.ref.merge.revision"], "merge-or-push");
  assert.equal(fields["vcs.change.id"], "12");
});

test("push: GITHUB_SHA is the head, no base or merge", () => {
  const env = { ...ENV, GITHUB_EVENT_NAME: "push", GITHUB_HEAD_REF: "", GITHUB_REF_NAME: "main" };
  const fields = runFields(githubContext(env, {}));
  assert.equal(fields["vcs.ref.head.name"], "main");
  assert.equal(fields["vcs.ref.head.revision"], "merge-or-push");
  assert.equal(fields["vcs.ref.base.revision"], null);
  assert.equal(fields["flaky.vcs.ref.merge.revision"], null);
  assert.equal(fields["vcs.change.id"], null);
  assert.equal(fields["cicd.pipeline.run.url.full"], "https://github.com/acme/shop/actions/runs/7");
  assert.equal(fields["flaky.cicd.pipeline.run.attempt"], 3);
});

test("pull_request_target: GITHUB_SHA is the base branch, so there is no merge revision", () => {
  const env = { ...ENV, GITHUB_EVENT_NAME: "pull_request_target", GITHUB_HEAD_REF: "feature/x" };
  const fields = runFields(githubContext(env, PR));
  assert.equal(fields["vcs.ref.head.revision"], "head");
  assert.equal(fields["flaky.vcs.ref.merge.revision"], null);
});
