// Builds a disposable copy of a workflow for one test case.
//
// The copy:
// - replaces the trigger node with a Code node (same name) that emits the test input,
// - adds a Webhook node in front of it so that the runner can start the execution,
// - replaces each mocked node with a Code node (same name) that returns the fixture or throws,
// - disables all other trigger nodes,
// - removes the error workflow setting, so that test failures do not alert production.

import { randomUUID } from 'node:crypto';

export const TEST_WEBHOOK_NODE = '__n8n_test_webhook';

const TRIGGER_TYPE_PATTERN = /(trigger|webhook)$/i;
const NON_START_TRIGGERS = new Set(['n8n-nodes-base.errorTrigger']);

/** Returns true for sticky notes: canvas notes, not nodes that run. */
export function isStickyNote(node) {
	return node?.type === 'n8n-nodes-base.stickyNote';
}

/** Returns true when the node type is a trigger (a start node). */
export function isTriggerNode(node) {
	return TRIGGER_TYPE_PATTERN.test(node.type) && !NON_START_TRIGGERS.has(node.type);
}

/** Flattens `connections` into a list of { from, to, type, outputIndex, inputIndex }. */
export function listEdges(connections) {
	const edges = [];
	for (const [from, byType] of Object.entries(connections ?? {})) {
		for (const [type, outputs] of Object.entries(byType ?? {})) {
			(outputs ?? []).forEach((targets, outputIndex) => {
				for (const target of targets ?? []) {
					edges.push({ from, to: target.node, type, outputIndex, inputIndex: target.index ?? 0 });
				}
			});
		}
	}
	return edges;
}

/** Finds the trigger node to replace. Throws when the choice is ambiguous. */
export function resolveTrigger(workflow, requested) {
	const nodes = workflow.nodes ?? [];
	if (requested) {
		const node = nodes.find((n) => n.name === requested);
		if (!node) throw new Error(`Trigger node "${requested}" does not exist in the workflow.`);
		return node;
	}
	const triggers = nodes.filter((n) => isTriggerNode(n) && !n.disabled);
	if (triggers.length === 1) return triggers[0];
	if (triggers.length === 0) {
		throw new Error('The workflow has no trigger node. Set `trigger:` in the test file.');
	}
	throw new Error(
		`The workflow has ${triggers.length} triggers (${triggers.map((t) => `"${t.name}"`).join(', ')}). ` +
			'Set `trigger:` in the test file.',
	);
}

/** Normalizes a mock value into { kind: 'items', items } or { kind: 'error', message }. */
export function normalizeMock(value) {
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		const keys = Object.keys(value);
		if (keys.length === 1 && keys[0] === 'error') {
			return { kind: 'error', message: String(value.error) };
		}
	}
	const list = value === null || value === undefined ? [] : Array.isArray(value) ? value : [value];
	return { kind: 'items', items: list.map((item) => (item && typeof item === 'object' ? item : { value: item })) };
}

function codeNodeReturning(items) {
	const payload = JSON.stringify(items.map((json) => ({ json })), null, 2);
	return `// n8n test runner: fixture\nreturn ${payload};`;
}

function codeNodeThrowing(message) {
	return `// n8n test runner: injected error\nthrow new Error(${JSON.stringify(message)});`;
}

function makeCodeNode(original, jsCode) {
	const node = {
		id: original.id ?? randomUUID(),
		name: original.name,
		type: 'n8n-nodes-base.code',
		typeVersion: 2,
		position: original.position ?? [0, 0],
		parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode },
	};
	// Keep the error-handling settings, because tests check the error paths.
	for (const key of ['onError', 'continueOnFail', 'alwaysOutputData', 'executeOnce']) {
		if (original[key] !== undefined) node[key] = original[key];
	}
	return node;
}

/** Returns the names of nodes that can call external systems and are not mocked. */
export function findUnmockedExternalNodes(workflow, mockedNames, triggerName) {
	const external = /httpRequest|graphql|\.ssh|\.ftp|emailSend|\.executeCommand/i;
	return (workflow.nodes ?? [])
		.filter((n) => !n.disabled && n.name !== triggerName && !mockedNames.has(n.name))
		.filter((n) => !isTriggerNode(n))
		.filter((n) => (n.credentials && Object.keys(n.credentials).length > 0) || external.test(n.type))
		.map((n) => n.name);
}

/**
 * Builds the disposable workflow body for the public API.
 * Returns { body, webhookPath, triggerName, warnings }.
 */
export function buildTestWorkflow(workflow, test, { suiteTrigger, namePrefix = '[n8n-test]' } = {}) {
	const nodes = structuredClone(workflow.nodes ?? []);
	const byName = new Map(nodes.map((n) => [n.name, n]));
	const trigger = resolveTrigger(workflow, test.trigger ?? suiteTrigger);
	const warnings = [];

	const mocks = test.mocks ?? {};
	for (const name of Object.keys(mocks)) {
		if (!byName.has(name)) throw new Error(`Mocked node "${name}" does not exist in the workflow.`);
		if (name === trigger.name) throw new Error(`Do not mock the trigger "${name}". Use \`input:\` instead.`);
	}

	const inputItems = normalizeMock(test.input ?? {});
	if (inputItems.kind !== 'items') throw new Error('`input:` cannot be an error.');

	const out = nodes.map((node) => {
		if (node.name === trigger.name) {
			return makeCodeNode({ ...node, onError: undefined }, codeNodeReturning(inputItems.items));
		}
		if (Object.hasOwn(mocks, node.name)) {
			const mock = normalizeMock(mocks[node.name]);
			const jsCode = mock.kind === 'error' ? codeNodeThrowing(mock.message) : codeNodeReturning(mock.items);
			const replaced = makeCodeNode(node, jsCode);
			if (node.disabled) replaced.disabled = true;
			return replaced;
		}
		if (isTriggerNode(node) && !node.disabled) {
			return { ...node, disabled: true };
		}
		return node;
	});

	const webhookPath = `n8n-test-${randomUUID()}`;
	const [tx, ty] = trigger.position ?? [0, 0];
	out.push({
		id: randomUUID(),
		name: TEST_WEBHOOK_NODE,
		type: 'n8n-nodes-base.webhook',
		typeVersion: 2,
		position: [tx - 240, ty],
		webhookId: randomUUID(),
		parameters: { httpMethod: 'POST', path: webhookPath, responseMode: 'onReceived', options: {} },
	});

	const connections = structuredClone(workflow.connections ?? {});
	connections[TEST_WEBHOOK_NODE] = { main: [[{ node: trigger.name, type: 'main', index: 0 }]] };

	const unmockedExternal = findUnmockedExternalNodes(workflow, new Set(Object.keys(mocks)), trigger.name);

	const settings = {
		executionOrder: workflow.settings?.executionOrder ?? 'v1',
		saveDataSuccessExecution: 'all',
		saveDataErrorExecution: 'all',
		saveExecutionProgress: false,
		saveManualExecutions: true,
	};
	if (workflow.settings?.timezone) settings.timezone = workflow.settings.timezone;

	return {
		body: {
			name: `${namePrefix} ${workflow.name} :: ${test.name}`.slice(0, 128),
			nodes: out,
			connections,
			settings,
		},
		webhookPath,
		triggerName: trigger.name,
		unmockedExternal,
		warnings,
	};
}
