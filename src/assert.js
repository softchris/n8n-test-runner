// Turns an n8n execution into a node trace, and checks the `expect:` block against it.

export const ANY = '<any>';

/** Returns a list of mismatch messages. An empty list means that `actual` matches `expected`. */
export function deepMatch(expected, actual, path = '$') {
	if (expected === ANY) return actual === undefined ? [`${path}: expected a value, got nothing`] : [];
	if (Array.isArray(expected)) {
		if (!Array.isArray(actual)) return [`${path}: expected an array, got ${describe(actual)}`];
		if (expected.length !== actual.length) {
			return [`${path}: expected ${expected.length} element(s), got ${actual.length}`];
		}
		return expected.flatMap((e, i) => deepMatch(e, actual[i], `${path}[${i}]`));
	}
	if (expected && typeof expected === 'object') {
		if (!actual || typeof actual !== 'object' || Array.isArray(actual)) {
			return [`${path}: expected an object, got ${describe(actual)}`];
		}
		return Object.entries(expected).flatMap(([k, v]) => deepMatch(v, actual[k], `${path}.${k}`));
	}
	return Object.is(expected, actual) ? [] : [`${path}: expected ${describe(expected)}, got ${describe(actual)}`];
}

function describe(v) {
	if (v === undefined) return 'undefined';
	const s = JSON.stringify(v);
	return s.length > 80 ? `${s.slice(0, 77)}...` : s;
}

/**
 * Builds a per-node trace from execution data.
 * Each entry: { node, runs, outputs: number[] (item count per output), items, error, startTime, executionTime }.
 */
export function buildTrace(execution) {
	const runData = execution?.data?.resultData?.runData ?? {};
	const trace = Object.entries(runData).map(([node, runs]) => {
		const outputs = [];
		let error = null;
		for (const run of runs) {
			(run.data?.main ?? []).forEach((items, i) => {
				outputs[i] = (outputs[i] ?? 0) + (items?.length ?? 0);
			});
			if (run.error) error = run.error.message ?? String(run.error);
		}
		for (let i = 0; i < outputs.length; i++) outputs[i] ??= 0;
		return {
			node,
			runs: runs.length,
			outputs,
			items: outputs.reduce((a, b) => a + b, 0),
			error,
			startTime: runs[0]?.startTime ?? 0,
			executionTime: runs.reduce((a, r) => a + (r.executionTime ?? 0), 0),
		};
	});
	return trace.sort((a, b) => a.startTime - b.startTime);
}

/** Returns the output items (json only) of a node: all runs, one list per output index. */
export function nodeOutputs(execution, nodeName) {
	const runs = execution?.data?.resultData?.runData?.[nodeName] ?? [];
	const outputs = [];
	for (const run of runs) {
		(run.data?.main ?? []).forEach((items, i) => {
			outputs[i] = [...(outputs[i] ?? []), ...(items ?? []).map((it) => it.json)];
		});
	}
	return outputs.map((o) => o ?? []);
}

/**
 * Returns the names of a node's main outputs, as the n8n editor shows them:
 * IF: true, false. Switch (rules mode): the renamed output keys (or the index), then the fallback.
 * Other nodes: an empty list.
 */
export function outputNames(node) {
	if (!node) return [];
	if (/\.if$/i.test(node.type)) return ['true', 'false'];
	if (/\.switch$/i.test(node.type) && node.parameters?.mode !== 'expression') {
		const rules = node.parameters?.rules?.values ?? [];
		const names = rules.map((r, i) => (r.renameOutput && r.outputKey ? String(r.outputKey) : String(i)));
		const options = node.parameters?.options ?? {};
		if (options.fallbackOutput === 'extra') names.push(String(options.renameFallbackOutput || 'Fallback'));
		return names;
	}
	return [];
}

/** Resolves a `branch:` value (true, false, an output index, or an output name) to an output index. */
export function branchIndex(value, names = []) {
	if (value === true) return 0;
	if (value === false) return 1;
	if (Number.isInteger(value) && value >= 0) return value;
	if (typeof value === 'string') {
		const idx = names.findIndex((n) => n.toLowerCase() === value.toLowerCase());
		if (idx >= 0) return idx;
		throw new Error(
			`"${value}" is not an output of this node.` + (names.length ? ` Outputs: ${names.join(', ')}.` : ''),
		);
	}
	throw new Error(`branch value must be true, false, an output index or an output name, got ${JSON.stringify(value)}`);
}

