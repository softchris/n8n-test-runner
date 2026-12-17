import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildTestWorkflow, normalizeMock, resolveTrigger, TEST_WEBHOOK_NODE } from '../src/transform.js';
import { checkExpectations, deepMatch } from '../src/assert.js';

const workflow = JSON.parse(readFileSync(new URL('../examples/ticket-router.workflow.json', import.meta.url)));

test('deepMatch: subset match, arrays, and <any>', () => {
	assert.deepEqual(deepMatch({ a: 1 }, { a: 1, b: 2 }), []);
	assert.equal(deepMatch({ a: 1 }, { a: 2 }).length, 1);
	assert.deepEqual(deepMatch([{ a: 1 }], [{ a: 1, x: 0 }]), []);
	assert.equal(deepMatch([{ a: 1 }], [{ a: 1 }, { a: 2 }]).length, 1);
	assert.deepEqual(deepMatch({ id: '<any>' }, { id: 'abc' }), []);
	assert.equal(deepMatch({ id: '<any>' }, {}).length, 1);
});

test('normalizeMock: error object, single item, list', () => {
	assert.deepEqual(normalizeMock({ error: 'boom' }), { kind: 'error', message: 'boom' });
	assert.deepEqual(normalizeMock({ a: 1 }), { kind: 'items', items: [{ a: 1 }] });
	assert.deepEqual(normalizeMock([{ error: 'x' }]), { kind: 'items', items: [{ error: 'x' }] });
});

test('resolveTrigger: finds the single trigger', () => {
	assert.equal(resolveTrigger(workflow).name, 'Manual Trigger');
	assert.throws(() => resolveTrigger(workflow, 'Nope'), /does not exist/);
});

test('buildTestWorkflow: replaces trigger and mocks, adds webhook', () => {
	const { body, warnings } = buildTestWorkflow(workflow, {
		name: 't',
		input: { priority: 'P1' },
		mocks: { 'Get Customer': { error: 'down' }, 'Notify On-call': { ok: true } },
	});
	const byName = Object.fromEntries(body.nodes.map((n) => [n.name, n]));
	assert.equal(byName['Manual Trigger'].type, 'n8n-nodes-base.code');
	assert.match(byName['Manual Trigger'].parameters.jsCode, /"priority": "P1"/);
	assert.equal(byName['Get Customer'].type, 'n8n-nodes-base.code');
	assert.equal(byName['Get Customer'].onError, 'continueErrorOutput');
	assert.match(byName['Get Customer'].parameters.jsCode, /throw new Error\("down"\)/);
	assert.equal(byName[TEST_WEBHOOK_NODE].type, 'n8n-nodes-base.webhook');
	assert.deepEqual(body.connections[TEST_WEBHOOK_NODE].main[0][0].node, 'Manual Trigger');
	assert.equal(body.settings.errorWorkflow, undefined);
	assert.equal(warnings.length, 0);
});

test('buildTestWorkflow: rejects unknown mocked node', () => {
	assert.throws(() => buildTestWorkflow(workflow, { name: 't', mocks: { Typo: {} } }), /does not exist/);
});

test('checkExpectations: branch, ran, output, error_at', () => {
	const run = (main, extra = {}) => [{ startTime: 1, executionTime: 1, data: { main }, ...extra }];
	const execution = {
		status: 'success',
		data: {
			resultData: {
				runData: {
					'Manual Trigger': run([[{ json: { priority: 'P1' } }]]),
					'Is P1?': run([[{ json: { tier: 'gold' } }], []]),
					'Build Alert': run([[{ json: { channel: '#oncall' } }]]),
				},
			},
		},
	};
	const names = new Set(workflow.nodes.map((n) => n.name));
	const results = checkExpectations(
		{
			status: 'success',
			ran: ['Build Alert'],
			not_ran: ['Add to Backlog'],
			branch: { 'Is P1?': true },
			output: { 'Build Alert': { channel: '#oncall' } },
			items: { 'Build Alert': 1 },
			error_at: null,
		},
		execution,
		names,
	);
	assert.ok(results.every((r) => r.pass), JSON.stringify(results.filter((r) => !r.pass)));

	const failing = checkExpectations({ branch: { 'Is P1?': false }, ran: ['Typo'] }, execution, names);
	assert.equal(failing.filter((r) => !r.pass).length, 2);
	assert.match(failing[0].message, /does not exist/);
});

