// Small client for the n8n public API (/api/v1) and for production webhooks.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class N8nClient {
	constructor({ baseUrl, apiKey, webhookBaseUrl }) {
		if (!apiKey) throw new Error('N8N_API_KEY is not set. Create a key in n8n: Settings > n8n API.');
		this.baseUrl = baseUrl.replace(/\/+$/, '');
		this.webhookBaseUrl = (webhookBaseUrl || baseUrl).replace(/\/+$/, '');
		this.apiKey = apiKey;
	}

	async api(method, path, body, { allow404 = false } = {}) {
		const res = await fetch(`${this.baseUrl}/api/v1${path}`, {
			method,
			headers: {
				'X-N8N-API-KEY': this.apiKey,
				accept: 'application/json',
				...(body ? { 'content-type': 'application/json' } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
		});
		if (allow404 && res.status === 404) return null;
		const text = await res.text();
		let data;
		try {
			data = text ? JSON.parse(text) : null;
		} catch {
			data = text;
		}
		if (!res.ok) {
			const message = data?.message ?? text ?? res.statusText;
			const err = new Error(`n8n API ${method} ${path} failed (${res.status}): ${message}`);
			err.status = res.status;
			throw err;
		}
		return data;
	}

	async ping() {
		await this.api('GET', '/workflows?limit=1');
		return true;
	}

	/** Finds a workflow by ID or by exact name. */
	async findWorkflow(ref) {
		const byId = await this.api('GET', `/workflows/${encodeURIComponent(ref)}`, undefined, { allow404: true }).catch(
			(err) => (err.status === 400 ? null : Promise.reject(err)),
		);
		if (byId) return byId;
		let cursor;
		do {
			const qs = new URLSearchParams({ limit: '250', name: ref });
			if (cursor) qs.set('cursor', cursor);
			const page = await this.api('GET', `/workflows?${qs}`);
			const match = (page.data ?? []).find((w) => w.name === ref && !w.isArchived);
			if (match) return this.api('GET', `/workflows/${match.id}`);
			cursor = page.nextCursor;
		} while (cursor);
		throw new Error(`Workflow "${ref}" does not exist (searched by ID and by name).`);
	}

	/** Lists all workflows (not archived, not test copies), with nodes and connections. */
	async listWorkflows(prefix = '[n8n-test]') {
		const out = [];
		let cursor;
		do {
			const qs = new URLSearchParams({ limit: '100', excludePinnedData: 'true' });
			if (cursor) qs.set('cursor', cursor);
			const page = await this.api('GET', `/workflows?${qs}`);
			out.push(...(page.data ?? []).filter((w) => !w.isArchived && !w.name?.startsWith(prefix)));
			cursor = page.nextCursor;
		} while (cursor);
		return out;
	}

	/** Returns the newest finished execution of a workflow, with data, or null. */
	async latestExecution(workflowId) {
		const qs = new URLSearchParams({ workflowId, includeData: 'true', limit: '10' });
		const page = await this.api('GET', `/executions?${qs}`);
		return (
			(page.data ?? []).find((e) => ['success', 'error'].includes(e.status) && e.data?.resultData?.runData) ?? null
		);
	}

	/** Deletes workflows left behind by earlier runs (names that start with the prefix). */
	async cleanup(prefix = '[n8n-test]') {
		const ids = [];
		let cursor;
		do {
			const qs = new URLSearchParams({ limit: '250' });
			if (cursor) qs.set('cursor', cursor);
			const page = await this.api('GET', `/workflows?${qs}`);
			ids.push(...(page.data ?? []).filter((w) => w.name?.startsWith(prefix)).map((w) => w.id));
			cursor = page.nextCursor;
		} while (cursor);
		for (const id of ids) await this.deleteWorkflow(id);
		return ids.length;
	}

	createWorkflow(body) {
		return this.api('POST', '/workflows', body);
	}

	async publishWorkflow(id) {
		try {
			return await this.api('POST', `/workflows/${id}/publish`, {});
		} catch (err) {
			if (err.status === 404 || err.status === 405) return this.api('POST', `/workflows/${id}/activate`, {});
			throw err;
		}
	}

	async deleteWorkflow(id) {
		for (const path of [`/workflows/${id}/unpublish`, `/workflows/${id}/deactivate`]) {
			try {
				await this.api('POST', path, {});
				break;
			} catch {
				// The endpoint does not exist on this version, or the workflow is not published.
			}
		}
		// n8n unpublishes in the background and refuses the delete (409) until it is done.
		for (let attempt = 0; ; attempt++) {
			try {
				await this.api('DELETE', `/workflows/${id}`, undefined, { allow404: true });
				return;
			} catch (err) {
				if (err.status !== 409 || attempt >= 40) throw err;
				await sleep(250);
			}
		}
	}

	deleteExecution(id) {
		return this.api('DELETE', `/executions/${id}`, undefined, { allow404: true });
	}

	/** Calls the production webhook. Retries while n8n registers the webhook. */
	async callWebhook(path, payload, { timeoutMs = 10000 } = {}) {
		const deadline = Date.now() + timeoutMs;
		let last;
		while (Date.now() < deadline) {
			const res = await fetch(`${this.webhookBaseUrl}/webhook/${path}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload ?? {}),
			});
			if (res.ok) return;
			last = `${res.status} ${await res.text()}`;
			if (res.status !== 404) break;
			await sleep(250);
		}
		throw new Error(`The test webhook did not start the workflow: ${last}`);
	}

	/** Waits for the first finished execution of a workflow and returns it with its data. */
	async waitForExecution(workflowId, { timeoutMs = 30000 } = {}) {
		const deadline = Date.now() + timeoutMs;
		const running = new Set(['new', 'running', 'waiting']);
		while (Date.now() < deadline) {
			const page = await this.api('GET', `/executions?workflowId=${workflowId}&includeData=true&limit=5`);
			const done = (page.data ?? []).find((e) => e.status && !running.has(e.status));
			if (done) return done.data ? done : this.api('GET', `/executions/${done.id}?includeData=true`);
			await sleep(300);
		}
		throw new Error(`The execution did not finish in ${Math.round(timeoutMs / 1000)}s.`);
	}
}
