import { isAbsolute, join, relative } from "node:path";

import { type RunContext, runFields, testId } from "./context.ts";
import { type AttemptEventV0, ERROR_MESSAGE_LIMIT } from "./schemaV0.ts";

interface JsonResult {
  retry: number;
  status: "passed" | "failed" | "timedOut" | "skipped" | "interrupted";
  startTime: string;
  duration: number;
  error?: { message?: string };
}

interface JsonTest {
  projectName: string;
  expectedStatus: string;
  results: JsonResult[];
}

interface JsonSpec {
  title: string;
  file: string;
  tags?: string[];
  tests: JsonTest[];
}

interface JsonSuite {
  title: string;
  specs?: JsonSpec[];
  suites?: JsonSuite[];
}

export interface PlaywrightReport {
  config: {
    rootDir?: string;
    projects: { name: string; retries: number }[];
    shard?: { current: number; total: number } | null;
    updateSnapshots?: string;
  };
  suites: JsonSuite[];
}

const STATUS: Record<JsonResult["status"], AttemptEventV0["test.case.result.status"]> = {
  passed: "pass",
  failed: "fail",
  timedOut: "timed_out",
  skipped: "skipped",
  interrupted: "interrupted",
};

const ANSI = /\u001b\[[0-9;]*m/g;

/** The `json` reporter output: one object with the resolved config and the suite tree. */
export function isPlaywrightReport(value: unknown): value is PlaywrightReport {
  const report = value as Partial<PlaywrightReport> | null;
  return Array.isArray(report?.suites) && Array.isArray(report?.config?.projects);
}

function* specsOf(suite: JsonSuite, path: string[]): Generator<{ spec: JsonSpec; path: string[] }> {
  for (const spec of suite.specs ?? []) {
    yield { spec, path };
  }
  for (const child of suite.suites ?? []) {
    yield* specsOf(child, [...path, child.title]);
  }
}

/** One event per result: Playwright keeps every retry of a test as its own result. */
export function playwrightEvents(report: PlaywrightReport, context: RunContext): AttemptEventV0[] {
  const run = runFields(context);
  const { config } = report;
  const rootDir = config.rootDir ?? context.workspace;
  const shard = config.shard ? `${config.shard.current}/${config.shard.total}` : null;
  const invocation = config.updateSnapshots === "all" || config.updateSnapshots === "changed" ? "snapshot-update" : "normal";
  return report.suites.flatMap((root) =>
    [...specsOf(root, [])].flatMap(({ spec, path }) => {
      // spec.file is relative to rootDir; ids and paths are relative to the checkout.
      const absolute = isAbsolute(spec.file) ? spec.file : join(rootDir, spec.file);
      const file = relative(context.workspace, absolute);
      const titlePath = [file, ...path, spec.title];
      return spec.tests.flatMap((test) => {
        const retries = config.projects.find((project) => project.name === test.projectName)?.retries ?? 0;
        const id = testId(context, test.projectName, titlePath);
        return test.results.map(
          (result): AttemptEventV0 => ({
            ...run,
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
            "flaky.test.attempt.duration_ms": result.duration,
          }),
        );
      });
    }),
  );
}
