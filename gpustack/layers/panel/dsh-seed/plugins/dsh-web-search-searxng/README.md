# dsh-web-search-searxng

Routes the model-facing `web_search` tool to a self-hosted [SearXNG](https://docs.searxng.org/)
instance through the Harness web seam (`ctx.web`). `web_fetch` is untouched and keeps the shipped
anonymous HTTP provider.

## Layout

| File | Role |
|---|---|
| `index.js` | The provider: request building, response mapping, timeouts, diagnostics. No `Config` schema, so the row `config` arrives as a plain object and every field is normalized in code. |
| `cordis.patch.yml` | Mounts the provider row and pins `web.searchProvider: searxng`. |
| `test/provider.test.mjs` | `node --test` unit checks (no network). |
| `test/live.mjs` | Smoke check against a real instance. |

## Requirements

The instance must allow the JSON API — `search.formats` has to include `json` in SearXNG's
`settings.yml`; otherwise `/search?format=json` answers `403` and the tool says so.

## Configuration

Edit `cordis.patch.yml`, or the same row in the profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: web-search-searxng
      name: '@local/dsh-web-search-searxng'
      config:
        baseUrl: http://example.test:8888   # required; falls back to $SEARXNG_URL
        categories: general                  # SearXNG categories
        language: auto                       # e.g. zh-CN, en
        safesearch: 1                        # 0 off, 1 moderate, 2 strict
        # timeRange: week                    # day | week | month | year
        # engines: google,duckduckgo         # engine allow-list
        timeoutMs: 15000
        # maxSnippetChars: 600               # per-source snippet cap
        # includeAnswers: false              # drop SearXNG instant answers
        # providerId: searxng                # the id web.searchProvider pins
```

`config` is never deep-merged, and non-JSON values arrive as strings — keep numbers unquoted.

## Pinning

Provider selection is resolved per search from the `web` row:

```yaml
- id: web
  name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: searxng
    fetchProvider: http        # ship-restated: the patch replaces the whole config
```

Once `searchProvider` names an unavailable provider the search fails with guidance rather than
silently falling back, so `baseUrl` is required for the pin to work.
