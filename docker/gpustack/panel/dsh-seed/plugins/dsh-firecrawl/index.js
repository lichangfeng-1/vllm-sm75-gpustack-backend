/**
 * Firecrawl web search & scraping integration for DSH.
 *
 * Exposes four model-facing tools backed by a local or remote Firecrawl instance:
 * - `firecrawl_search`: keyword web search (Firecrawl `/v2/search`, `/v1/search` fallback)
 * - `firecrawl_scrape`: single-page extraction (Markdown/HTML/text)
 * - `firecrawl_crawl`:  whole-site crawl (async job with polling, `/v2/crawl`)
 * - `firecrawl_map`:    URL discovery without content extraction (`/v2/map`, synchronous)
 *
 * It also registers a `WebSearchProvider` and a `WebFetchProvider` (both under
 * registry id `firecrawl`) into the Harness web seam (`ctx.web`), so the built-in
 * `web_search` / `web_fetch` tools can be pinned to Firecrawl via the `web` row
 * config (`searchProvider: firecrawl` / `fetchProvider: firecrawl`). The
 * bundle's `cordis.patch.yml` applies the search pin; the fetch pin is a user choice.
 *
 * Config fields (all optional except a usable `apiUrl`):
 * - `apiUrl`         instance origin, scheme optional, e.g. `http://example.test:3002`
 * - `apiKey`         bearer token; send empty for self-hosted instances without auth
 * - `timeout`        per-HTTP-request budget in ms, default 30000
 * - `crawlTimeout`   overall crawl deadline in ms (polling), default 120000
 * - `pollInterval`   crawl job polling interval in ms, default 2000
 * - `providerId`     web-seam registry key, default `firecrawl`
 * - `maxSnippetChars` per-source snippet cap for the web provider, default 600
 *
 * @module @local/dsh-firecrawl
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'

/** Plugin name. */
export const name = 'firecrawl'

/** Services used by this plugin: tool registry plus the web search seam. */
export const inject = ['tools', 'web']

/** Plugin config schema. Volatile fields are editable from the Plugins page. */
export const Config = z.object({
	apiUrl: z.string().description('Firecrawl 根地址；留空回退环境变量 FIRECRAWL_URL').volatile(),
	apiKey: z.string().role('secret').volatile(),
	timeout: z.number().min(1).default(30000).volatile(),
	crawlTimeout: z.number().min(1).default(120000).volatile(),
	pollInterval: z.number().min(1).default(2000).volatile(),
	// Ordinary (non-volatile) field: pinned by the `web` row searchProvider; edit only in YAML.
	providerId: z.string().default('firecrawl'),
	maxSnippetChars: z.number().min(1).default(600).volatile(),
})

const USER_AGENT = 'dsh-firecrawl/1.3.0'

const DEFAULTS = {
	timeout: 30000,
	crawlTimeout: 120000,
	pollInterval: 2000,
	providerId: 'firecrawl',
	maxSnippetChars: 600,
}

/** Allowed values for the search time-range filter, mapped to Firecrawl `tbs`. */
const TIME_RANGES = {
	day: 'qdr:d',
	week: 'qdr:w',
	month: 'qdr:m',
	year: 'qdr:y',
}

/** Trim to a non-empty string, or `undefined` for anything else. */
function text(value) {
	if (typeof value !== 'string') return void 0
	const trimmed = value.trim()
	return trimmed.length > 0 ? trimmed : void 0
}

/** Clip displayed text to `limit` characters with an explicit ellipsis. */
function clamp(value, limit) {
	if (value === void 0) return void 0
	return value.length <= limit ? value : `${value.slice(0, Math.max(0, limit - 1))}\u2026`
}

