#!/usr/bin/env node
// CLI: runs test files and exits with code 1 when a test fails. Use it in CI.
//
//   node cli.js [file-or-dir] [--test "name"] [--keep-failed] [--json]
//   node cli.js --cleanup     (deletes "[n8n-test] ..." workflows left behind)

import { parseArgs } from 'node:util';
import { getConfig } from './src/config.js';
import { loadSuites } from './src/load.js';
import { N8nClient } from './src/n8n-client.js';
import { runSuites } from './src/runner.js';

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		test: { type: 'string' },
		'keep-failed': { type: 'boolean', default: false },
		json: { type: 'boolean', default: false },
		cleanup: { type: 'boolean', default: false },
		url: { type: 'string' },
	},
});

const config = getConfig({ baseUrl: values.url, keepFailed: values['keep-failed'] || undefined });
const target = positionals[0] ?? config.testsDir;

const color = process.stdout.isTTY && !values.json;
const c = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = (s) => c(32, s);
const red = (s) => c(31, s);
const yellow = (s) => c(33, s);
const dim = (s) => c(2, s);

const results = [];

function onEvent(e) {
	if (values.json) {
		if (e.type === 'test-end') results.push({ suite: e.suite, ...e.result });
		return;
	}
	if (e.type === 'suite-start') {
		const saved = e.workflow?.updatedAt ? ` (saved ${new Date(e.workflow.updatedAt).toLocaleString()})` : '';
		console.log(`\n${e.suite}${e.workflow ? dim(`  →  ${e.workflow.name}${saved}`) : ''}`);
		if (e.error) console.log(red(`  ✖ ${e.error}`));
	}
	if (e.type === 'test-end') {
		const r = e.result;
		const mark = r.status === 'pass' ? green('✔') : r.status === 'fail' ? red('✖') : yellow('!');
		console.log(`  ${mark} ${r.name} ${dim(`(${r.durationMs} ms)`)}`);
		if (r.status !== 'pass') {
			if (r.errorMessage) console.log(yellow(`      ${r.errorMessage}`));
			for (const a of r.assertions.filter((x) => !x.pass)) {
				console.log(red(`      ✖ ${a.label}`));
				for (const line of a.message.split('\n')) console.log(dim(`        ${line}`));
			}
			const path = r.trace.map((t) => (t.error ? `${t.node}(!)` : t.node)).join(' → ');
			if (path) console.log(dim(`      path: ${path}`));
			if (r.executionUrl) console.log(dim(`      kept: ${r.executionUrl}`));
		}
		for (const w of r.warnings) console.log(yellow(`      ⚠ ${w}`));
	}
	if (e.type === 'run-end') {
		const s = e.summary;
		console.log(
			`\n${green(`${s.pass} passed`)}, ${s.fail ? red(`${s.fail} failed`) : '0 failed'}, ` +
				`${s.error ? yellow(`${s.error} errors`) : '0 errors'} ${dim(`(${(s.durationMs / 1000).toFixed(1)} s)`)}`,
		);
	}
}

try {
	const client = new N8nClient(config);
	if (values.cleanup) {
		const count = await client.cleanup();
		console.log(`Deleted ${count} test workflow(s).`);
		process.exit(0);
	}
	const loaded = await loadSuites(target);
	const summary = await runSuites(client, loaded, {
		onEvent,
		filter: { test: values.test },
		keepFailed: config.keepFailed,
		timeoutMs: config.timeoutMs,
	});
	if (values.json) console.log(JSON.stringify({ summary, results }, null, 2));
	process.exit(summary.fail + summary.error > 0 ? 1 : 0);
} catch (err) {
	console.error(red(err.message));
	process.exit(2);
}
