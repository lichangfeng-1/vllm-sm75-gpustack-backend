/**
 * End-to-end check against a live SearXNG instance.
 *
 * Usage: SEARXNG_URL=http://127.0.0.1:8888 node test/live.mjs
 * Exits non-zero when the instance is unreachable or answers nothing, so it also
 * works as a deployment smoke test.
 */
import { apply } from '../index.js';

const baseUrl = process.env.SEARXNG_URL;
if (!baseUrl) {
  console.error('SEARXNG_URL is required (e.g. http://127.0.0.1:8888)');
  process.exit(2);
}
let provider;
apply({ web: { registerSearchProvider(next) { provider = next; } }, logger: (ns) => ({ info: (m) => console.log(`[${ns}] ${m}`), warn: (m) => console.log(`[${ns}] ${m}`), debug: () => {} }) }, { baseUrl });

if (provider.available() !== true) {
	console.error(`unusable baseUrl: ${baseUrl}`);
	process.exit(1);
}

const queries = ['DeepSeek 模型 上下文 长度', 'CUDA 12.6 driver compatibility matrix', 'typescript 5.9 release notes'];
let failures = 0;
for (const query of queries) {
	const started = Date.now();
	try {
		const result = await provider.search({ query, maxResults: 8 });
		const elapsed = Date.now() - started;
		console.log(`\n=== ${query} — ${result.sources.length} sources, ${elapsed}ms, truncated=${result.truncated}`);
		if (result.content) console.log(`    answer: ${result.content.slice(0, 160)}`);
		for (const source of result.sources.slice(0, 4)) {
			console.log(`    - ${(source.title ?? '(untitled)').slice(0, 60)}`);
			console.log(`      ${source.url}`);
			if (source.snippet) console.log(`      ${(source.snippet ?? '').slice(0, 100)}`);
		}
		if (result.sources.length === 0) {
			failures += 1;
			console.log('    (no sources)');
		}
	} catch (error) {
		failures += 1;
		console.error(`\n=== ${query} — FAILED after ${Date.now() - started}ms: ${error.message}`);
	}
}
console.log(`\n${queries.length - failures}/${queries.length} queries returned sources`);
process.exit(failures === queries.length ? 1 : 0);
