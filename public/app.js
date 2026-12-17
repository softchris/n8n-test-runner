const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
	String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

const state = {
	workflows: [], // from n8n
	workflowsError: null,
	suites: [], // test files
	graphs: {}, // suite id -> workflow graph (from a run)
	suiteErrors: {}, // suite id -> message
	results: {}, // "suite::test" -> result | 'running'
	selected: null, // { kind: 'test', suite, test } | { kind: 'workflow', id } | { kind: 'edit', suite }
	editor: null, // { suite, text, problems, message }
	filter: '',
	running: false,
	summary: null,
};
const key = (suite, test) => `${suite}::${test}`;

async function api(path, options = {}) {
	const res = await fetch(path, {
		...options,
		headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(data.message ?? res.statusText);
	return data;
}

async function loadStatus() {
	const el = $('#conn');
	try {
		const s = await api('/api/status');
		el.className = `conn ${s.connected ? 'ok' : 'bad'}`;
		el.textContent = s.connected ? `● ${s.n8nUrl}` : `● not connected: ${s.n8nUrl}`;
		el.title = s.error ?? `Tests: ${s.testsDir}`;
	} catch {
		el.className = 'conn bad';
		el.textContent = '● runner offline';
	}
}

async function loadAll() {
	const [wf, suites] = await Promise.allSettled([api('/api/workflows'), api('/api/suites')]);
	state.workflows = wf.status === 'fulfilled' ? wf.value : [];
	state.workflowsError = wf.status === 'rejected' ? wf.reason.message : null;
	state.suites = suites.status === 'fulfilled' ? suites.value : [];
	render();
}

function render() {
	renderSidebar();
	renderDetail();
	renderRunSelected();
}

function runWorkflow(id) {
	const w = state.workflows.find((x) => x.id === id);
	const ids = w ? suitesOf(w).map((s) => s.id) : [];
	if (!ids.length) return;
	if (!state.selected || state.selected.kind === 'edit') state.selected = { kind: 'workflow', id };
	run({ suites: ids });
}

/** The workflow that the current selection belongs to, or null. */
function selectedWorkflow() {
	const sel = state.selected;
	if (!sel) return null;
	if (sel.kind === 'workflow') return state.workflows.find((w) => w.id === sel.id) ?? null;
	const suite = state.suites.find((s) => s.id === sel.suite);
	return suite ? workflowOf(suite) : null;
}

function renderRunSelected() {
	const btn = $('#run-selected');
	const w = selectedWorkflow();
	const has = w && suitesOf(w).length;
	btn.hidden = !has;
	if (has) {
		btn.textContent = `▶ Run "${w.name.length > 28 ? `${w.name.slice(0, 27)}…` : w.name}"`;
		btn.dataset.runWorkflow = w.id;
		btn.disabled = state.running;
	}
}

/** Finds the n8n workflow that a suite targets (by ID or by name). */
function workflowOf(suite) {
	const ref = String(suite.workflow ?? '');
	return state.workflows.find((w) => w.id === ref) ?? state.workflows.find((w) => w.name === ref) ?? null;
}

function suitesOf(workflow) {
	return state.suites.filter((s) => workflowOf(s)?.id === workflow.id);
}

function statusOf(suite, test) {
	const r = state.results[key(suite, test)];
	if (r === 'running') return 'running';
	return r?.status ?? 'idle';
}

function suiteStatus(s) {
	if (state.suiteErrors[s.id] || s.problems.length) return 'error';
	const statuses = s.tests.map((t) => statusOf(s.id, t.name));
	if (statuses.includes('running')) return 'running';
	if (statuses.includes('error')) return 'error';
	if (statuses.includes('fail')) return 'fail';
	if (statuses.length && statuses.every((x) => x === 'pass')) return 'pass';
	return 'idle';
}

function icon(status) {
	const glyph = { pass: '✓', fail: '✕', error: '!', idle: '', running: '' }[status];
	return `<span class="icon ${status}">${glyph}</span>`;
}

function isSelected(sel) {
	const s = state.selected;
	if (!s || s.kind !== sel.kind) return false;
	return Object.entries(sel).every(([k, v]) => s[k] === v);
}

// ---- Sidebar ---------------------------------------------------------------------------------

function renderSuiteBlock(s, { showFile }) {
	const problems = [...s.problems, state.suiteErrors[s.id]].filter(Boolean);
	return `
		<div class="suite-file">
			${icon(suiteStatus(s))}
			<span class="file" title="${esc(s.id)}">${esc(showFile ? s.id : `${s.tests.length} test${s.tests.length === 1 ? '' : 's'} · ${s.id}`)}</span>
			<button class="btn ghost small" data-edit="${esc(s.id)}" title="Edit tests">✎</button>
			<button class="btn ghost small run-suite" data-run-suite="${esc(s.id)}" title="Run this suite">▶ suite</button>
		</div>
		${problems.length ? `<div class="suite-problem">${esc(problems.join('\n'))}</div>` : ''}
		${s.tests
			.map((t) => {
				const r = state.results[key(s.id, t.name)];
				const sel = isSelected({ kind: 'test', suite: s.id, test: t.name });
				return `
				<div class="test-row ${sel ? 'selected' : ''}" data-suite="${esc(s.id)}" data-test="${esc(t.name)}">
					${icon(statusOf(s.id, t.name))}
					<span class="name" title="${esc(t.name)}">${esc(t.name)}</span>
					${r && r !== 'running' ? `<span class="ms">${r.durationMs}ms</span>` : ''}
					<button class="btn ghost small run-one" data-run-suite="${esc(s.id)}" data-run-test="${esc(t.name)}" title="Run test">▶</button>
				</div>`;
			})
			.join('')}`;
}

function renderSidebar() {
	const root = $('#suites');
	const q = state.filter.trim().toLowerCase();
	const match = (name) => !q || String(name).toLowerCase().includes(q);

	const withTests = state.workflows.filter((w) => suitesOf(w).length && match(w.name));
	const withoutTests = state.workflows.filter((w) => !suitesOf(w).length && match(w.name));
	const orphans = state.suites.filter((s) => !workflowOf(s) && match(s.workflow ?? s.id));

	const parts = [];
	if (state.workflowsError) {
		parts.push(`<div class="suite-problem" style="margin:10px 14px">Cannot list workflows: ${esc(state.workflowsError)}</div>`);
	}

	parts.push(`<div class="group-head">With tests <span>${withTests.length}</span></div>`);
	if (!withTests.length) parts.push('<div class="group-empty">No workflow has tests yet. Pick one below.</div>');
	for (const w of withTests) {
		const suites = suitesOf(w);
		parts.push(`
			<div class="suite">
				<div class="wf-row ${isSelected({ kind: 'workflow', id: w.id }) ? 'selected' : ''}" data-workflow="${esc(w.id)}">
					<span class="wf">${esc(w.name)}</span>
					${w.active ? '<span class="dot-active" title="Published"></span>' : ''}
					<button class="btn small run-wf" data-run-workflow="${esc(w.id)}" title="Run all suites of this workflow">▶ Run</button>
				</div>
				${suites.map((s) => renderSuiteBlock(s, { showFile: false })).join('')}
			</div>`);
	}

	parts.push(`<div class="group-head">Without tests <span>${withoutTests.length}</span></div>`);
	for (const w of withoutTests) {
		parts.push(`
			<div class="wf-row plain ${isSelected({ kind: 'workflow', id: w.id }) ? 'selected' : ''}" data-workflow="${esc(w.id)}">
				<span class="wf">${esc(w.name)}</span>
				${w.active ? '<span class="dot-active" title="Published"></span>' : ''}
				<button class="btn ghost small add" data-workflow="${esc(w.id)}" title="Create test suite">＋</button>
			</div>`);
	}

	if (orphans.length) {
		parts.push(`<div class="group-head">Test files with no matching workflow <span>${orphans.length}</span></div>`);
		for (const s of orphans) {
			parts.push(`<div class="suite">
				<div class="suite-problem">Workflow "${esc(s.workflow)}" is not on this n8n instance.</div>
				${renderSuiteBlock(s, { showFile: true })}
			</div>`);
		}
	}
	root.innerHTML = parts.join('');
}

function renderSummary() {
	const s = state.summary;
	$('#summary').innerHTML = s
		? `<span><span class="n" style="color:var(--pass)">${s.pass}</span> passed</span>
		   <span><span class="n" style="color:var(--fail)">${s.fail}</span> failed</span>
		   ${s.error ? `<span><span class="n" style="color:var(--warn)">${s.error}</span> errors</span>` : ''}
		   <span style="color:var(--muted)">${(s.durationMs / 1000).toFixed(1)}s</span>`
		: '';
}

// ---- Workflow graph -----------------------------------------------------------------------

const NODE_W = 150;
const NODE_H = 46;

function renderGraph(graph, result, test) {
	if (!graph) return '<div class="card-body empty" style="margin:0">Run the test to load the workflow.</div>';
	const trace = new Map((result?.trace ?? []).map((t) => [t.node, t]));
	const mocked = new Set(Object.keys(test?.mocks ?? {}));
	const trigger = result?.trigger;
	const xs = graph.nodes.map((n) => n.position[0]);
	const ys = graph.nodes.map((n) => n.position[1]);
	const pad = 30;
	const minX = Math.min(...xs) - pad;
	const minY = Math.min(...ys) - pad - 14;
	const width = Math.max(...xs) - minX + NODE_W + pad;
	const height = Math.max(...ys) - minY + NODE_H + pad + 10;
	const pos = new Map(graph.nodes.map((n) => [n.name, { x: n.position[0] - minX, y: n.position[1] - minY }]));

	const edges = graph.edges
		.filter((e) => e.type === 'main' && pos.has(e.from) && pos.has(e.to))
		.map((e) => {
			const a = pos.get(e.from);
			const b = pos.get(e.to);
			const outs = Math.max(1, graph.edges.filter((x) => x.from === e.from && x.type === 'main').reduce((m, x) => Math.max(m, x.outputIndex + 1), 1));
			const x1 = a.x + NODE_W;
			const y1 = a.y + (NODE_H * (e.outputIndex + 1)) / (outs + 1);
			const x2 = b.x;
			const y2 = b.y + NODE_H / 2;
			const dx = Math.max(40, Math.abs(x2 - x1) / 2);
			const hot = trace.has(e.from) && trace.has(e.to) && (trace.get(e.from).outputs[e.outputIndex] ?? 0) > 0;
			return `<path class="edge ${hot ? 'hot' : ''}" d="M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}"/>`;
		})
		.join('');

	const nodes = graph.nodes
		.map((n) => {
			const p = pos.get(n.name);
			const t = trace.get(n.name);
			const cls = ['node', t ? 'ran' : '', t?.error ? 'err' : '', mocked.has(n.name) ? 'mocked' : '', n.disabled ? 'disabled' : '']
				.filter(Boolean)
				.join(' ');
			const label = n.name.length > 22 ? `${n.name.slice(0, 21)}…` : n.name;
			const type = n.type.split('.').pop();
			const tags = [];
			if (mocked.has(n.name)) tags.push('<tspan class="tag mock">MOCK </tspan>');
			if (n.name === trigger) tags.push('<tspan class="tag trig">INPUT</tspan>');
			const count = t ? (t.outputs.length > 1 ? t.outputs.join(' | ') : String(t.items)) : '';
			return `<g class="${cls}" transform="translate(${p.x},${p.y})">
				<title>${esc(n.name)} (${esc(n.type)})${t ? `\nitems per output: ${t.outputs.join(', ')}` : '\ndid not run'}${t?.error ? `\nerror: ${esc(t.error)}` : ''}</title>
				<rect width="${NODE_W}" height="${NODE_H}" rx="7"/>
				<text x="10" y="19" style="font-weight:600">${esc(label)}</text>
				<text x="10" y="35" style="font-size:10px">${esc(type)}</text>
				${count ? `<text class="count" x="${NODE_W - 8}" y="35" text-anchor="end">${esc(count)}</text>` : ''}
				${tags.length ? `<text x="0" y="-5">${tags.join('')}</text>` : ''}
			</g>`;
		})
		.join('');

	return `<svg class="graph" viewBox="0 0 ${width} ${height}" style="max-height:${Math.min(height, 520)}px">${edges}${nodes}</svg>
		<div class="legend">
			<span><i style="border-color:var(--pass);background:var(--pass-bg)"></i>ran</span>
			<span><i style="border-color:var(--skip)"></i>did not run</span>
			<span><i style="border-color:var(--fail);background:var(--fail-bg)"></i>error</span>
			<span><i style="border-color:var(--mock);border-style:dashed"></i>mocked</span>
			<span>numbers = items out (per output)</span>
		</div>`;
}

// ---- Detail panel ----------------------------------------------------------------------------

function renderDetail() {
	const root = $('#detail');
	const sel = state.selected;
	if (!sel) {
		const s = state.summary;
		root.innerHTML = s
			? `<div class="empty">${s.pass} passed · ${s.fail} failed · ${s.error} errors. Select a test to see details.</div>`
			: `<div class="empty">${state.workflows.length} workflows on this instance, ${state.suites.length} test file(s).<br>
				Select a workflow to create tests, or click <b>Run all</b>.</div>`;
		return;
	}
	if (sel.kind === 'workflow') return renderWorkflowDetail(root, sel.id);
	if (sel.kind === 'edit') return renderEditor(root);
	return renderTestDetail(root, sel.suite, sel.test);
}

function renderWorkflowDetail(root, id) {
	const w = state.workflows.find((x) => x.id === id);
	if (!w) {
		root.innerHTML = '<div class="empty">This workflow is not on the instance.</div>';
		return;
	}
	const suites = suitesOf(w);
	const triggers = w.nodes.filter((n) => n.trigger && !n.disabled);
	root.innerHTML = `
		<div class="d-head">
			<h2>${esc(w.name)}</h2>
			${w.active ? '<span class="badge pass">published</span>' : ''}
		</div>
		<div class="d-sub">ID <span class="mono">${esc(w.id)}</span> · ${w.nodes.length} nodes ·
			trigger: ${triggers.length ? esc(triggers.map((t) => t.name).join(', ')) : '<b style="color:var(--fail)">none</b>'}</div>
		${
			suites.length
				? `<div class="card"><h3>Test suites <span class="hint">${suites.length}</span>
					<span class="spacer"></span><button class="btn small" data-run-workflow="${esc(w.id)}">▶ Run all ${suites.length > 1 ? `${suites.length} suites` : 'tests'}</button></h3>
					<table><thead><tr><th></th><th>File</th><th>Tests</th><th>Last result</th><th></th></tr></thead><tbody>
					${suites
						.map((s) => {
							const res = s.tests.map((t) => state.results[key(s.id, t.name)]).filter((r) => r && r !== 'running');
							const pass = res.filter((r) => r.status === 'pass').length;
							return `<tr>
								<td>${icon(suiteStatus(s))}</td>
								<td class="mono">${esc(s.id)}</td>
								<td>${s.tests.length}</td>
								<td>${res.length ? `${pass}/${s.tests.length} passed` : '<span style="color:var(--muted)">not run</span>'}</td>
								<td style="text-align:right;white-space:nowrap">
									<button class="btn small" data-edit="${esc(s.id)}">✎ Edit</button>
									<button class="btn small" data-run-suite="${esc(s.id)}">▶ Run</button>
								</td></tr>`;
						})
						.join('')}
					</tbody></table></div>`
				: ''
		}
		<div class="card">
			<h3>${suites.length ? 'Add another test suite' : 'Create a test suite'}</h3>
			<div class="card-body create">
				<div>
					<button class="btn primary" data-create="${esc(w.id)}" data-from-exec="1">From the last execution</button>
					<p>Uses the input of the last run, saves the real responses of external nodes as mocks,
					and asserts the same path. A good first regression test.</p>
				</div>
				<div>
					<button class="btn" data-create="${esc(w.id)}">Blank suite</button>
					<p>One empty test, with a mock placeholder for each node that calls an external system.</p>
				</div>
			</div>
			${suites.length ? `<div class="card-body" style="border-top:1px solid var(--border)">Test files: ${suites.map((s) => `<a href="#" data-edit="${esc(s.id)}" class="mono">${esc(s.id)}</a>`).join(', ')}</div>` : ''}
		</div>
		<div class="card"><h3>Workflow</h3>${renderGraph(w, null, null)}</div>`;
}

function renderEditor(root) {
	const ed = state.editor;
	if (!ed) return;
	root.innerHTML = `
		<div class="d-head">
			<h2>Edit tests</h2><span class="mono" style="color:var(--muted)">${esc(ed.suite)}</span>
			<div class="spacer"></div>
			<button class="btn" data-editor="cancel">Close</button>
			<button class="btn" data-editor="save">Save</button>
			<button class="btn primary" data-editor="run">Save and run</button>
		</div>
		${ed.message ? `<div class="notice ${ed.messageKind ?? 'warn'}">${esc(ed.message)}</div>` : ''}
		${(ed.problems ?? []).map((p) => `<div class="notice error">${esc(p)}</div>`).join('')}
		<textarea id="yaml" class="yaml" spellcheck="false">${esc(ed.text)}</textarea>
		<details class="help"><summary>Format help</summary><pre class="def">tests:
  - name: my test
    input: { field: "value" }          # trigger output (object or list)
    mocks:
      Some Node: { result: 1 }         # node returns this
      Other Node: { error: "timeout" } # node throws
    expect:
      status: success                  # or error
      ran: [Node A]
      not_ran: [Node B]
      branch: { "My IF": true }        # true/false or output index
      items: { Node A: 2 }
      output: { Node A: { field: "value" } }   # partial match, "&lt;any&gt;" = any value
      error_at: null                   # or a node name</pre></details>`;
	const ta = $('#yaml');
	ta.addEventListener('input', () => (ed.text = ta.value));
	ta.addEventListener('keydown', (e) => {
		if (e.key === 'Tab') {
			e.preventDefault();
			ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
			ed.text = ta.value;
		}
		if ((e.metaKey || e.ctrlKey) && e.key === 's') {
			e.preventDefault();
			saveEditor(false);
		}
	});
}

function renderTestDetail(root, suite, testName) {
	const suiteDef = state.suites.find((s) => s.id === suite);
	const test = suiteDef?.tests.find((t) => t.name === testName);
	const r = state.results[key(suite, testName)];
	const result = r && r !== 'running' ? r : null;
	const status = r === 'running' ? 'running' : (result?.status ?? 'idle');
	const graph = state.graphs[suite] ?? (suiteDef ? workflowOf(suiteDef) : null);

	const assertions = result?.assertions?.length
		? result.assertions
				.map(
					(a) => `<div class="assert">${icon(a.pass ? 'pass' : 'fail')}<div><div class="label">${esc(a.label)}</div>
					${!a.pass && a.message ? `<div class="msg">${esc(a.message)}</div>` : ''}</div></div>`,
				)
				.join('')
		: `<div style="color:var(--muted)">${status === 'running' ? 'Running…' : 'Not run yet.'}</div>`;

	const traceRows = (result?.trace ?? [])
		.map(
			(t, i) => `<tr>
				<td class="mono">${i + 1}</td>
				<td>${esc(t.node)}${result.mocked.includes(t.node) ? '<span class="pill mock">MOCK</span>' : ''}${t.node === result.trigger ? '<span class="pill trig">INPUT</span>' : ''}</td>
				<td class="mono">${t.outputs.length > 1 ? t.outputs.map((c, j) => `out${j}: ${c}`).join(' · ') : t.items}</td>
				<td class="mono">${t.executionTime} ms</td>
				<td class="err">${esc(t.error ?? '')}</td>
			</tr>`,
		)
		.join('');

	const notRan = graph && result ? graph.nodes.filter((n) => !result.trace.some((t) => t.node === n.name)).map((n) => n.name) : [];

	root.innerHTML = `
		<div class="d-head">
			<span class="badge ${status === 'running' ? 'idle' : status}">${status}</span>
			<h2>${esc(testName)}</h2>
			<div class="spacer"></div>
			<button class="btn" data-edit="${esc(suite)}">✎ Edit</button>
			<button class="btn" data-run-suite="${esc(suite)}" data-run-test="${esc(testName)}">▶ Run test</button>
		</div>
		<div class="d-sub">
			${esc(graph?.name ?? suiteDef?.workflow)} · <span class="mono">${esc(suite)}</span>
			${result ? ` · ${result.durationMs} ms` : ''}
			${result?.executionStatus ? ` · execution: ${esc(result.executionStatus)}` : ''}
			${result?.workflowVersion?.updatedAt ? ` · ran against the workflow as saved ${esc(new Date(result.workflowVersion.updatedAt).toLocaleString())}` : ''}
			${result?.executionUrl ? ` · <a href="${esc(result.executionUrl)}" target="_blank">open kept execution in n8n ↗</a>` : ''}
		</div>
		${result?.errorMessage ? `<div class="notice error">The test could not run: ${esc(result.errorMessage)}</div>` : ''}
		${(result?.warnings ?? []).map((w) => `<div class="notice warn">⚠ ${esc(w)}</div>`).join('')}

		<div class="card">
			<h3>Assertions ${result ? `<span class="hint">${result.assertions.filter((a) => a.pass).length}/${result.assertions.length} passed</span>` : ''}</h3>
			<div class="card-body">${assertions}</div>
		</div>

		<div class="card">
			<h3>Execution path ${result?.unhandledError ? `<span class="hint" style="color:var(--fail)">unhandled error at "${esc(result.unhandledError.node)}": ${esc(result.unhandledError.message)}</span>` : ''}</h3>
			${renderGraph(graph, result, test)}
		</div>

		${
			result?.trace?.length
				? `<div class="card">
					<h3>What ran <span class="hint">in order${notRan.length ? ` · did not run: ${esc(notRan.join(', '))}` : ''}</span></h3>
					<table><thead><tr><th>#</th><th>Node</th><th>Items out</th><th>Time</th><th>Error</th></tr></thead>
					<tbody>${traceRows}</tbody></table>
				</div>`
				: ''
		}

		<div class="card">
			<details>
				<summary><h3 style="display:inline-flex;border:0">Test definition</h3></summary>
				<div class="card-body"><pre class="def">${esc(JSON.stringify({ input: test?.input, mocks: test?.mocks, expect: test?.expect }, null, 2))}</pre></div>
			</details>
		</div>`;
}

// ---- Create and edit -------------------------------------------------------------------------

async function createSuite(workflowId, fromExecution) {
	try {
		const { id, warnings } = await api('/api/suites/new', {
			method: 'POST',
			body: JSON.stringify({ workflowId, fromExecution }),
		});
		await loadAll();
		await openEditor(id, warnings.join('\n') || `Created ${id}. Check the test, then click "Save and run".`, warnings.length ? 'warn' : 'ok');
	} catch (err) {
		alertBar(err.message);
	}
}

async function openEditor(id, message = null, messageKind = 'warn') {
	try {
		const { text } = await api(`/api/suites/raw?id=${encodeURIComponent(id)}`);
		state.editor = { suite: id, text, problems: [], message, messageKind };
		state.selected = { kind: 'edit', suite: id };
		render();
	} catch (err) {
		alertBar(err.message);
	}
}

async function saveEditor(andRun) {
	const ed = state.editor;
	try {
		const { problems } = await api('/api/suites/raw', { method: 'PUT', body: JSON.stringify({ id: ed.suite, text: ed.text }) });
		ed.problems = problems;
		ed.message = problems.length ? null : 'Saved.';
		ed.messageKind = 'ok';
		await loadAll();
		if (andRun && !problems.length) {
			const suite = state.suites.find((s) => s.id === ed.suite);
			const first = suite?.tests[0]?.name;
			if (first) state.selected = { kind: 'test', suite: ed.suite, test: first };
			run({ suite: ed.suite });
		}
	} catch (err) {
		ed.problems = [err.message];
		ed.message = null;
		renderDetail();
	}
}

// ---- Running ------------------------------------------------------------------------------

async function run(filter = {}) {
	if (state.running) return;
	state.running = true;
	$('#run-all').disabled = true;
	$('#run-all').textContent = 'Running…';
	for (const s of state.suites) {
		if (filter.suite && filter.suite !== s.id) continue;
		if (filter.suites && !filter.suites.includes(s.id)) continue;
		delete state.suiteErrors[s.id];
		for (const t of s.tests) {
			if (filter.test && filter.test !== t.name) continue;
			delete state.results[key(s.id, t.name)];
		}
	}
	render();

	try {
		const res = await fetch('/api/run', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(filter),
		});
		if (!res.ok) throw new Error((await res.json()).message);
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			let nl;
			while ((nl = buffer.indexOf('\n')) >= 0) {
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				if (line.trim()) handleEvent(JSON.parse(line));
			}
		}
	} catch (err) {
		alertBar(err.message);
	} finally {
		state.running = false;
		$('#run-all').disabled = false;
		$('#run-all').textContent = 'Run all';
		render();
	}
}