/**
 * Checks `expect` against the execution. Returns a list of { label, pass, message }.
 * `nodeNames` is the set of node names in the workflow, used to find typos.
 */
export function checkExpectations(expect = {}, execution, nodeNames, nodesByName = new Map()) {
	const results = [];
	const ranSet = new Set(Object.keys(execution?.data?.resultData?.runData ?? {}));
	const topError = execution?.data?.resultData?.error;
	const add = (label, pass, message = '') => results.push({ label, pass, message });

	const known = (name, label) => {
		if (nodeNames.has(name)) return true;
		add(label, false, `Node "${name}" does not exist in the workflow.`);
		return false;
	};

	if (expect.status !== undefined) {
		const status = execution?.status;
		add(`status is ${expect.status}`, status === expect.status, `Status was "${status}".`);
	}

	for (const name of expect.ran ?? []) {
		if (!known(name, `ran: ${name}`)) continue;
		add(`ran: ${name}`, ranSet.has(name), ranSet.has(name) ? '' : 'The node did not run.');
	}

	for (const name of expect.not_ran ?? []) {
		if (!known(name, `not ran: ${name}`)) continue;
		add(`not ran: ${name}`, !ranSet.has(name), ranSet.has(name) ? 'The node ran.' : '');
	}

	for (const [name, value] of Object.entries(expect.branch ?? {})) {
		const names = outputNames(nodesByName.get(name));
		const shown = value === true ? 'true' : value === false ? 'false' : typeof value === 'string' ? value : `output ${value}`;
		const label = `branch: ${name} → ${shown}`;
		if (!known(name, label)) continue;
		let idx;
		try {
			idx = branchIndex(value, names);
		} catch (err) {
			add(label, false, err.message);
			continue;
		}
		if (!ranSet.has(name)) {
			add(label, false, 'The node did not run.');
			continue;
		}
		const outputs = nodeOutputs(execution, name);
		const taken = outputs.map((o, i) => (o.length ? i : -1)).filter((i) => i >= 0);
		const describeOut = (i) => (names[i] && names[i] !== String(i) ? `${names[i]} (output ${i})` : `output ${i}`);
		const pass = (outputs[idx]?.length ?? 0) > 0;
		add(label, pass, pass ? '' : `Items went to ${taken.length ? taken.map(describeOut).join(', ') : 'no output'}.`);
	}

	for (const [name, count] of Object.entries(expect.items ?? {})) {
		const label = `items: ${name} = ${count}`;
		if (!known(name, label)) continue;
		const total = nodeOutputs(execution, name).reduce((a, o) => a + o.length, 0);
		add(label, total === count, `Got ${total} item(s).`);
	}

	for (const [name, expected] of Object.entries(expect.output ?? {})) {
		const label = `output: ${name}`;
		if (!known(name, label)) continue;
		if (!ranSet.has(name)) {
			add(label, false, 'The node did not run.');
			continue;
		}
		const outputs = nodeOutputs(execution, name);
		const items = outputs.find((o) => o.length) ?? [];
		const mismatches = Array.isArray(expected) ? deepMatch(expected, items) : deepMatch(expected, items[0]);
		add(label, mismatches.length === 0, mismatches.join('\n'));
	}

	if (Object.hasOwn(expect, 'error_at')) {
		const target = expect.error_at;
		const nodeErrors = Object.entries(execution?.data?.resultData?.runData ?? {})
			.filter(([, runs]) => runs.some((r) => r.error))
			.map(([n]) => n);
		if (target === null || target === false) {
			const pass = !topError;
			add('no unhandled error', pass, pass ? '' : `Unhandled error at "${topError?.node?.name ?? '?'}": ${topError?.message}`);
		} else if (known(target, `error at: ${target}`)) {
			const pass = topError?.node?.name === target || nodeErrors.includes(target);
			const where = topError ? `"${topError.node?.name ?? '?'}"` : nodeErrors.length ? nodeErrors.join(', ') : 'no node';
			add(`error at: ${target}`, pass, pass ? '' : `Error was at ${where}.`);
		}
	}

	return results;
}
