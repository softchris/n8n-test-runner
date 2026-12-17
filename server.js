#!/usr/bin/env node
// Web app: lists test suites, runs them, and streams results to the browser.

import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { getConfig, ROOT } from './src/config.js';
import { loadSuites, validateSuite } from './src/load.js';
import { N8nClient } from './src/n8n-client.js';
import { runSuites, workflowGraph } from './src/runner.js';
import { scaffoldSuite, slugify } from './src/scaffold.js';

const config = getConfig();
const PUBLIC = join(ROOT, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
let running = false;

/** Returns the absolute path of a suite file, or null when the ID is not a test file in the tests folder. */
function suitePath(id) {
	if (!id || !/\.test\.(ya?ml|json)$/i.test(id)) return null;
	const file = resolve(config.testsDir, id);
	return file.startsWith(config.testsDir + sep) ? file : null;
}

function sendJson(res, status, data) {
	res.writeHead(status, { 'content-type': 'application/json' });
	res.end(JSON.stringify(data));
}

async function readBody(req) {
	let body = '';
	for await (const chunk of req) body += chunk;
	return body ? JSON.parse(body) : {};
}

async function handleApi(req, res, url) {
	if (url.pathname === '/api/status') {
		const status = { n8nUrl: config.baseUrl, testsDir: config.testsDir, connected: false, error: null };
		try {
			await new N8nClient(config).ping();
			status.connected = true;
		} catch (err) {
			status.error = err.message;
		}
		return sendJson(res, 200, status);
	}

	if (url.pathname === '/api/suites') {
		try {
			const loaded = await loadSuites(config.testsDir);
			return sendJson(
				res,
				200,
				loaded.map((s) => ({
					id: s.id,
					workflow: s.suite?.workflow ?? null,
					description: s.suite?.description ?? null,
					problems: s.problems,
					tests: (s.suite?.tests ?? []).map((t) => ({
						name: t.name,
						input: t.input ?? null,
						mocks: t.mocks ?? {},
						expect: t.expect ?? {},
					})),
				})),
			);
		} catch (err) {
			return sendJson(res, 500, { message: err.message });
		}
	}

	if (url.pathname === '/api/workflows') {
		try {
			const workflows = await new N8nClient(config).listWorkflows();
			return sendJson(
				res,
				200,
				workflows.map((w) => ({ ...workflowGraph(w), active: !!(w.activeVersionId ?? w.active), updatedAt: w.updatedAt })),
			);
		} catch (err) {
			return sendJson(res, 502, { message: err.message });
		}
	}

	if (url.pathname === '/api/suites/new' && req.method === 'POST') {
		const { workflowId, fromExecution } = await readBody(req);
		try {
			const client = new N8nClient(config);
			const workflow = await client.findWorkflow(String(workflowId));
			const execution = fromExecution ? await client.latestExecution(workflow.id) : undefined;
			const { text, warnings } = scaffoldSuite(workflow, execution);
			await mkdir(config.testsDir, { recursive: true });
			const base = slugify(workflow.name);
			let id = `${base}.test.yaml`;
			for (let i = 2; existsSync(join(config.testsDir, id)); i++) id = `${base}-${i}.test.yaml`;
			await writeFile(join(config.testsDir, id), text, 'utf8');
			return sendJson(res, 200, { id, warnings });
		} catch (err) {
			return sendJson(res, 400, { message: err.message });
		}
	}

	if (url.pathname === '/api/suites/raw') {
		const id = req.method === 'GET' ? url.searchParams.get('id') : null;
		if (req.method === 'GET') {
			const file = suitePath(id);
			if (!file) return sendJson(res, 400, { message: 'Invalid suite ID.' });
			return sendJson(res, 200, { id, text: await readFile(file, 'utf8') });
		}
		if (req.method === 'PUT') {
			const body = await readBody(req);
			const file = suitePath(body.id);
			if (!file) return sendJson(res, 400, { message: 'Invalid suite ID.' });
			let parsed;
			try {
				parsed = parseYaml(body.text);
			} catch (err) {
				return sendJson(res, 400, { message: `YAML error: ${err.message}` });
			}
			const problems = validateSuite(parsed);
			await writeFile(file, body.text, 'utf8');
			return sendJson(res, 200, { id: body.id, problems });
		}
	}

	if (url.pathname === '/api/run' && req.method === 'POST') {
		if (running) return sendJson(res, 409, { message: 'A run is in progress.' });
		const { suite, suites, test } = await readBody(req);
		running = true;
		res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache' });
		const send = (event) => res.write(`${JSON.stringify(event)}\n`);
		try {
			const client = new N8nClient(config);
			const loaded = await loadSuites(config.testsDir);
			await runSuites(client, loaded, {
				onEvent: send,
				filter: { suite, suites, test },
				keepFailed: config.keepFailed,
				timeoutMs: config.timeoutMs,
			});
		} catch (err) {
			send({ type: 'fatal', message: err.message });
		} finally {
			running = false;
			res.end();
		}
		return;
	}

	sendJson(res, 404, { message: 'Not found' });
}

const server = createServer(async (req, res) => {
	const url = new URL(req.url, 'http://localhost');
	try {
		if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
		const path = normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^(\.\.[/\\])+/, '');
		const file = join(PUBLIC, path);
		if (!file.startsWith(PUBLIC)) return sendJson(res, 403, { message: 'Forbidden' });
		const data = await readFile(file);
		res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
		res.end(data);
	} catch (err) {
		if (err.code === 'ENOENT') return sendJson(res, 404, { message: 'Not found' });
		sendJson(res, 500, { message: err.message });
	}
});

server.listen(config.port, '127.0.0.1', () => {
	console.log(`n8n test runner: http://localhost:${config.port}`);
	console.log(`  n8n:   ${config.baseUrl}`);
	console.log(`  tests: ${config.testsDir}`);
});
