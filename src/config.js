// Reads configuration from the environment (and from .env in the repository root when it exists).

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

try {
	process.loadEnvFile(resolve(ROOT, '.env'));
} catch {
	// No .env file. Use the process environment only.
}

export function getConfig(overrides = {}) {
	return {
		baseUrl: overrides.baseUrl ?? process.env.N8N_URL ?? 'http://localhost:5678',
		webhookBaseUrl: overrides.webhookBaseUrl ?? process.env.N8N_WEBHOOK_URL ?? undefined,
		apiKey: overrides.apiKey ?? process.env.N8N_API_KEY ?? '',
		testsDir: resolve(overrides.testsDir ?? process.env.TESTS_DIR ?? resolve(ROOT, 'tests')),
		port: Number(overrides.port ?? process.env.PORT ?? 5680),
		timeoutMs: Number(overrides.timeoutMs ?? process.env.TEST_TIMEOUT_MS ?? 30000),
		keepFailed: overrides.keepFailed ?? process.env.KEEP_FAILED === 'true',
	};
}
