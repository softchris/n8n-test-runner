// Finds and parses test files (*.test.yaml, *.test.yml, *.test.json).

import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { parse } from 'yaml';

const TEST_FILE = /\.test\.(ya?ml|json)$/i;

async function walk(dir) {
	const out = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...(await walk(full)));
		else if (TEST_FILE.test(entry.name)) out.push(full);
	}
	return out;
}

/** Validates a parsed suite. Returns a list of problems (empty when valid). */
export function validateSuite(suite) {
	const problems = [];
	if (!suite || typeof suite !== 'object') return ['The file must contain a YAML or JSON object.'];
	if (!suite.workflow) problems.push('`workflow:` is required (a workflow name or ID).');
	if (!Array.isArray(suite.tests) || suite.tests.length === 0) problems.push('`tests:` must be a non-empty list.');
	const names = new Set();
	(suite.tests ?? []).forEach((t, i) => {
		if (!t?.name) problems.push(`tests[${i}]: \`name:\` is required.`);
		else if (names.has(t.name)) problems.push(`tests[${i}]: the name "${t.name}" is used two times.`);
		else names.add(t.name);
		if (t?.mocks && (typeof t.mocks !== 'object' || Array.isArray(t.mocks))) {
			problems.push(`tests[${i}]: \`mocks:\` must be a map of node name to fixture.`);
		}
	});
	return problems;
}

export async function loadSuiteFile(file, rootDir = '.') {
	const text = await readFile(file, 'utf8');
	const id = relative(resolve(rootDir), resolve(file)) || file;
	try {
		const suite = file.endsWith('.json') ? JSON.parse(text) : parse(text);
		const problems = validateSuite(suite);
		return { id, file: resolve(file), suite, problems };
	} catch (err) {
		return { id, file: resolve(file), suite: null, problems: [`Parse error: ${err.message}`] };
	}
}

/** Loads one test file, or all test files in a directory. */
export async function loadSuites(target) {
	const info = await stat(target);
	if (info.isFile()) return [await loadSuiteFile(target, join(target, '..'))];
	const files = (await walk(target)).sort();
	return Promise.all(files.map((f) => loadSuiteFile(f, target)));
}
