// Creates the YAML text of a new test suite for a workflow.
// With an execution, the suite records that run: the trigger output becomes `input`,
// the output of each external node becomes a mock, and the path becomes `ran` / `not_ran`.

import { stringify } from 'yaml';
import { outputNames } from './assert.js';
import { findUnmockedExternalNodes, isStickyNote, isTriggerNode } from './transform.js';

export function slugify(name) {
	return (
		String(name)
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 60) || 'workflow'
	);
}

function pickTrigger(workflow) {
	const triggers = (workflow.nodes ?? []).filter((n) => isTriggerNode(n) && !n.disabled);
	return { trigger: triggers[0] ?? null, count: triggers.length };
}

function firstOutputItems(runData, name) {
	const runs = runData?.[name] ?? [];
	for (const run of runs) {
		for (const items of run.data?.main ?? []) {
			if (items?.length) return items.map((i) => i.json);
		}
	}
	return null;
}

const NOISY_HEADERS = new Set(['host', 'user-agent', 'accept', 'accept-encoding', 'connection', 'content-length', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip']);

/** Removes transport noise from a captured webhook item, so the test is short and stable. */
function cleanTriggerItem(item) {
	if (!item || typeof item !== 'object' || !('webhookUrl' in item || 'executionMode' in item)) return item;
	const { webhookUrl, executionMode, ...rest } = item;
	if (rest.headers && typeof rest.headers === 'object') {
		rest.headers = Object.fromEntries(Object.entries(rest.headers).filter(([k]) => !NOISY_HEADERS.has(k.toLowerCase())));
	}
	for (const k of ['params', 'query', 'headers']) {
		if (rest[k] && typeof rest[k] === 'object' && Object.keys(rest[k]).length === 0) delete rest[k];
	}
	return rest;
}

function single(items) {
	if (!items) return {};
	return items.length === 1 ? items[0] : items;
}

/** Returns { text, warnings }. */
export function scaffoldSuite(workflow, execution = null) {
	const warnings = [];
	const { trigger, count } = pickTrigger(workflow);
	const external = trigger ? findUnmockedExternalNodes(workflow, new Set(), trigger.name) : [];
	const header = [
		`# Tests for the workflow "${workflow.name}".`,
		'# Format: see README.md. Mocked nodes return the fixture, or throw with { error: "..." }.',
	];
	if (!trigger) {
		warnings.push('The workflow has no trigger node. Add a trigger in n8n, or set `trigger:` to a start node.');
		header.push('# WARNING: the workflow has no trigger node. Set `trigger:` to the first node.');
	}
	if (count > 1) header.push(`# The workflow has ${count} triggers. The tests use "${trigger.name}".`);

	const suite = { workflow: workflow.id };
	if (count > 1) suite.trigger = trigger.name;

	const runData = execution?.data?.resultData?.runData;
	let test;
	if (runData && trigger && runData[trigger.name]) {
		const ran = Object.keys(runData).filter((n) => n !== trigger.name);
		const notRan = (workflow.nodes ?? [])
			.filter((n) => !n.disabled && !runData[n.name] && !isTriggerNode(n) && !isStickyNote(n))
			.map((n) => n.name);
		// For each IF or Switch node that ran, record the branch it took, by output name.
		const branch = {};
		for (const node of workflow.nodes ?? []) {
			const names = outputNames(node);
			const runs = runData[node.name];
			if (!names.length || !runs) continue;
			const main = runs[runs.length - 1]?.data?.main ?? [];
			const idx = main.findIndex((items) => items?.length);
			if (idx < 0) continue;
			const name = names[idx];
			branch[node.name] = name === 'true' ? true : name === 'false' ? false : /^\d+$/.test(name) ? idx : name;
		}
		const mocks = {};
		for (const name of external) {
			const items = firstOutputItems(runData, name);
			if (items) mocks[name] = single(items);
		}
		test = {
			name: `replay of execution ${execution.id}`,
			input: single(firstOutputItems(runData, trigger.name)?.map(cleanTriggerItem)),
			...(Object.keys(mocks).length ? { mocks } : {}),
			expect: {
				status: execution.status === 'error' ? 'error' : 'success',
				...(Object.keys(branch).length ? { branch } : {}),
				...(ran.length ? { ran } : {}),
				...(notRan.length ? { not_ran: notRan } : {}),
			},
		};
		header.push(
			`# The first test was made from execution ${execution.id}. Real responses of external nodes are now mocks.`,
		);
	} else {
		if (execution === undefined) {
			// No request for an execution.
		} else if (execution === null) {
			warnings.push('No finished execution with data exists for this workflow. The suite is blank.');
		}
		const mocks = Object.fromEntries(external.map((name) => [name, {}]));
		test = {
			name: 'happy path',
			input: {},
			...(Object.keys(mocks).length ? { mocks } : {}),
			expect: { status: 'success' },
		};
		if (external.length) header.push('# The mocks below are for nodes that call external systems. Fill in their responses.');
	}
	suite.tests = [test];

	const text = `${header.join('\n')}\n${stringify(suite, { lineWidth: 0 })}`;
	return { text, warnings };
}
