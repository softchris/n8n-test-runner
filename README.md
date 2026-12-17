# n8n test runner

> Every system that people rely on needs tests, whether it is written in code or built on a canvas. In a workflow, the logic that breaks most easily is the branching: IF, Switch and error outputs. Change one condition, and items take a different path. The workflow still runs, and nothing tells you until production.

**Unit tests for n8n workflows.** Write a test in YAML, mock the nodes that call other systems, and assert which branches ran and what came out. Run tests from a web UI or from CI. When someone changes a workflow, a test fails, and the change becomes a decision instead of a surprise.

**Project page:** https://softchris.github.io/n8n-test-runner/

![A test fails after a change to the workflow](docs/img/fail.jpg)

> Hackathon project, December 2026. This is a proof of concept. It is not production code.

## Contents

- [Catch a change before it ships](#catch-a-change-before-it-ships)
- [The problem](#the-problem)
- [What it does](#what-it-does)
- [Demo](#demo)
- [Quick start](#quick-start)
- [Write a test](#write-a-test)
- [How it works](#how-it-works)
- [Run in CI](#run-in-ci)
- [Project layout](#project-layout)
- [Limits](#limits)
- [Next steps](#next-steps)

## Catch a change before it ships

This is the loop the runner is built for: create a test, change the workflow, see the test fail, and decide what is correct.

### 1. Create a test

Select a workflow and click **From the last execution**, or write a YAML file. The test records the path that a P1 ticket takes: through `Is P1?` to `Notify On-call`. The test passes.

```yaml
- name: high priority goes to on-call
  input: { priority: "P1", customer: "acme" }
  mocks:
    Get Customer: { tier: "enterprise" }
    Notify On-call: { ok: true }
  expect:
    branch: { "Is P1?": true }
    ran: [Notify On-call]
    not_ran: [Add to Backlog]
```

![The test passes](docs/img/pass.jpg)

### 2. Change the workflow

Someone edits the `Is P1?` condition. It now compares the priority with `P0`, not `P1`. The workflow saves and runs, and n8n shows no error.

![The IF condition changed from P1 to P0 in the n8n editor](docs/img/change.jpg)

### 3. The test fails

Run the suite again. The P1 ticket now goes to `Add to Backlog`, not to on-call. Five assertions fail, and the canvas shows the new path.

![The test fails and shows the new path](docs/img/fail.jpg)

### 4. Decide what is correct

The change is now visible, and someone must make a decision:

| If the change was | Do this | Result |
| --- | --- | --- |
| A mistake | Fix the workflow. Set the condition back to `P1`. | The test passes again. The bug never reaches production. |
| Intended | Update the test, so that it describes the new rule. | The test passes, and it documents the new behavior. |

To update the test for a new rule, change the input and the name:

```yaml
- name: P0 goes to on-call          # the new rule
  input: { priority: "P0", customer: "acme" }
  # ...same mocks and expectations
```

In CI, the pull request stays red until one of the two happens.

## The problem

Developers write unit tests so that a change that breaks something fails fast. n8n workflows have no equivalent:

- **Debugging is manual.** You use "Execute step" and pinned data, one run at a time.
- **Pinned data holds one scenario.** You cannot keep a happy path and an error path next to each other.
- **Evaluations score a whole workflow.** They are built for AI quality, not for "this IF node sends P1 tickets to on-call".
- **Nothing runs on change.** A small edit to a condition can break a branch, and nobody knows until production.

## What it does

| Feature | Description |
| --- | --- |
| Test files in YAML | One file holds a suite of named tests: input, mocks, and assertions |
| Mocks | A mocked node returns a fixture, or throws an error. Error settings ("continue using error output") stay, so error branches can be tested |
| Assertions | `status`, `ran`, `not_ran`, `branch`, `items`, `output` (partial match), `error_at` |
| Web UI | Lists all workflows on your instance. Create, edit, and run suites. Shows the path that ran on the workflow canvas |
| Tests from real runs | "From the last execution" turns a real execution into a test: real input, real responses as mocks, same path as assertions |
| Real-call warnings | The runner tells you when a node that is not mocked made a real external call |
| CLI | `node cli.js` exits with code 1 when a test fails, so it can gate a pull request |
| Safe by design | Tests run on a disposable copy of the workflow. The error workflow is removed, so a failing test does not page anyone |

## Demo

<!-- VIDEO: replace this line with the demo video (drag the .mp4 into the GitHub editor, or link docs/demo.mp4) -->
*Video coming soon: add a test, run it, change the workflow, see the test fail. It will also be on the [project page](https://softchris.github.io/n8n-test-runner/#demo).*

| Workflows and suites | A passing test |
| --- | --- |
| ![Suites](docs/img/suites.jpg) | ![Pass](docs/img/pass.jpg) |

| Create tests for a workflow | Test made from the last execution |
| --- | --- |
| ![Create](docs/img/create.jpg) | ![Editor](docs/img/editor.jpg) |

## Quick start

You need Node.js 20.12 or later and an n8n instance. Use a local or a test instance, not production.

1. **Start n8n.** For example `npx n8n`, or your own local instance.
2. **Create an API key.** In n8n, open **Settings > n8n API** and create a key.
3. **Install the runner.**

   ```bash
   git clone https://github.com/softchris/n8n-test-runner
   cd n8n-test-runner
   pnpm install                        # or: npm install
   cp .env.example .env                # set N8N_API_KEY (and N8N_URL if not http://localhost:5678)
   ```

4. **Optional: import the example workflow.** In n8n, select **Import from file** and choose `examples/ticket-router.workflow.json`. Keep the name "Ticket router". The example suites in `tests/` use it.
5. **Start the web UI.**

   ```bash
   pnpm start        # http://localhost:5680
   ```

6. Click **Run all**, or select a workflow and click **From the last execution** to make your first test.

### Configuration

All settings are environment variables. You can put them in `.env` in the root of the repository.

| Variable | Default | Description |
| --- | --- | --- |
| `N8N_URL` | `http://localhost:5678` | The n8n instance |
| `N8N_API_KEY` | (none) | Public API key. Required |
| `N8N_WEBHOOK_URL` | `N8N_URL` | Set it when webhooks use a different base URL |
| `TESTS_DIR` | `./tests` | Folder with `*.test.yaml` files |
| `PORT` | `5680` | Port of the web UI |
| `KEEP_FAILED` | `false` | Keep the copy of a failed test, so you can open its execution in n8n |
| `TEST_TIMEOUT_MS` | `30000` | Maximum time for one execution |

## Write a test

Test files have the name `*.test.yaml`, `*.test.yml`, or `*.test.json`. You can write them by hand, or make them in the web UI.

```yaml
workflow: Ticket router        # workflow name or ID
trigger: Manual Trigger        # optional when the workflow has exactly one trigger

tests:
  - name: high priority goes to on-call
    input: { priority: "P1", customer: "acme" }   # what the trigger outputs
    mocks:
      Get Customer: { tier: "enterprise" }        # the node returns this item
      Notify On-call: { ok: true }
    expect:
      status: success
      ran: [Notify On-call]
      not_ran: [Add to Backlog]
      branch: { "Is P1?": true }                   # true = output 0, false = output 1, or an index
      output:
        Build Alert: { channel: "#oncall", tier: "enterprise" }

  - name: CRM failure goes to the error branch
    input: { priority: "P1", customer: "initech" }
    mocks:
      Get Customer: { error: "503 Service Unavailable" }   # the node throws
    expect:
      ran: [Log Failure]
      error_at: null                                       # handled, so no unhandled error
```

### Assertions

| Key | Passes when |
| --- | --- |
| `status` | The execution status is `success` or `error` |
| `ran` | Each listed node ran |
| `not_ran` | No listed node ran |
| `branch` | The node sent items to that output (`true` = 0, `false` = 1, or a number) |
| `items` | The node output that number of items |
| `output` | The first output item contains the expected keys and values. A list compares all items. `"<any>"` matches any value |
| `error_at` | `null`: no unhandled error. A node name: that node failed |

A test with no `expect` block passes when the execution succeeds. A node name that does not exist in the workflow is reported as a failure, so typos do not pass silently.

### Mocks

- An object or a list of objects: the node returns these items.
- `{ error: "message" }`: the node throws this error.
- To return an item that has only an `error` key, put it in a list: `[{ error: "x" }]`.
- Nodes that you do not mock run as usual.

## How it works

```mermaid
flowchart LR
  A[Test file] --> B[Runner]
  B -->|1. get workflow| N[(n8n public API)]
  B -->|2. create disposable copy| N
  B -->|3. call webhook| W[Copy runs in n8n]
  W -->|4. execution data| B
  B -->|5. check assertions| R[Web UI / CLI]
  B -->|6. delete copy| N
```

For each test, the runner:

1. Gets the workflow from the n8n public API.
2. Makes a temporary copy named `[n8n-test] <workflow> :: <test>`:
   - The trigger becomes a Code node with the same name that returns `input`. Expressions such as `$('Manual Trigger').item.json` continue to work.
   - Each mocked node becomes a Code node with the same name. It returns the fixture or throws the error, and keeps the original error settings.
   - Other triggers are disabled. The error workflow setting is removed.
   - A webhook node is added in front of the trigger.
3. Publishes the copy and calls the webhook.
4. Reads the `runData` of the execution: which nodes ran, how many items went to each output, and which errors occurred.
5. Checks the assertions.
6. Deletes the copy and its execution.

The runner uses only the public API and a production webhook. It does not need changes to n8n.

## Run in CI

The CLI exits with code 1 when a test fails and code 2 when it cannot run.

```bash
node cli.js                                    # all files in ./tests
node cli.js tests/ticket-router.test.yaml      # one file
node cli.js --test "low priority goes to backlog"
node cli.js --json > report.json               # machine-readable report
node cli.js --keep-failed                      # keep failed copies for debugging
node cli.js --cleanup                          # delete copies that a stopped run left
```

Example output after a change to the `Is P1?` condition:

```text
ticket-router.test.yaml  →  Ticket router
  ✖ high priority goes to on-call (712 ms)
      ✖ branch: Is P1? → true
        Items went to output(s) [1].
      ✖ ran: Notify On-call
        The node did not run.
      path: Manual Trigger → Get Customer → Is P1? → Add to Backlog(!)
  ✔ low priority goes to backlog (724 ms)
  ✔ CRM failure goes to the error branch (739 ms)

4 passed, 2 failed, 0 errors (6.7 s)
```

GitHub Actions, against a test instance:

```yaml
name: Workflow tests
on: [pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm install
      - run: node cli.js tests
        env:
          N8N_URL: ${{ secrets.N8N_TEST_URL }}
          N8N_API_KEY: ${{ secrets.N8N_TEST_API_KEY }}
```

## Project layout

```text
n8n-test-runner/
├── server.js            web UI server (lists workflows, creates and runs suites)
├── cli.js               CLI for CI
├── public/              web UI (HTML, CSS, JavaScript, no build step)
├── src/
│   ├── transform.js     builds the disposable copy: trigger input, mocks, webhook
│   ├── runner.js        runs tests and sends progress events
│   ├── assert.js        execution trace and assertions
│   ├── scaffold.js      makes a suite from a workflow or from its last execution
│   ├── n8n-client.js    public API and webhook client
│   ├── load.js          finds and validates test files
│   └── config.js        settings from the environment
├── tests/               test suites (*.test.yaml)
├── examples/            example workflow and a failing demo suite
├── test/                unit tests for the runner (node --test)
└── docs/                project page (GitHub Pages) and screenshots
```

The only runtime dependency is `yaml`.

## Limits

- Do not mock nodes that have more than one output (IF, Switch). Let them run.
- AI sub-nodes (models, memory, tools) cannot be mocked yet.
- Tests run one after the other. Each test takes about 0.7 s, because the runner creates and publishes a workflow.
- The target instance must allow the public API and production webhooks.
- Expressions that read `$execution.mode` see `webhook`, not `manual`.

## Development

```bash
pnpm test        # unit tests for the transform and assertion logic (node:test)
```

The project page is a static file, `docs/index.html`. GitHub Pages serves it from the `docs/` folder of `main`. To add the demo video, put `demo.mp4` in `docs/`. The page shows it automatically.

## Next steps

- Run tests in-process with the n8n workflow engine, without a running instance.
- Mock AI sub-nodes and sub-workflows.
- Run tests on save in the n8n editor, and show the result on the canvas.
- Store suites next to workflows in source control, and run them on each pull request.
