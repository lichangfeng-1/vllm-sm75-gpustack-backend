/**
 * SearXNG search provider for the Harness web seam (`ctx.web`).
 *
 * Registers one `WebSearchProvider` so the model-facing `web_search` tool runs
 * against a self-hosted SearXNG instance (`GET {baseUrl}/search?format=json`)
 * instead of the shipped DeepSeek auxiliary-search route. The profile pins it
 * with the `web` row's `searchProvider: searxng`.
 *
 * The row `config` is consumed as a plain object — this plugin ships no schema
 * — so no package is imported at load time and the bundle installs with zero
 * dependencies. Nothing validates the config, hence every field is type-checked
 * here and falls back to a default when absent or malformed.
 *
 * Config fields (all optional except `baseUrl` for the provider to be usable):
 * - `baseUrl`         instance origin, scheme optional, e.g. `http://example.test:8888`;
 *                     falls back to `$SEARXNG_URL`
 * - `categories`      SearXNG categories, default `general`
 * - `language`        SearXNG language, default `auto`
 * - `safesearch`      0 | 1 | 2, default 1 (moderate)
 * - `timeRange`       `day` | `week` | `month` | `year`, default unset
 * - `engines`         comma-separated engine allow-list, default the instance config
 * - `timeoutMs`       per-request budget, default 15000
 * - `maxSnippetChars` per-source snippet cap, default 600
 * - `includeAnswers`  pass SearXNG `answers[]` through as result text, default true
 * - `providerId`      registry key, default `searxng`
 *
 * @module dsh-web-search-searxng
 */

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-searxng';

/** The web seam this provider registers into. */
export const inject = ['web'];

const USER_AGENT = 'dsh-web-search-searxng/1.0.0';

const DEFAULTS = {
	providerId: 'searxng',
	categories: 'general',
	language: 'auto',
	safesearch: 1,
	timeRange: '',
	engines: '',
	timeoutMs: 15000,
	maxSnippetChars: 600,
	includeAnswers: true,
};

const TIME_RANGES = new Set(['day', 'week', 'month', 'year']);
const SAFESEARCH_VALUES = new Set([0, 1, 2]);

/** Trim to a non-empty string, or `undefined` for anything else. */
function text(value) {
	if (typeof value !== 'string') return void 0;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : void 0;
}

/** Clip displayed text to `limit` characters with an explicit ellipsis. */
function clamp(value, limit) {
	if (value === void 0) return void 0;
	return value.length <= limit ? value : `${value.slice(0, Math.max(0, limit - 1))}\u2026`;
}

/**
 * Accept only an absolute http(s) source URL. A malformed or scheme-switching
 * item drops the source instead of handing the model a `javascript:` citation;
 * the parsed form normalizes escapes so the citation stays clickable.
 */
