// Runs test suites against an n8n instance and reports events.

import { buildTrace, checkExpectations } from './assert.js';
import { buildTestWorkflow, listEdges, isStickyNote, isTriggerNode, TEST_WEBHOOK_NODE } from './transform.js';

/** Returns a small graph of the workflow for display. */
export function workflowGraph(workflow) {
	return {
		id: workflow.id,
		name: workflow.name,
		versionId: workflow.versionId ?? null,
		updatedAt: workflow.updatedAt ?? null,
		nodes: (workflow.nodes ?? []).filter((n) => !isStickyNote(n)).map((n) => ({
			name: n.name,
			type: n.type,
			position: n.position ?? [0, 0],
			disabled: !!n.disabled,
			trigger: isTriggerNode(n),
		})),
		edges: listEdges(workflow.connections),
	};
}

/**
 * Runs one test case. Never throws: setup problems become a result with status "error".
 */
export async function runTest(client, workflow, suite, test, options = {}) {
	const started = Date.now();
	const result = {
		name: test.name,
		status: 'error',
		durationMs: 0,
		assertions: [],
		trace: [],
		mocked: Object.keys(test.mocks ?? {}),
		warnings: [],
		executionId: null,
		executionStatus: null,
		copyWorkflowId: null,
		executionUrl: null,
		errorMessage: null,
		unhandledError: null,
	};

	let copy;
	try {
		const built = buildTestWorkflow(workflow, test, { suiteTrigger: suite.trigger });
		result.warnings = built.warnings;
		result.trigger = built.triggerName;
		// The version of the workflow that this test ran against (the last saved version in n8n).
		result.workflowVersion = { versionId: workflow.versionId ?? null, updatedAt: workflow.updatedAt ?? null };

		copy = await client.createWorkflow(built.body);
		result.copyWorkflowId = copy.id;
		await client.publishWorkflow(copy.id);
		await client.callWebhook(built.webhookPath, {});
		const execution = await client.waitForExecution(copy.id, { timeoutMs: options.timeoutMs });

		result.executionId = execution.id;
		result.executionStatus = execution.status;
		result.trace = buildTrace(execution).filter((t) => t.node !== TEST_WEBHOOK_NODE);
		const ranUnmocked = built.unmockedExternal.filter((name) => result.trace.some((t) => t.node === name));
		if (ranUnmocked.length) {
			result.warnings.push(`Not mocked, so these nodes made real calls: ${ranUnmocked.join(', ')}`);
		}
		const topError = execution.data?.resultData?.error;
		if (topError) result.unhandledError = { node: topError.node?.name ?? null, message: topError.message };

		const nodeNames = new Set((workflow.nodes ?? []).map((n) => n.name));
		const nodesByName = new Map((workflow.nodes ?? []).map((n) => [n.name, n]));
		result.assertions = checkExpectations(test.expect ?? {}, execution, nodeNames, nodesByName);
		if (result.assertions.length === 0) {
			result.assertions.push({
				label: 'execution succeeded (no `expect:` block)',
				pass: execution.status === 'success',
				message: execution.status === 'success' ? '' : `Status was "${execution.status}".`,
			});
		}
		result.status = result.assertions.every((a) => a.pass) ? 'pass' : 'fail';
	} catch (err) {
		result.status = 'error';
		result.errorMessage = err.message;
	} finally {
		result.durationMs = Date.now() - started;
		const keep = options.keepFailed && result.status !== 'pass';
		if (copy?.id && !keep) {
			try {
				if (result.executionId) await client.deleteExecution(result.executionId);
				await client.deleteWorkflow(copy.id);
			} catch (err) {
				result.warnings.push(`Clean-up failed for workflow ${copy.id}: ${err.message}`);
			}
		} else if (copy?.id && keep) {
			result.executionUrl = `${client.baseUrl}/workflow/${copy.id}/executions/${result.executionId ?? ''}`;
		}
	}
	return result;
}

/**
 * Runs a list of loaded suites. Calls `onEvent(event)` for progress:
 * suite-start, test-start, test-end, suite-end, run-end.
 */
export async function runSuites(client, loaded, { onEvent = () => {}, filter = {}, ...options } = {}) {
	const summary = { pass: 0, fail: 0, error: 0, durationMs: 0 };
	const started = Date.now();

	for (const entry of loaded) {
		if (filter.suite && filter.suite !== entry.id) continue;
		if (filter.suites && !filter.suites.includes(entry.id)) continue;
		if (entry.problems.length) {
			onEvent({ type: 'suite-start', suite: entry.id, error: entry.problems.join('\n') });
			summary.error += 1;
			onEvent({ type: 'suite-end', suite: entry.id });
			continue;
		}
		const { suite } = entry;
		let workflow;
		try {
			workflow = await client.findWorkflow(String(suite.workflow));
		} catch (err) {
			onEvent({ type: 'suite-start', suite: entry.id, error: err.message });
			summary.error += suite.tests.length;
			onEvent({ type: 'suite-end', suite: entry.id });
			continue;
		}
		onEvent({ type: 'suite-start', suite: entry.id, workflow: workflowGraph(workflow) });
		for (const test of suite.tests) {
			if (filter.test && filter.test !== test.name) continue;
			onEvent({ type: 'test-start', suite: entry.id, test: test.name });
			const result = await runTest(client, workflow, suite, test, options);
			summary[result.status] += 1;
			onEvent({ type: 'test-end', suite: entry.id, test: test.name, result });
		}
		onEvent({ type: 'suite-end', suite: entry.id });
	}

	summary.durationMs = Date.now() - started;
	onEvent({ type: 'run-end', summary });
	return summary;
}
