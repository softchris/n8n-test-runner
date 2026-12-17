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
