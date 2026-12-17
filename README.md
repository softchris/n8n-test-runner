# n8n test runner

> Every system that people rely on needs tests, whether it is written in code or built on a canvas. In a workflow, the logic that breaks most easily is the branching: IF, Switch and error outputs. Change one condition, and items take a different path. The workflow still runs, and nothing tells you until production.

**Unit tests for n8n workflows.** Write a test in YAML, mock the nodes that call other systems, and assert which branches ran and what came out. Run tests from a web UI or from CI. When someone changes a workflow, a test fails, and the change becomes a decision instead of a surprise.

**Project page:** https://softchris.github.io/n8n-test-runner/

[![Watch the demo: create a test, change the workflow, see the test fail](docs/img/demo-poster.jpg)](https://softchris.github.io/n8n-test-runner/#demo)

▶ **Watch the demo (2 min 41 s):** [on the project page](https://softchris.github.io/n8n-test-runner/#demo) or [open the MP4](docs/demo.mp4).

> Hackathon project, December 2026. This is a proof of concept. It is not production code.

## Contents

- [Catch a change before it ships](#catch-a-change-before-it-ships)
- [What does a test run against?](#what-does-a-test-run-against)
- [Prerequisites](#prerequisites)
- [Quick start](#quick-start)
- [The problem](#the-problem)
- [What it does](#what-it-does)
- [Demo](#demo)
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

Run the suite again. The runner fetches the workflow from n8n again, so it tests the changed version. The P1 ticket now goes to `Add to Backlog`, not to on-call. Five assertions fail, and the canvas shows the new path.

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

## What does a test run against?

A test file does not contain a copy of the workflow. It contains only three things: the **input**, the **mocks** and the **expected result**. The workflow logic always comes from n8n, and the runner fetches it again on every run.

```mermaid
flowchart LR
  T["Test file<br/>input, mocks, expect<br/>(changes only when you edit it)"] --> R[Runner]
  W["Workflow in n8n<br/>latest saved version<br/>(fetched on every run)"] --> R
  R --> C["Disposable copy<br/>trigger returns the input<br/>mocked nodes return fixtures"]
  C --> E[Execution in n8n]
  E -->|which nodes ran and what they output| R
  R --> V{Matches expect?}
```

So when you change the workflow and save it, the next run fetches the changed version. The test file stays the same, but the workflow does not, so the result can change. That is how the loop above works: **the test is the specification, and the workflow must keep to it.**

| Question | Answer |
| --- | --- |
| Does it run my live workflow? | No. It runs a disposable copy, made from the current saved version. The original workflow is not changed and gets no executions from tests. |
| Which version does it test? | The version that is saved in n8n when the run starts. Unsaved changes in an open editor are not tested. The runner reads the saved definition, not the published one, so you can test a change before you publish it. |
| Does "From the last execution" store a snapshot of the workflow? | No. It stores the input, the responses of external nodes (as mocks) and the path that ran (as assertions). The logic is always read from n8n. |
| What runs for real in the copy? | Every node that is not mocked: IF, Switch, Set, Code, Merge, expressions. That is the logic under test. Unmocked nodes that call other systems also make real calls, and the result shows a warning. |
| How do I know which version a result is for? | The UI shows "ran against the workflow as saved &lt;time&gt;" for each test. The CLI prints the save time next to each suite, and `--json` includes the `versionId`. |
| Can it affect production? | The copy has no error workflow and no other active triggers, and it is deleted after the run. Use a test instance anyway, because unmocked nodes make real calls. |

## Prerequisites

| You need | Why | How to check |
| --- | --- | --- |
| **A running n8n instance** | The runner does not contain a workflow engine. It runs each test on the instance and reads the result. The instance can be local (`npx n8n`, Docker), a staging server, or n8n Cloud. | Open the n8n editor in a browser, for example http://localhost:5678 |
| **A test instance, not production** | Each test creates and deletes a temporary `[n8n-test] ...` workflow. Nodes that you do not mock make real calls. | Use your local instance, or a dedicated test instance |
| **The n8n public API and an API key** | The runner reads workflows and executions through `/api/v1`. | **Settings > n8n API** shows the API key page. Self-hosted: the API is on unless `N8N_PUBLIC_API_DISABLED=true`. n8n Cloud: API access depends on the plan. |
| **Production webhooks that the runner can reach** | Each test starts its copy through a webhook at `<N8N_URL>/webhook/...`. | If webhooks use a different host, set `N8N_WEBHOOK_URL` |
| **Node.js 20.12 or later** | Runs the runner. | `node --version` |
| **pnpm or npm** | Installs the one dependency (`yaml`). | `pnpm --version` or `npm --version` |

## Quick start

From zero to a first test in about five minutes.

**1. Clone the repository and install**

```bash
git clone https://github.com/softchris/n8n-test-runner
cd n8n-test-runner
pnpm install            # or: npm install
```

**2. Start n8n** (skip this if an instance already runs)

```bash
npx n8n                 # the editor opens on http://localhost:5678
```

**3. Get an API key from the instance**

In the n8n editor, open **Settings > n8n API**, click **Create an API key**, and copy the key. You can only see the key one time.

**4. Add the key to a `.env` file**

```bash
cp .env.example .env
```

Then edit `.env`:

```bash
N8N_URL=http://localhost:5678      # your n8n instance
N8N_API_KEY=paste-your-key-here
```

`.env` is in `.gitignore`, so the key stays out of git.

**5. Optional: import the example workflow**

In n8n, create a workflow, open the **...** menu, select **Import from File**, and choose `examples/ticket-router.workflow.json`. Keep the name **Ticket router**, because the example suites in `tests/` look for it by name.

**6. Start the test runner**

```bash
pnpm start              # or: npm start
```

Open http://localhost:5680. The badge at the top shows the n8n URL in green when the runner can connect.

**7. Run tests, or make your first one**

- Click **Run all** to run the example suites against Ticket router.
- Or select one of your own workflows under **Without tests**, then click **From the last execution**. Check the test in the editor, and click **Save and run**.

**8. See it catch a change**

Open the `Is P1?` node in Ticket router, change `P1` to `P0`, and save. Run the suite again: "high priority goes to on-call" fails. Change the value back, and it passes.

To run the same tests from a terminal or in CI: `node cli.js`.

**If something does not work**

| Symptom | Fix |
| --- | --- |
| Red "not connected" badge | Check `N8N_URL`, and that n8n runs. Check that the API key is correct and was not deleted. |
| `N8N_API_KEY is not set` | Create `.env` in the root of the repository (step 4), and restart `pnpm start`. |
| `The test webhook did not start the workflow` | The runner cannot reach `<N8N_URL>/webhook/`. Set `N8N_WEBHOOK_URL`. |
| `Workflow "..." does not exist` | The name in `workflow:` must match the workflow name exactly, or use the workflow ID. |
| Workflows called `[n8n-test] ...` stay in n8n | A run stopped early. Run `node cli.js --cleanup`. |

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

The demo uses the *Check invoice approval* workflow. It creates a test suite from the last execution, runs it, raises the CFO limit in the workflow, and shows the test fail. Then it shows both ways forward: fix the workflow, or update the test for the new rule.

[![Watch the demo](docs/img/demo-poster.jpg)](https://softchris.github.io/n8n-test-runner/#demo)

Watch it [on the project page](https://softchris.github.io/n8n-test-runner/#demo), or [open the MP4](docs/demo.mp4) (1080p, 14 MB).

| Workflows and suites | A passing test |
| --- | --- |
| ![Suites](docs/img/suites.jpg) | ![Pass](docs/img/pass.jpg) |

| Create tests for a workflow | Test made from the last execution |
| --- | --- |
| ![Create](docs/img/create.jpg) | ![Editor](docs/img/editor.jpg) |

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
      branch: { "Is P1?": true }                   # IF: true/false. Switch: the output name, e.g. Approve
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
| `branch` | The node sent items to that output: `true` or `false` for an IF node, the output name for a Switch node (for example `Approve`), or an output number |
| `items` | The node output that number of items |
| `output` | The first output item contains the expected keys and values. A list compares all items. `"<any>"` matches any value |
| `error_at` | `null`: no unhandled error. A node name: that node failed |

A test with no `expect` block passes when the execution succeeds. A node name that does not exist in the workflow is reported as a failure, so typos do not pass silently.

Put node names that contain a colon in quotes, for example `ran: ["Decision: approve"]`. Without quotes, YAML reads the colon as a key.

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
├── examples/            example workflows (ticket router, invoice approval) and a failing demo suite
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

The project page is a static file, `docs/index.html`. GitHub Pages serves it from the `docs/` folder of `main`. The demo video is `docs/demo.mp4`. The page shows it when the file exists.

## Next steps

- Run tests in-process with the n8n workflow engine, without a running instance.
- Mock AI sub-nodes and sub-workflows.
- Run tests on save in the n8n editor, and show the result on the canvas.
- Store suites next to workflows in source control, and run them on each pull request.
