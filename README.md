# Flaky Radar upload

Sends every test attempt of a CI run to the Flaky Radar app in your Dynatrace environment. One step, one secret, no tenant setup: events go to the built-in events endpoint and
land in `default_events`.

Supported reports, detected from the content:

| Framework  | Report                                                       |
| ---------- | ------------------------------------------------------------ |
| Playwright | `reporter: [["json", { outputFile: "test-results.json" }]]`  |
| Flutter    | `flutter test --file-reporter json:test-results.json`        |

## Usage

```yaml
- run: npx playwright test
- uses: fmgordillo-dyna/flaky-radar-action@v0
  if: ${{ !cancelled() }}
  with:
    report: test-results.json
    dt-url: https://abc12345.live.dynatrace.com
    dt-token: ${{ secrets.DT_FLAKY_RADAR_TOKEN }}
```

Run it with `if: ${{ !cancelled() }}`, so failed test runs are uploaded too.

## Inputs

| Input      | Description                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------- |
| `report`   | Path to the test report.                                                                          |
| `dt-url`   | Environment URL **without `.apps`**: `https://abc12345.live.dynatrace.com`, not `https://abc12345.apps.dynatrace.com`. |
| `dt-token` | Platform token with the `openpipeline:events:ingest` scope only.                                  |

Store the token as an organization secret, so every repo can use it. Personal accounts use a repository secret.

## Behavior

- The step never fails the job. A missing report, an unknown format or a failed upload is a warning, and the step
  exits 0.
- Pull requests from forks get no secrets: the step skips with a notice.
- Events go out in as few requests as possible, each at most 1,000,000 bytes. The step does not retry. At the first
  failed request (413, 429, 5xx, any other error status, or an unreachable endpoint) it sends nothing more and warns
  with the status, the server's message and how many events were not sent. A 413 warning also names the byte cap. If
  the app domain is used as `dt-url`, the warning repeats the server's message, which names the right host.
- The token is only sent in the `Authorization` header and is never logged.
- On `pull_request` runs, `vcs.ref.head.revision` is the PR head commit and `flaky.vcs.ref.merge.revision` is
  `GITHUB_SHA`, the merge commit GitHub tests. `vcs.ref.base.revision` and `vcs.ref.base.name` are the PR base.

## Development

```bash
npm install
npm test
npm run typecheck
npm run build   # writes dist/index.mjs, which is committed
```
