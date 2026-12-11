/**
 * Standalone checks for the SearXNG provider. Run with `node --test test/`.
 *
 * The provider is exercised through a duck-typed `ctx.web`, and the network is
 * replaced per case, so no instance has to be reachable.
 */
import assert, { deepStrictEqual } from 'node:assert/strict';
import { test } from 'node:test';

import { apply, SearXNGSearchProvider } from '../index.js';

function silentLogger() {
	return { info() {}, warn() {}, debug() {} };
}

/** Mount one provider through a fake web seam and hand back the search call. */
function mount(config) {
	let provider;
	apply({ web: { registerSearchProvider(next) { provider = next; } }, logger: () => silentLogger() }, config);
	return provider;
}

/** Replace global `fetch` for one case and record what it received. */
function mockFetch(handler) {
	const calls = [];
	const original = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		calls.push({ url: String(url), init });
		return handler(url, init);
	};
	return {
		calls,
		restore() {
			globalThis.fetch = original;
		},
	};
}

/** One JSON Response standing in for a SearXNG reply. */
function jsonResponse(body, status = 200) {
	return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

const PROVIDER_ID = 'searxng';

test('registers a usable provider under the pinned id', () => {
	const provider = mount({ baseUrl: 'example.test:8888' });
	assert.ok(provider instanceof SearXNGSearchProvider);
	assert.equal(provider.id, PROVIDER_ID);
	assert.equal(provider.available(), true);
	// The seam calls available() before every search; it must stay off the network.
	assert.equal(provider.available(), true);
});

test('a missing or malformed baseUrl makes the provider unavailable, not guessing', () => {
	assert.equal(mount({ baseUrl: 'http://example.test:8888)'}).available(), false);
	assert.equal(mount({}).available(), false);
	assert.equal(mount(undefined).available(), false);
	assert.equal(mount({ baseUrl: 'ftp://host/' }).available(), false);
});

test('search sends one JSON-format request with the configured parameters', async () => {
	const provider = mount({ baseUrl: 'http://example.test:8888/', categories: 'general,it', language: 'zh-CN', safesearch: 2, timeRange: 'week', engines: 'google,duckduckgo' });
	const fetchMock = mockFetch(() => jsonResponse({ results: [] }));
	try {
		await provider.search({ query: 'DeepSeek 幻觉 研究', maxResults: 8 });
	} finally {
		fetchMock.restore();
	}
	assert.equal(fetchMock.calls.length, 1);
	const url = new URL(fetchMock.calls[0].url);
	assert.equal(url.origin, 'http://example.test:8888');
	assert.equal(url.pathname, '/search');
	assert.equal(url.searchParams.get('q'), 'DeepSeek 幻觉 研究');
	assert.equal(url.searchParams.get('format'), 'json');
	assert.equal(url.searchParams.get('categories'), 'general,it');
	assert.equal(url.searchParams.get('language'), 'zh-CN');
	assert.equal(url.searchParams.get('safesearch'), '2');
	assert.equal(url.searchParams.get('time_range'), 'week');
	assert.equal(url.searchParams.get('engines'), 'google,duckduckgo');
	assert.equal(url.searchParams.get('pageno'), '1');
	assert.equal(fetchMock.calls[0].init.method, 'GET');
	assert.equal(fetchMock.calls[0].init.headers.accept, 'application/json');
});

test('proxied instances keep their path prefix', async () => {
	const provider = mount({ baseUrl: 'https://example.org/searxng' });
	const fetchMock = mockFetch(() => jsonResponse({ results: [] }));
	try {
		await provider.search({ query: 'x' });
	} finally {
		fetchMock.restore();
	}
	assert.equal(new URL(fetchMock.calls[0].url).pathname, '/searxng/search');
});

test('an invalid time range and non-string knobs fall back to defaults', async () => {
	const provider = mount({ baseUrl: 'http://h:1', timeRange: 'fortnight', safesearch: 'moderate', timeoutMs: -5, engines: 42 });
	const fetchMock = mockFetch(() => jsonResponse({ results: [] }));
	try {
		await provider.search({ query: 'x' });
	} finally {
		fetchMock.restore();
	}
	const params = new URL(fetchMock.calls[0].url).searchParams;
	assert.equal(params.get('time_range'), null);
	assert.equal(params.get('safesearch'), '1');
	assert.equal(params.get('engines'), null);
	assert.equal(params.get('language'), 'auto');
});

test('results map to citeable sources and honor the seam cap', async () => {
	const provider = mount({ baseUrl: 'http://h:1' });
	const results = Array.from({ length: 12 }, (_, index) => ({
		title: `Result ${index}`,
		url: `https://example.test/${index}`,
		content: `snippet ${index}`,
		publishedDate: '2026-01-02T03:04:05',
	}));
	const fetchMock = mockFetch(() => jsonResponse({ query: 'x', results }));
	let outcome;
	try {
		outcome = await provider.search({ query: 'x', maxResults: 8 });
	} finally {
		fetchMock.restore();
	}
	deepStrictEqual(outcome.sources.slice(0, 2), [
		{ url: 'https://example.test/0', title: 'Result 0', snippet: 'snippet 0', publishedAt: '2026-01-02T03:04:05' },
		{ url: 'https://example.test/1', title: 'Result 1', snippet: 'snippet 1', publishedAt: '2026-01-02T03:04:05' },
	]);
	assert.equal(outcome.sources.length, 8);
	assert.equal(outcome.truncated, true);
});

test('duplicate and non-http items are dropped', async () => {
	const provider = mount({ baseUrl: 'http://h:1' });
	const fetchMock = mockFetch(() => jsonResponse({
		results: [
			{ title: 'ok', url: 'https://a.test/', content: 'a' },
			{ title: 'dup', url: 'https://a.test/', content: 'again' },
			{ title: 'script', url: 'javascript:alert(1)' },
			{ title: 'no url' },
			{ title: 'relative', url: '/docs' },
			'not an object',
			null,
		],
	}));
	let outcome;
	try {
		outcome = await provider.search({ query: 'x' });
	} finally {
		fetchMock.restore();
	}
	assert.deepEqual(outcome.sources, [{ url: 'https://a.test/', title: 'ok', snippet: 'a' }]);
	assert.equal(outcome.truncated, false);
});

test('optional fields stay absent instead of being invented', async () => {
	const provider = mount({ baseUrl: 'http://h:1' });
	const fetchMock = mockFetch(() => jsonResponse({ results: [{ url: 'https://a.test/x' }] }));
	let outcome;
	try {
		outcome = await provider.search({ query: 'x' });
	} finally {
		fetchMock.restore();
	}
	assert.deepEqual(outcome.sources, [{ url: 'https://a.test/x' }]);
	assert.equal('content' in outcome, false);
});

test('SearXNG answers become provider text unless disabled', async () => {
	const withAnswers = mount({ baseUrl: 'http://h:1' });
	const withoutAnswers = mount({ baseUrl: 'http://h:1', includeAnswers: false });
	const body = { answers: ['first answer', 'second answer'], results: [{ url: 'https://a.test/', content: 's' }] };
	const fetchMock = mockFetch(() => jsonResponse(body));
	try {
		assert.equal((await withAnswers.search({ query: 'x' })).content, 'first answer\n\nsecond answer');
		assert.equal('content' in await withoutAnswers.search({ query: 'x' }), false);
	} finally {
		fetchMock.restore();
	}
});

test('an empty result set names unresponsive engines', async () => {
	const provider = mount({ baseUrl: 'http://h:1' });
	const fetchMock = mockFetch(() => jsonResponse({ results: [], unresponsive_engines: [['google', 'timeout'], 'duckduckgo'] }));
	try {
		const outcome = await provider.search({ query: 'x' });
		assert.deepEqual(outcome.sources, []);
		assert.match(outcome.content ?? '', /google, duckduckgo/);
	} finally {
		fetchMock.restore();
	}
});

test('HTTP failures explain the SearXNG-side fix', async () => {
	const provider = mount({ baseUrl: 'http://h:1' });
	for (const [status, needle] of [[403, 'settings.yml'], [429, 'rate-limited'], [404, 'instance root'], [500, 'HTTP 500']]) {
		const fetchMock = mockFetch(() => ({ ok: false, status, async json() { throw new Error('no body'); } }));
		try {
			await assert.rejects(() => provider.search({ query: 'q' }), (error) => {
				assert.match(error.message, new RegExp(needle));
				assert.match(error.message, /HTTP (\d+)/);
				return true;
			});
		} finally {
			fetchMock.restore();
		}
	}
});

test('a non-JSON body is reported as an endpoint problem', async () => {
	const provider = mount({ baseUrl: 'http://h:1' });
	const fetchMock = mockFetch(() => ({ ok: true, status: 200, async json() { throw new SyntaxError('Unexpected token <'); } }));
	try {
		await assert.rejects(() => provider.search({ query: 'q' }), /not JSON/);
	} finally {
		fetchMock.restore();
	}
});

test('the local deadline bounds a wedged instance', async () => {
	const provider = mount({ baseUrl: 'http://h:1', timeoutMs: 40 });
	const fetchMock = mockFetch((_url, init) => new Promise((_resolve, reject) => {
		init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
	}));
	try {
		await assert.rejects(() => provider.search({ query: 'q' }), /timed out after 40ms/);
	} finally {
		fetchMock.restore();
	}
});

test('caller cancellation is reported as an abort, not a provider failure', async () => {
	const provider = mount({ baseUrl: 'http://h:1', timeoutMs: 60000 });
	const controller = new AbortController();
	const fetchMock = mockFetch((_url, init) => new Promise((_resolve, reject) => {
		init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
	}));
	try {
		const pending = provider.search({ query: 'q' }, controller.signal);
		controller.abort();
		await assert.rejects(() => pending, /aborted/i);
	} finally {
		fetchMock.restore();
	}
});

test('an empty query is rejected before any request', async () => {
	const provider = mount({ baseUrl: 'http://h:1' });
	const fetchMock = mockFetch(() => jsonResponse({ results: [] }));
	try {
		for (const query of ['', '   ', undefined, 42]) {
			await assert.rejects(() => provider.search({ query }));
		}
		assert.equal(fetchMock.calls.length, 0);
	} finally {
		fetchMock.restore();
	}
});

test('a configured-less provider fails with configuration guidance', async () => {
	const provider = mount({});
	await assert.rejects(() => provider.search({ query: 'q' }), /no usable baseUrl/i);
});

test('a malformed payload shape yields no sources instead of throwing', async () => {
	const provider = mount({ baseUrl: 'http://h:1' });
	for (const body of [null, undefined, {}, { results: null }, { results: 'nope' }, { results: {} }, [] ]) {
		const fetchMock = mockFetch(() => jsonResponse(body));
		try {
			const outcome = await provider.search({ query: 'q' });
			assert.deepEqual(outcome.sources, []);
			assert.equal(outcome.truncated, false);
		} finally {
			fetchMock.restore();
		}
	}
});

test('long snippets are clipped to the configured cap', async () => {
	const provider = mount({ baseUrl: 'http://h:1', maxSnippetChars: 90 });
	const fetchMock = mockFetch(() => jsonResponse({ results: [{ url: 'https://a.test/', content: 'x'.repeat(500), title: 't'.repeat(400) }] }));
	try {
		const [source] = (await provider.search({ query: 'q' })).sources;
		assert.equal(source.snippet.length, 90);
		assert.equal(source.title.length, 200);
	} finally {
		fetchMock.restore();
	}
});
