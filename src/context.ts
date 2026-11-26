import { createHash } from "node:crypto";

import type { AttemptEventV0 } from "./schemaV0.ts";

/** Everything about the CI run that every attempt event repeats. */
export interface RunContext {
  repoUrl: string;
  repoName: string;
  headRef: string;
  headSha: string;
  baseRef: string | null;
  baseSha: string | null;
  mergeSha: string | null;
  changeId: string | null;
  runId: string;
  runAttempt: number;
  runUrl: string;
  trigger: string | null;
  workflow: string | null;
  job: string | null;
  /** Checkout root; absolute test paths are made relative to it. */
  workspace: string;
}

export interface PullRequestEvent {
  pull_request?: { number: number; head: { sha: string }; base: { sha: string; ref: string } };
}

/**
 * Reads the run from the GitHub Actions environment and event payload (ADR 0022). On a `pull_request` run
 * `GITHUB_SHA` is the synthetic merge commit, so the head and base revisions come from the payload.
 */
export function githubContext(env: NodeJS.ProcessEnv, event: PullRequestEvent): RunContext {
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
    mergeSha: pr !== undefined && env.GITHUB_EVENT_NAME === "pull_request" ? sha : null,
    changeId: pr === undefined ? null : String(pr.number),
    runId,
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT ?? "1"),
    runUrl: `${server}/${repo}/actions/runs/${runId}`,
    trigger: env.GITHUB_EVENT_NAME ?? null,
    workflow: env.GITHUB_WORKFLOW ?? null,
    job: env.GITHUB_JOB ?? null,
    workspace: env.GITHUB_WORKSPACE ?? process.cwd(),
  };
}

type RunFields = Pick<
  AttemptEventV0,
  | "flaky.schema.version"
  | "flaky.source.name"
  | "flaky.source.has_attempt_data"
  | "vcs.repository.url.full"
  | "vcs.repository.name"
  | "vcs.provider.name"
  | "vcs.ref.head.name"
  | "vcs.ref.head.revision"
  | "vcs.ref.base.revision"
  | "flaky.vcs.ref.merge.revision"
  | "vcs.ref.base.name"
  | "vcs.change.id"
  | "flaky.vcs.revision.author"
  | "flaky.cicd.provider"
  | "cicd.pipeline.name"
  | "cicd.pipeline.task.name"
  | "cicd.pipeline.run.id"
  | "cicd.pipeline.run.url.full"
  | "flaky.cicd.pipeline.run.attempt"
  | "flaky.cicd.trigger"
  | "flaky.cicd.environment"
  | "flaky.test.invocation"
  | "flaky.test.shard"
  | "flaky.test.tags"
  | "flaky.test.owner"
  | "flaky.synthetic"
>;

export function runFields(context: RunContext): RunFields {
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
    "flaky.synthetic": false,
  };
}

/** Stable across runs: repo, project or platform, and the title path. */
export function testId(context: RunContext, project: string, titlePath: string[]): string {
  return createHash("sha256")
    .update([context.repoUrl, project, ...titlePath].join("|"))
    .digest("hex")
    .slice(0, 32);
}