// A Switch node shaped like a real invoice policy: three renamed rules and a renamed fallback.
const policy = {
	name: 'Check policy',
	type: 'n8n-nodes-base.switch',
	parameters: {
		rules: {
			values: [
				{ outputKey: 'Not found', renameOutput: true },
				{ outputKey: 'Reject', renameOutput: true },
				{ outputKey: 'Escalate', renameOutput: true },
			],
		},
		options: { fallbackOutput: 'extra', renameFallbackOutput: 'Approve' },
	},
};

test('outputNames: IF and Switch with renamed outputs and fallback', async () => {
	const { outputNames } = await import('../src/assert.js');
	assert.deepEqual(outputNames({ type: 'n8n-nodes-base.if' }), ['true', 'false']);
	assert.deepEqual(outputNames(policy), ['Not found', 'Reject', 'Escalate', 'Approve']);
	assert.deepEqual(outputNames({ type: 'n8n-nodes-base.set' }), []);
});

test('checkExpectations: branch by output name', () => {
	const execution = {
		status: 'success',
		data: { resultData: { runData: { 'Check policy': [{ startTime: 1, data: { main: [[], [], [], [{ json: {} }]] } }] } } },
	};
	const names = new Set(['Check policy']);
	const nodes = new Map([['Check policy', policy]]);
	const [ok] = checkExpectations({ branch: { 'Check policy': 'Approve' } }, execution, names, nodes);
	assert.equal(ok.pass, true);
	const [bad] = checkExpectations({ branch: { 'Check policy': 'Escalate' } }, execution, names, nodes);
	assert.equal(bad.pass, false);
	assert.match(bad.message, /Approve \(output 3\)/);
	const [typo] = checkExpectations({ branch: { 'Check policy': 'Aprove' } }, execution, names, nodes);
	assert.match(typo.message, /Outputs: Not found, Reject, Escalate, Approve/);
});

test('scaffoldSuite: branch by name, no sticky notes in not_ran', async () => {
	const { scaffoldSuite } = await import('../src/scaffold.js');
	const { parse } = await import('yaml');
	const wf = {
		id: 'wf1',
		name: 'Check invoice approval',
		nodes: [
			{ name: 'When called by an agent', type: 'n8n-nodes-base.executeWorkflowTrigger', parameters: {} },
			{ name: 'Get invoice', type: 'n8n-nodes-base.dataTable', parameters: {} },
			policy,
			{ name: 'Decision: approve', type: 'n8n-nodes-base.set', parameters: {} },
			{ name: 'Decision: reject', type: 'n8n-nodes-base.set', parameters: {} },
			{ name: 'Sticky Note policy', type: 'n8n-nodes-base.stickyNote', parameters: {} },
		],
		connections: {},
	};
	const run = (main) => [{ data: { main } }];
	const execution = {
		id: '110',
		status: 'success',
		data: {
			resultData: {
				runData: {
					'When called by an agent': run([[{ json: { invoiceId: 'INV-1007' } }]]),
					'Get invoice': run([[{ json: { amount: 960 } }]]),
					'Check policy': run([[], [], [], [{ json: { amount: 960 } }]]),
					'Decision: approve': run([[{ json: { decision: 'approve' } }]]),
				},
			},
		},
	};
	const suite = parse(scaffoldSuite(wf, execution).text);
	const t = suite.tests[0];
	assert.deepEqual(t.input, { invoiceId: 'INV-1007' });
	assert.deepEqual(t.expect.branch, { 'Check policy': 'Approve' });
	assert.deepEqual(t.expect.not_ran, ['Decision: reject']);
});