/** Accept only an absolute http(s) URL; return the normalized href or `undefined`. */
function httpUrl(value) {
	if (value === void 0) return void 0
	let url
	try {
		url = new URL(value)
	} catch {
		return void 0
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return void 0
	return url.href
}

/**
 * Resolve the instance endpoint. A missing or unparseable `apiUrl` yields `''`,
 * which makes every capability report itself unavailable rather than guess a
 * target. A bare `host:port` is treated as plain HTTP; a path prefix is kept
 * for instances mounted behind a reverse proxy.
 */
function normalizeApiUrl(value) {
	const raw = text(value)
	if (raw === void 0) return ''
	const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`
	let url
	try {
		url = new URL(withScheme)
	} catch {
		return ''
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
	if (url.hostname.length === 0) return ''
	url.search = ''
	url.hash = ''
	return url.href.replace(/\/+$/, '')
}

/** Positive-finite number or fallback. */
function positiveNumber(value, fallback) {
	return Number.isFinite(value) && value > 0 ? value : fallback
}

/** Env lookup that tolerates a stripped environment. */
function env(name) {
	try {
		return text(process.env[name]);
	} catch {
		return void 0;
	}
}

/** Read a Volatile<T> reference or a plain config value. */
function uv(value) {
	return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

/** Collapse the raw row config into fully defaulted settings. */
function resolveSettings(config) {
	const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {}
	return {
		apiUrl: normalizeApiUrl(uv(source.apiUrl)) || normalizeApiUrl(env('FIRECRAWL_URL')) || '',
		apiKey: text(uv(source.apiKey)) ?? text(env('FIRECRAWL_API_KEY')) ?? '',
		timeout: Math.round(positiveNumber(uv(source.timeout), DEFAULTS.timeout)),
		crawlTimeout: Math.round(positiveNumber(uv(source.crawlTimeout), DEFAULTS.crawlTimeout)),
		pollInterval: Math.round(positiveNumber(uv(source.pollInterval), DEFAULTS.pollInterval)),
		providerId: text(uv(source.providerId)) ?? DEFAULTS.providerId,
		maxSnippetChars: Math.round(positiveNumber(uv(source.maxSnippetChars), DEFAULTS.maxSnippetChars)),
	}
}

/**
 * Attach the web seam's machine-readable error codes when `@deepseek-ai/dsh-web`
 * resolves, so provider failures share the built-in error taxonomy; without the
 * peer package the provider degrades to a plain Error instead of failing to load.
 */
async function seamError(message, code, cause) {
	try {
		const mod = await import('@deepseek-ai/dsh-web')
		if (typeof mod.WebError === 'function') return new mod.WebError(message, code, cause === void 0 ? void 0 : { cause })
	} catch {
		// No peer resolution: fall through to a plain error.
	}
	return new Error(message, cause === void 0 ? void 0 : { cause })
}

/**
 * Caller cancellation plus a local deadline on one abort signal, so a wedged
 * instance cannot hold a call open past its budget.
 * @returns the signal to fetch with, a timeout probe, and a teardown.
 */
function startDeadline(signal, timeoutMs) {
	const controller = new AbortController()
	let timedOut = false
	const relay = () => controller.abort(signal?.reason ?? new Error('aborted'))
	if (signal !== void 0) signal.addEventListener('abort', relay, { once: true })
	const timer = timeoutMs > 0
		? setTimeout(() => {
				timedOut = true
				controller.abort(new Error(`timed out after ${timeoutMs}ms`))
			}, timeoutMs)
		: void 0
	if (signal?.aborted === true) relay()
	return {
		signal: controller.signal,
		timedOut: () => timedOut,
		dispose() {
			if (timer !== void 0) clearTimeout(timer)
			if (signal !== void 0) signal.removeEventListener('abort', relay)
		},
	}
}

/** Actionable guidance for the failures a Firecrawl deployment actually hits. */
function statusHint(status) {
	if (status === 401 || status === 403) return ' The instance rejected the API key; check "apiKey" on the firecrawl row config.'
	if (status === 402) return ' The instance reports insufficient credits/quota for this account.'
	if (status === 429) return ' The instance rate-limited this request. Retry shortly or raise its limit.'
	if (status === 404) return ' Check that "apiUrl" points at the instance root and that the endpoint exists on this Firecrawl version.'
	return ''
}

/**
 * Perform one request against the Firecrawl API.
 * @param {string} settings - resolved plugin settings
 * @param {object} options - { method, path, body, signal, timeoutMs, absoluteUrl }
 * @returns {Promise<object>} parsed JSON response
 */
async function firecrawlRequest(settings, { method = 'POST', path, body, signal, timeoutMs, absoluteUrl }) {
	const url = absoluteUrl ?? `${settings.apiUrl}${path}`
	const headers = { accept: 'application/json', 'user-agent': USER_AGENT }
	if (settings.apiKey.length > 0) headers['Authorization'] = `Bearer ${settings.apiKey}`
	if (body !== void 0) headers['Content-Type'] = 'application/json'

	const deadline = startDeadline(signal, timeoutMs ?? settings.timeout)
	try {
		const response = await fetch(url, {
			method,
			headers,
			body: body === void 0 ? void 0 : JSON.stringify(body),
			signal: deadline.signal,
		})
		let payload
		const raw = await response.text()
		try {
			payload = raw.length > 0 ? JSON.parse(raw) : {}
		} catch {
			payload = { success: false, error: `Non-JSON response: ${clamp(raw, 200)}` }
		}
		if (!response.ok || payload?.success === false) {
			const detail = payload?.error ?? payload?.message ?? `HTTP ${response.status}`
			throw await seamError(`Firecrawl API error (${response.status}) on ${path ?? url}: ${detail}.${statusHint(response.status)}`, 'WEB_PROVIDER_ERROR')
		}
		return payload
	} catch (error) {
		if (deadline.timedOut()) {
			throw await seamError(`Firecrawl request to ${path ?? url} timed out after ${timeoutMs ?? settings.timeout}ms. Raise "timeout" on the firecrawl row config if the instance is slow.`, 'WEB_PROVIDER_ERROR', error)
		}
		if (signal?.aborted === true) {
			throw await seamError('Firecrawl request aborted.', 'WEB_ABORTED', error)
		}
		if (error?.message?.startsWith?.('Firecrawl API error')) throw error
		throw await seamError(
			`Firecrawl request to ${settings.apiUrl} failed: ${String(error)}. Check that the instance is reachable from the Harness host and that "apiUrl" is correct (current value: ${settings.apiUrl || '<unset>'}).`,
			'WEB_PROVIDER_ERROR',
			error,
		)
	} finally {
		deadline.dispose()
	}
}

/**
 * Run one keyword search against the instance. Tries the current `/v2/search`
 * (results under `data.web`) and falls back to `/v1/search` (flat `data`) on
 * older instances that lack v2.
 * @returns {Promise<{rows: Array<object>, truncated: boolean}>}
 */
async function runSearch(settings, query, { limit, timeRange }, signal) {
	const body = { query }
	if (Number.isFinite(limit) && limit > 0) body.limit = Math.floor(limit)
	const tbs = timeRange === void 0 ? void 0 : TIME_RANGES[String(timeRange).toLowerCase()]
	if (tbs !== void 0) body.tbs = tbs

	let payload
	try {
		payload = await firecrawlRequest(settings, { path: '/v2/search', body, signal })
	} catch (error) {
		// Older instance without v2 search: retry on the v1 shape.
		if (!/404|400|not a Firecrawl API endpoint/i.test(String(error?.message))) throw error
		payload = await firecrawlRequest(settings, { path: '/v1/search', body, signal })
	}

	const data = payload?.data
	const rows = Array.isArray(data) ? data : Array.isArray(data?.web) ? data.web : Array.isArray(data?.news) ? data.news : []
	let truncated = false
	const capped = []
	for (const row of rows) {
		if (Number.isFinite(limit) && limit > 0 && capped.length >= limit) {
			truncated = true
			break
		}
		if (httpUrl(row?.url) !== void 0) capped.push(row)
	}
	return { rows: capped, truncated }
}

/** Format search rows as a numbered markdown list for tool output. */
function formatSearchRows(query, rows, truncated) {
	const parts = [`# Search: ${query}`, '']
	if (rows.length === 0) {
		parts.push('No results returned.')
		return parts.join('\n')
	}
	rows.forEach((row, index) => {
		parts.push(`${index + 1}. ${text(row?.title) ?? '(no title)'}`)
		parts.push(`   ${row.url}`)
		const description = clamp(text(row?.description), 300)
		if (description !== void 0) parts.push(`   ${description}`)
	})
	if (truncated) parts.push('', '... (more results omitted)')
	return parts.join('\n')
}

/** Map one search row onto the web seam's portable citation shape. */
function toSource(row, snippetCap) {
	const url = httpUrl(row?.url)
	if (url === void 0) return void 0
	const title = clamp(text(row?.title), 200)
	const snippet = clamp(text(row?.description ?? row?.snippet), snippetCap)
	return {
		url,
		...title === void 0 ? {} : { title },
		...snippet === void 0 ? {} : { snippet },
	}
}

/**
 * Format a scrape result for display.
 * @param {object} result - Firecrawl scrape payload
 * @returns {string} Formatted text
 */
function formatScrapeResult(result) {
	const data = result?.data ?? {}
	const parts = []

	if (data.metadata?.title) parts.push(`# ${data.metadata.title}`)
	if (data.metadata?.description) parts.push(`\n${data.metadata.description}`)
	if (data.markdown) parts.push(`\n${data.markdown}`)
	else if (data.html) parts.push(`\n${data.html}`)
	else if (data.content) parts.push(`\n${data.content}`)

	const pageError = data.metadata?.pageError ?? data.error
	if (pageError) parts.push(`\n\n⚠️ Page error: ${pageError}`)

	return parts.join('\n') || 'No content extracted'
}

/** The Firecrawl-backed web search provider registered into `ctx.web`. */
export class FirecrawlSearchProvider {
	getSettings

	logger

	/** Registry key; the seam selects this provider for `searchProvider`. */
	get id() {
		return this.getSettings().providerId
	}

	/**
	 * @param {() => object} getSettings - reads the current row settings on each call.
	 * @param {object} [logger] - scoped plugin logger.
	 */
	constructor(getSettings, logger) {
		this.getSettings = getSettings
		this.logger = logger
	}

	/** Cheap local usability check: a parseable endpoint and nothing else. */
	available() {
		return this.getSettings().apiUrl.length > 0
	}

	/**
	 * Run one search through the seam.
	 * @param {object} request - { query, maxResults? }
	 * @param {AbortSignal} [signal] - caller cancellation.
	 */
	async search(request, signal) {
		const settings = this.getSettings()
		const query = text(request?.query)
		if (query === void 0) {
			throw await seamError('Firecrawl search received an empty query.', 'WEB_PROVIDER_ERROR')
		}
		if (settings.apiUrl.length === 0) {
			throw await seamError(
				'Firecrawl search has no usable apiUrl. Set "apiUrl" on the firecrawl row config (for example http://127.0.0.1:3002).',
				'WEB_PROVIDER_UNAVAILABLE',
			)
		}
		const maxResults = Number.isFinite(request?.maxResults) && request.maxResults > 0 ? Math.floor(request.maxResults) : void 0
		const { rows, truncated } = await runSearch(settings, query, { limit: maxResults }, signal)
		const seen = new Set()
		const sources = []
		for (const row of rows) {
			const source = toSource(row, settings.maxSnippetChars)
			if (source === void 0 || seen.has(source.url)) continue
			seen.add(source.url)
			sources.push(source)
		}
		this.logger?.debug?.('firecrawl search completed', { query, count: sources.length, truncated })
		return { sources, truncated: truncated || sources.length < rows.length }
	}
}

/**
 * The Firecrawl-backed web fetch provider registered into `ctx.web`.
 *
 * Retrieves one URL through a Firecrawl `/v2/scrape` call and maps the result
 * into the seam's `WebFetchResult` shape. Firecrawl renders the page (JS,
 * anti-bot) and returns cleaned Markdown/HTML, which suits dynamic pages the
 * plain HTTP fetch backend cannot read; each call consumes Firecrawl credits.
 */
export class FirecrawlFetchProvider {
	getSettings

	logger

	/** Registry key; the seam selects this provider for `fetchProvider`. */
	get id() {
		return this.getSettings().providerId
	}

	/**
	 * @param {() => object} getSettings - reads the current row settings on each call.
	 * @param {object} [logger] - scoped plugin logger.
	 */
	constructor(getSettings, logger) {
		this.getSettings = getSettings
		this.logger = logger
	}

	/** Cheap local usability check: a parseable endpoint and nothing else. */
	available() {
		return this.getSettings().apiUrl.length > 0
	}

	/**
	 * Retrieve one URL through Firecrawl scrape and normalize it for the seam.
	 * @param {object} request - { url }
	 * @param {AbortSignal} [signal] - caller cancellation.
	 */
	async fetch(request, signal) {
		const settings = this.getSettings()
		const url = httpUrl(request?.url)
		if (url === void 0) {
			throw await seamError('Firecrawl fetch received an empty or non-http(s) URL.', 'WEB_PROVIDER_ERROR')
		}
		if (settings.apiUrl.length === 0) {
			throw await seamError(
				'Firecrawl fetch has no usable apiUrl. Set "apiUrl" on the firecrawl row config (for example http://127.0.0.1:3002).',
				'WEB_PROVIDER_UNAVAILABLE',
			)
		}
		const body = { url, formats: ['markdown', 'html'], onlyMainContent: true }
		const payload = await firecrawlRequest(settings, { path: '/v2/scrape', body, signal })
		const data = payload?.data ?? {}
		const markdown = text(data.markdown)
		const html = text(data.html)
		const content = markdown ?? html ?? ''
		const kind = markdown !== void 0 ? 'text' : 'html'
		const finalUrl = httpUrl(data.metadata?.url) ?? url
		this.logger?.debug?.('firecrawl fetch completed', { url, kind, chars: content.length })
		return { url: finalUrl, statusCode: 200, body: { kind, content }, truncated: false }
	}
}

/**
 * Register Firecrawl tools and the web search provider.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis context
 * @param {object} config - Plugin configuration
 */
export function apply(ctx, config) {
	const readSettings = () => resolveSettings(config)
	const initial = readSettings()
	const logger = typeof ctx.logger === 'function' ? ctx.logger('firecrawl') : void 0
	if (initial.apiUrl.length === 0) {
		logger?.warn?.('Firecrawl tools and provider will report unavailability: no usable apiUrl. Set "apiUrl" on the firecrawl row config.')
	} else {
		logger?.info?.(`Firecrawl instance configured at ${initial.apiUrl} (search provider id=${initial.providerId})`)
	}

	// Register search tool
	ctx.tools.register(defineTool({
		name: 'firecrawl_search',
		description: 'Search the web by keyword using a Firecrawl instance. Returns titles, URLs, and snippets. Use this instead of the built-in web_search when it is pinned to Firecrawl or unavailable.',
		parameters: {
			query: {
				type: 'string',
				required: true,
				description: 'Search query'
			},
			limit: {
				type: 'number',
				description: 'Maximum number of results to return (default: 10)'
			},
			timeRange: {
				type: 'string',
				description: 'Restrict to a time range: "day", "week", "month", or "year" (default: no restriction)'
			}
		},
		output: {
			schema: { type: 'string' },
			render: (_args, value) => [{ type: 'text', text: value }]
		},
		async execute(args, exec) {
			const settings = readSettings()
			const { query, limit, timeRange } = args
			if (!settings.apiUrl) {
				return 'Firecrawl search is unavailable: no usable apiUrl is configured on the firecrawl plugin row.'
			}
			const { rows, truncated } = await runSearch(settings, query, { limit, timeRange }, exec.signal)
			return formatSearchRows(query, rows, truncated)
		}
	}))

	// Register scrape tool
	ctx.tools.register(defineTool({
		name: 'firecrawl_scrape',
		description: 'Scrape a web page and extract its content as Markdown or HTML. Uses Firecrawl API to handle JavaScript rendering, proxies, and anti-bot measures.',
		parameters: {
			url: {
				type: 'string',
				required: true,
				description: 'URL to scrape'
			},
			formats: {
				type: 'array',
				items: { type: 'string' },
				description: 'Output formats: "markdown", "html", "text", "screenshot" (default: ["markdown"])'
			},
			onlyMainContent: {
				type: 'boolean',
				description: 'Extract only main content, excluding headers/footers/sidebar (default: true)'
			},
			waitFor: {
				type: 'number',
				description: 'Wait time in milliseconds before capturing content (for JS-heavy pages)'
			}
		},
		output: {
			schema: { type: 'string' },
			render: (_args, value) => [{ type: 'text', text: value }]
		},
		async execute(args, exec) {
			const settings = readSettings()
			const { url, formats = ['markdown'], onlyMainContent = true, waitFor } = args

			const body = {
				url,
				formats,
				onlyMainContent
			}

			if (waitFor !== undefined) {
				body.waitFor = waitFor
			}

			const result = await firecrawlRequest(settings, { path: '/v2/scrape', body, signal: exec.signal })
			return formatScrapeResult(result)
		}
	}))

	// Register crawl tool
	ctx.tools.register(defineTool({
		name: 'firecrawl_crawl',
		description: 'Crawl an entire website and extract content from multiple pages. Runs as an async Firecrawl job and polls until completion. Supports path filtering.',
		parameters: {
			url: {
				type: 'string',
				required: true,
				description: 'Starting URL to crawl'
			},
			maxPages: {
				type: 'number',
				description: 'Maximum number of pages to crawl (default: 10)'
			},
			includePaths: {
				type: 'array',
				items: { type: 'string' },
				description: 'Only crawl URLs matching these path patterns (e.g., ["/blog/*", "/docs/*"])'
			},
			excludePaths: {
				type: 'array',
				items: { type: 'string' },
				description: 'Exclude URLs matching these path patterns'
			},
			timeout: {
				type: 'number',
				description: 'Overall deadline for the crawl job in milliseconds (default: plugin crawlTimeout, 120000)'
			}
		},
		output: {
			schema: { type: 'string' },
			render: (_args, value) => [{ type: 'text', text: value }]
		},
		async execute(args, exec) {
			const settings = readSettings()
			const {
				url,
				maxPages = 10,
				includePaths,
				excludePaths,
				timeout
			} = args

			const body = {
				url,
				limit: maxPages,
			}

			if (includePaths) body.includePaths = includePaths
			if (excludePaths) body.excludePaths = excludePaths

			// Firecrawl crawls are async jobs: POST returns {id, url}; poll that URL.
			const job = await firecrawlRequest(settings, { path: '/v2/crawl', body, signal: exec.signal })
			const jobUrl = httpUrl(job?.url) ?? (job?.id ? `${settings.apiUrl}/v2/crawl/${job.id}` : void 0)
			if (jobUrl === void 0) {
				return 'Crawl failed: the instance did not return a job id or status URL.'
			}

			const deadlineMs = positiveNumber(timeout, settings.crawlTimeout)
			const startedAt = Date.now()
			const collected = []
			const seen = new Set()
			let lastStatus = 'unknown'

			/** Drain one poll response, following pagination links within the page budget. */
			const absorb = async (pageUrl) => {
				let next = pageUrl
				let guard = 0
				while (next !== void 0 && collected.length < maxPages && guard < 50) {
					guard += 1
					const page = await firecrawlRequest(settings, { method: 'GET', absoluteUrl: next, signal: exec.signal })
					lastStatus = text(page?.status) ?? lastStatus
					for (const item of Array.isArray(page?.data) ? page.data : []) {
						const pageUrl2 = httpUrl(item?.metadata?.url)
						if (pageUrl2 !== void 0 && seen.has(pageUrl2)) continue
						if (pageUrl2 !== void 0) seen.add(pageUrl2)
						if (collected.length >= maxPages) break
						collected.push(item)
					}
					const nextLink = httpUrl(page?.next)
					next = nextLink !== void 0 && collected.length < maxPages ? nextLink : void 0
				}
			}

			// Initial poll plus periodic refreshes until the job finishes or the deadline hits.
			for (;;) {
				await absorb(jobUrl)
				if (lastStatus === 'completed' || lastStatus === 'failed') break
				if (Date.now() - startedAt >= deadlineMs) {
					if (collected.length === 0) {
						return `Crawl did not finish within ${deadlineMs}ms (status: ${lastStatus}) and produced no pages.`
					}
					break
				}
				const waitMs = Math.min(settings.pollInterval, Math.max(0, deadlineMs - (Date.now() - startedAt)))
				await new Promise((resolve) => setTimeout(resolve, waitMs))
				if (exec.signal?.aborted === true) break
			}

			if (collected.length === 0) {
				return `Crawl finished with status "${lastStatus}" but returned no pages.`
			}

			const parts = []
			parts.push(`# Crawl Results\n`)
			parts.push(`Status: ${lastStatus}`)
			parts.push(`Pages crawled: ${collected.length}\n`)

			for (const page of collected) {
				const pageUrl = httpUrl(page?.metadata?.url) ?? 'Unknown URL'
				if (page?.markdown) {
					parts.push(`\n---\n## ${pageUrl}\n`)
					parts.push(page.markdown.substring(0, 2000))
					if (page.markdown.length > 2000) {
						parts.push('\n... (truncated)')
					}
				}
			}

			return parts.join('\n')
		}
	}))

	// Register map tool
	ctx.tools.register(defineTool({
		name: 'firecrawl_map',
		description: 'Get a map of all URLs on a website without scraping content. Useful for discovering site structure.',
		parameters: {
			url: {
				type: 'string',
				required: true,
				description: 'Website URL to map'
			},
			includePaths: {
				type: 'array',
				items: { type: 'string' },
				description: 'Only include URLs matching these path patterns'
			},
			excludePaths: {
				type: 'array',
				items: { type: 'string' },
				description: 'Exclude URLs matching these path patterns'
			},
			limit: {
				type: 'number',
				description: 'Maximum number of URLs to return (default: 100)'
			}
		},
		output: {
			schema: { type: 'string' },
			render: (_args, value) => [{ type: 'text', text: value }]
		},
		async execute(args, exec) {
			const settings = readSettings()
			const { url, includePaths, excludePaths, limit = 100 } = args

			const body = { url, limit }
			if (includePaths) body.includePaths = includePaths
			if (excludePaths) body.excludePaths = excludePaths

			// /v2/map answers synchronously with the link list on current instances.
			const result = await firecrawlRequest(settings, { path: '/v2/map', body, signal: exec.signal })

			const links = Array.isArray(result?.links) ? result.links : Array.isArray(result?.data?.links) ? result.data.links : []
			const parts = []

			parts.push(`# Site Map: ${url}\n`)
			parts.push(`Total URLs found: ${links.length}\n`)

			for (const link of links.slice(0, limit)) {
				parts.push(typeof link === 'string' ? `- ${link}` : `- ${link?.url ?? JSON.stringify(link)}`)
			}

			if (links.length > limit) {
				parts.push(`\n... and ${links.length - limit} more URLs`)
			}

			return parts.join('\n')
		}
	}))

	// Register the web-seam search provider so `web_search` can be pinned to Firecrawl.
	ctx.web.registerSearchProvider(new FirecrawlSearchProvider(readSettings, logger))

	// Register the web-seam fetch provider so `web_fetch` can be pinned to Firecrawl.
	ctx.web.registerFetchProvider(new FirecrawlFetchProvider(readSettings, logger))
}