function httpSource(value) {
	if (value === void 0) return void 0;
	let url;
	try {
		url = new URL(value);
	} catch {
		return void 0;
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return void 0;
	return url.href;
}

/**
 * Resolve the instance endpoint. A missing or unparseable `baseUrl` yields `''`,
 * which makes the provider report itself unavailable rather than guess a target.
 * A bare `host:port` is treated as plain HTTP, and a path prefix is preserved for
 * instances mounted behind a reverse proxy.
 */
function normalizeBaseUrl(value) {
	const raw = text(value);
	if (raw === void 0) return '';
	const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
	let url;
	try {
		url = new URL(withScheme);
	} catch {
		return '';
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
	if (url.hostname.length === 0) return '';
	url.search = '';
	url.hash = '';
	return url.href.replace(/\/+$/, '');
}

/** Env lookup that tolerates a stripped environment. */
function env(name) {
	try {
		return text(process.env[name]);
	} catch {
		return void 0;
	}
}

/** Collapse the raw row config into fully defaulted settings. */
function resolveSettings(config) {
	const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
	const safesearch = typeof source.safesearch === 'number' && SAFESEARCH_VALUES.has(source.safesearch)
		? source.safesearch
		: DEFAULTS.safesearch;
	const timeoutMs = Number.isFinite(source.timeoutMs) && source.timeoutMs > 0 ? Math.round(source.timeoutMs) : DEFAULTS.timeoutMs;
	const maxSnippetChars = Number.isFinite(source.maxSnippetChars) && source.maxSnippetChars >= 80
		? Math.round(source.maxSnippetChars)
		: DEFAULTS.maxSnippetChars;
	const timeRange = text(source.timeRange)?.toLowerCase();
	return {
		providerId: text(source.providerId) ?? DEFAULTS.providerId,
		baseUrl: normalizeBaseUrl(source.baseUrl) || normalizeBaseUrl(env('SEARXNG_URL') ?? env('SEARXNG_BASE_URL')) || '',
		categories: text(source.categories) ?? DEFAULTS.categories,
		language: text(source.language) ?? DEFAULTS.language,
		safesearch,
		timeRange: timeRange !== void 0 && TIME_RANGES.has(timeRange) ? timeRange : DEFAULTS.timeRange,
		engines: text(source.engines) ?? DEFAULTS.engines,
		timeoutMs,
		maxSnippetChars,
		includeAnswers: source.includeAnswers !== false,
	};
}

/**
 * Build one JSON search URL. `format=json` has to be enabled on the instance
 * (`search.formats` in SearXNG's `settings.yml`); a missing entry answers 403,
 * which {@link statusHint} explains.
 */
function buildSearchUrl(settings, query) {
	const url = new URL(`${settings.baseUrl}/search`);
	url.searchParams.set('q', query);
	url.searchParams.set('format', 'json');
	if (settings.categories.length > 0) url.searchParams.set('categories', settings.categories);
	if (settings.language.length > 0) url.searchParams.set('language', settings.language);
	url.searchParams.set('safesearch', String(settings.safesearch));
	if (settings.timeRange.length > 0) url.searchParams.set('time_range', settings.timeRange);
	if (settings.engines.length > 0) url.searchParams.set('engines', settings.engines);
	url.searchParams.set('pageno', '1');
	return url;
}

/**
 * Caller cancellation plus a local deadline on one abort signal, so a wedged
 * instance cannot hold the tool call open until the Harness tool budget.
 * @returns the signal to fetch with, a timeout probe, and a teardown.
 */
function startDeadline(signal, timeoutMs) {
	const controller = new AbortController();
	let timedOut = false;
	const relay = () => controller.abort(signal?.reason ?? new Error('aborted'));
	if (signal !== void 0) signal.addEventListener('abort', relay, { once: true });
	const timer = timeoutMs > 0
		? setTimeout(() => {
				timedOut = true;
				controller.abort(new Error(`timed out after ${timeoutMs}ms`));
			}, timeoutMs)
		: void 0;
	if (signal?.aborted === true) relay();
	return {
		signal: controller.signal,
		timedOut: () => timedOut,
		dispose() {
			if (timer !== void 0) clearTimeout(timer);
			if (signal !== void 0) signal.removeEventListener('abort', relay);
		},
	};
}

/** Actionable guidance for the failures a SearXNG deployment actually hits. */
function statusHint(status) {
	if (status === 403) return ' SearXNG rejects the JSON format unless it is enabled: add "json" to search.formats in its settings.yml and reload the instance.';
	if (status === 429) return ' The instance rate-limited this request (its limiter may cap /search). Retry shortly or raise the limit.';
	if (status === 401 || status === 407) return ' The instance requires authentication, which this provider does not supply.';
	if (status === 404) return ' Check that "baseUrl" points at the instance root rather than at a deeper path.';
	return '';
}

/**
 * Attach the seam's machine-readable code when the web package resolves, so the
 * tool reports the same error taxonomy as other providers; a bundle installed
 * without its peers degrades to a plain Error instead of failing to load.
 * @param message - model-facing explanation.
 * @param code - the seam error code.
 * @param cause - the underlying failure.
 */
async function seamError(message, code, cause) {
	try {
		const mod = await import('@deepseek-ai/dsh-web');
		if (typeof mod.WebError === 'function') return new mod.WebError(message, code, cause === void 0 ? void 0 : { cause });
	} catch {
		// No peer resolution: fall through to a plain error.
	}
	return new Error(message, cause === void 0 ? void 0 : { cause });
}

/** Map one SearXNG result item onto the seam's portable citation shape. */
function toSource(item, snippetCap) {
	const url = httpSource(text(item?.url));
	if (url === void 0) return void 0;
	const title = clamp(text(item?.title), 200);
	const snippet = clamp(text(item?.content ?? item?.content_snippet), snippetCap);
	const publishedAt = text(item?.publishedDate) ?? text(item?.pubdate);
	return {
		url,
		...title === void 0 ? {} : { title },
		...snippet === void 0 ? {} : { snippet },
		...publishedAt === void 0 ? {} : { publishedAt },
	};
}

/** The SearXNG-backed search provider. */
export class SearXNGSearchProvider {
	settings;

	logger;

	/** Registry key; the seam selects this provider for `searchProvider`. */
	get id() {
		return this.settings.providerId;
	}

	/**
	 * @param settings - fully resolved row settings, snapshotted at activation.
	 * @param logger - scoped plugin logger.
	 */
	constructor(settings, logger) {
		this.settings = settings;
		this.logger = logger;
	}

	/** Cheap local usability check: a parseable endpoint and nothing else. */
	available() {
		return this.settings.baseUrl.length > 0;
	}

	async search(request, signal) {
		const settings = this.settings;
		const query = text(request?.query);
		if (query === void 0) {
			throw await seamError('SearXNG search received an empty query.', 'WEB_PROVIDER_ERROR');
		}
		if (settings.baseUrl.length === 0) {
			throw await seamError(
				'SearXNG search has no usable baseUrl. Set "baseUrl" on the web-search-searxng row config (for example http://127.0.0.1:8888) or export SEARXNG_URL in the launching environment.',
				'WEB_PROVIDER_UNAVAILABLE',
			);
		}
		const maxResults = Number.isFinite(request?.maxResults) && request.maxResults > 0 ? Math.floor(request.maxResults) : void 0;
		const url = buildSearchUrl(settings, query);
		const deadline = startDeadline(signal, settings.timeoutMs);
		try {
			let response;
			try {
				response = await fetch(url, {
					method: 'GET',
					redirect: 'error',
					cache: 'no-store',
					headers: { accept: 'application/json', 'user-agent': USER_AGENT },
					signal: deadline.signal,
				});
			} catch (error) {
				if (signal?.aborted === true) throw await seamError(`SearXNG search aborted: ${query}`, 'WEB_ABORTED', error);
				if (deadline.timedOut()) {
					throw await seamError(
						`SearXNG search at ${settings.baseUrl} timed out after ${settings.timeoutMs}ms. Raise "timeoutMs" on the web-search-searxng row config if the instance is slow.`,
						'WEB_PROVIDER_ERROR',
						error,
					);
				}
				throw await seamError(
					`SearXNG search request to ${url.origin}${url.pathname} failed: ${String(error)}. Check that the instance is reachable from the Harness host and that "baseUrl" is correct (current value: ${settings.baseUrl}).`,
					'WEB_PROVIDER_ERROR',
					error,
				);
			}
			if (response.ok !== true) {
				throw await seamError(
					`SearXNG returned HTTP ${response.status} from ${url.origin}${url.pathname} for query ${JSON.stringify(query)}.${statusHint(response.status)}`,
					'WEB_PROVIDER_ERROR',
				);
			}
			let payload;
			try {
				payload = await response.json();
			} catch (error) {
				if (signal?.aborted === true) throw await seamError(`SearXNG search aborted: ${query}`, 'WEB_ABORTED', error);
				if (deadline.timedOut()) throw await seamError(`SearXNG response body from ${settings.baseUrl} timed out after ${settings.timeoutMs}ms.`, 'WEB_PROVIDER_ERROR', error);
				throw await seamError(
					`SearXNG returned a body that is not JSON for query ${JSON.stringify(query)}. Confirm the endpoint serves the JSON API and that "baseUrl" points at the instance root, not at /search.`,
					'WEB_PROVIDER_ERROR',
					error,
				);
			}

			const seen = new Set();
			const sources = [];
			let overflow = false;
			for (const item of Array.isArray(payload?.results) ? payload.results : []) {
				const source = toSource(item, settings.maxSnippetChars);
				if (source === void 0 || seen.has(source.url)) continue;
				seen.add(source.url);
				if (maxResults !== void 0 && sources.length >= maxResults) {
					overflow = true;
					break;
				}
				sources.push(source);
			}

			const answers = settings.includeAnswers && Array.isArray(payload?.answers)
				? payload.answers.map((answer) => text(typeof answer === 'string' ? answer : answer?.content)).filter((answer) => answer !== void 0)
				: [];
			let content = answers.length > 0 ? clamp(answers.join('\n\n'), 2000) : void 0;
			if (sources.length === 0 && content === void 0) {
				const unresponsive = (Array.isArray(payload?.unresponsive_engines) ? payload.unresponsive_engines : [])
					.map((entry) => text(Array.isArray(entry) ? entry[0] : entry))
					.filter((entry) => entry !== void 0);
				if (unresponsive.length > 0) {
					content = `SearXNG engines did not answer: ${unresponsive.join(', ')}. The empty result set may be partial rather than a real miss.`;
				}
			}

			this.logger?.debug?.('searxng search completed', { query, count: sources.length, overflow });
			return {
				...content === void 0 ? {} : { content },
				sources,
				truncated: overflow,
			};
		} finally {
			deadline.dispose();
		}
	}
}

/**
 * Register the SearXNG provider with `ctx.web`. Selection stays with the seam:
 * the profile's `web` row pins `searchProvider`, so this plugin never displaces
 * another provider by registration order.
 */
export function apply(ctx, config) {
	const settings = resolveSettings(config);
	const logger = typeof ctx.logger === 'function' ? ctx.logger('web-search-searxng') : void 0;
	if (settings.baseUrl.length === 0) {
		logger?.warn?.('web_search will not use SearXNG: no usable baseUrl. Set "baseUrl" on the web-search-searxng row config or export SEARXNG_URL.');
	} else {
		logger?.info?.(`search provider registered for ${settings.baseUrl} (categories=${settings.categories}, language=${settings.language}, safesearch=${settings.safesearch}, timeout=${settings.timeoutMs}ms)`);
	}
	ctx.web.registerSearchProvider(new SearXNGSearchProvider(settings, logger));
}