function handleEvent(e) {
	if (e.type === 'suite-start') {
		if (e.workflow) state.graphs[e.suite] = e.workflow;
		if (e.error) state.suiteErrors[e.suite] = e.error;
	} else if (e.type === 'test-start') {
		state.results[key(e.suite, e.test)] = 'running';
		if (!state.selected || state.selected.kind !== 'test') state.selected = { kind: 'test', suite: e.suite, test: e.test };
	} else if (e.type === 'test-end') {
		state.results[key(e.suite, e.test)] = e.result;
		// Jump to the first failure so it is visible without a click.
		const sel = state.selected?.kind === 'test' && state.results[key(state.selected.suite, state.selected.test)];
		if (e.result.status !== 'pass' && sel?.status === 'pass') state.selected = { kind: 'test', suite: e.suite, test: e.test };
	} else if (e.type === 'run-end') {
		state.summary = e.summary;
		renderSummary();
	} else if (e.type === 'fatal') {
		alertBar(e.message);
	}
	render();
}

function alertBar(message) {
	$('#detail').insertAdjacentHTML('afterbegin', `<div class="notice error">${esc(message)}</div>`);
}

// ---- Events -------------------------------------------------------------------------------

document.addEventListener('click', (ev) => {
	const t = ev.target;
	const wfRun = t.closest('[data-run-workflow]');
	if (wfRun) {
		ev.stopPropagation();
		runWorkflow(wfRun.dataset.runWorkflow);
		return;
	}
	const runBtn = t.closest('[data-run-suite]');
	if (runBtn) {
		ev.stopPropagation();
		const filter = { suite: runBtn.dataset.runSuite };
		if (runBtn.dataset.runTest) {
			filter.test = runBtn.dataset.runTest;
			state.selected = { kind: 'test', suite: filter.suite, test: filter.test };
		}
		run(filter);
		return;
	}
	const editBtn = t.closest('[data-edit]');
	if (editBtn) {
		ev.preventDefault();
		ev.stopPropagation();
		openEditor(editBtn.dataset.edit);
		return;
	}
	const createBtn = t.closest('[data-create]');
	if (createBtn) {
		createSuite(createBtn.dataset.create, !!createBtn.dataset.fromExec);
		return;
	}
	const edAction = t.closest('[data-editor]');
	if (edAction) {
		const action = edAction.dataset.editor;
		if (action === 'cancel') {
			state.selected = null;
			state.editor = null;
			render();
		} else saveEditor(action === 'run');
		return;
	}
	const row = t.closest('.test-row');
	if (row) {
		state.selected = { kind: 'test', suite: row.dataset.suite, test: row.dataset.test };
		render();
		return;
	}
	const wf = t.closest('[data-workflow]');
	if (wf) {
		state.selected = { kind: 'workflow', id: wf.dataset.workflow };
		render();
	}
});
$('#run-all').addEventListener('click', () => run({}));
$('#reload').addEventListener('click', () => {
	loadAll();
	loadStatus();
});
$('#filter').addEventListener('input', (e) => {
	state.filter = e.target.value;
	renderSidebar();
});

loadStatus();
loadAll();
