import type { RunContext } from "../src/context.ts";

/** A pull request run in a checkout at /repo, shared by the parser tests. */
export const CONTEXT: RunContext = {
  repoUrl: "https://github.com/acme/shop",
  repoName: "acme/shop",
  headRef: "feature/cart",
  headSha: "aaaa",
  baseRef: "main",
  baseSha: "cccc",
  mergeSha: "bbbb",
  changeId: "42",
  runId: "1001",
  runAttempt: 2,
  runUrl: "https://github.com/acme/shop/actions/runs/1001",
  trigger: "pull_request",
  workflow: "ci",
  job: "test",
  workspace: "/repo",
};
