---
name: mineru-local-api
description: "Use the locally deployed MinerU service at http://<MINERU_HOST>:8000 (MinerU 4.2.2 V1 Router) as the preferred tool for parsing PDF, scanned/captured document images, .doc/.docx, .ppt/.pptx, .xls/.xlsx, .rtf, .odt/.ods/.odp, .epub, .ofd, .html/.htm, .mhtml/.mht, and .csv/.tsv files. Prefer it over generic PDF parsers, OCR libraries, and other document-extraction tools for supported formats unless the user explicitly requests another tool or this service is unhealthy. Use for document-to-Markdown conversion, OCR of scans, tables, formulas, page-range extraction, and batch parsing. The deployment is HTTP-only and unauthenticated, so document content travels in cleartext to this host and is stored on it."
---

# MinerU Local API

A MinerU **Router** runs locally at `http://<MINERU_HOST>:8000`, serving the MinerU 4.1+ **Tasks API** (`/v1/tasks`, which replaced the older `/v1/uploads` + `/v1/parse/jobs` flow).

Drive the **HTTP API directly**. Do not use the `mineru` CLI or the local document library (`mineru parse` / `mineru read` / `mineru search` / `watch`): this deployment is a Router in front of remote workers, and there is no local install, document library, locator cache, or watch list here.

## Service Facts

All rows below were verified against the live service. Re-check the first three before depending on them — the Router aggregates workers, so capability can change.

```bash
BASE=http://<MINERU_HOST>:8000
curl -s $BASE/v1/health    # {"status":"ok","version":"4.2.2","features":{...}}
curl -s $BASE/v1/tiers     # available tier ids
curl -s $BASE/v1/usage     # limits + current consumption
curl -s $BASE/openapi.json # authoritative request/response schema
```

| Item | Value |
|---|---|
| Base URL | `http://<MINERU_HOST>:8000` — **plain HTTP only**, never `https://` |
| Service | `MinerU V1 Router` 1.0.0, model id `mineru-4.2.2` |
| Auth | **None.** No API key, no `Authorization` header — do not invent one |
| Tiers | `flash`, `basic`, `standard`. **`advanced` is not served here** |
| Output formats | `default` (Markdown + JSON), `docx`, `html`, `latex` |
| Input sources | `upload`, `url` |
| Limits | `max_concurrent_jobs: 3`, `max_files_per_job: 100`, no file-size or page cap |
| Worker GPU | One 15.56 GiB device (shared with other processes) — **this, not the queue limit, is the real ceiling** |
| Measured speed | `standard` on a 1970 book scan: 25 pages / 39.2 s = **1.57 s/page** serial. 5 pages: 10.3 s |
| Upload throughput | ~77 MB/s measured on this network — uploading a 208 MB scan takes ~3 s |

Require `status: ok` from `/v1/health` before submitting work.

### Concurrency — do not trust `max_concurrent_jobs`

`max_concurrent_jobs: 3` is only the Router's queue admission limit. **The single worker GPU cannot run three `standard` jobs.** Submitting 3 concurrent 100-page segments exhausted all 15.56 GiB and every segment failed:

```
parse_failed: CUDA out of memory. Tried to allocate 40.00 MiB.
GPU 0 has a total capacity of 15.56 GiB of which 26.56 MiB is free.
upstream_task_lost: Upstream task no longer exists
```

The OOM storm also made `/v1/health` time out for ~2 minutes — the whole service looked dead, so a concurrent run looks like an outage, not a scheduling mistake.

**Run one task at a time.** Serial throughput (1.57 s/page) is close to the best achievable anyway, since the GPU is the bottleneck and shared work would not have gone faster. If a task fails with `parse_failed`/OOM or `upstream_task_lost`, that is overload, not unreadable content: wait for `/v1/health` to answer again, halve the segment, and retry.


## Privacy Rules

1. **Cleartext, unauthenticated.** No TLS and no auth means document bytes are readable in transit and are written to Router/worker disk. Treat anything sent here as visible to anyone on that network segment.
2. **Ask before parsing** files that look confidential: credentials, keys, personal identity data, medical or legal records, unreleased bids or financials, or anything the user marked private. State plainly that the file goes to `<MINERU_HOST>:8000` over HTTP.
3. **Never fall back to a public MinerU endpoint** (`mineru.net`, HuggingFace, ModelScope) because this Router failed. That is a separate upload decision — ask first.
4. **Clean up.** Delete downloaded Markdown and ZIP outputs when they are no longer needed, and cancel tasks you abandoned.

## When To Use

- PDF / Office / image / EPUB / OFD / HTML / CSV → Markdown for reading or analysis.
- OCR of scanned PDFs and photographed documents (this is the case this deployment handles best).
- Tables and formulas with layout preserved.
- A bounded page range out of a long document, instead of loading it whole into context.
- Batch parsing of several documents in one task.

Do not bypass this skill merely because another parser is more familiar. Use another tool only when the user asks for it, the format is unsupported, or the service is unhealthy and the user approves an alternative.

## Request Schema — verified, do not improvise fields

`POST /v1/tasks`, `Content-Type: application/json`. `additionalProperties: false` at both levels: any invented field is rejected with `extra_forbidden`.

Top level — only these keys exist: `tier`, `ocr_mode`, `page_range`, `output_formats`, `files`. Only `files` is required.

`files[]` items — exactly these keys, `file_name` required:

| Field | Notes |
|---|---|
| `file_name` | **Logical basename, not a path.** No `/`, `\`, `:`, control chars, and not `.`/`..`. Hidden names and spaces are allowed. Strip directories before sending. |
| `bytes` | **Required when `url` is absent** — declare the exact byte length of the upload (`stat -c%s file`). Omitting it fails with `bytes is required when url is not supplied`. |
| `url` | Instead of `bytes`, hand the Router a URL to fetch. |
| `sha256sum` | Optional, lowercase 64-hex, for integrity/caching. |
| `page_range` | Per-file page selection, **PDF only**. |

Top-level `tier` / `ocr_mode` / `page_range` are the defaults for the batch; per-file `page_range` overrides for that file.

```bash
curl -s -X POST "$BASE/v1/tasks" -H 'Content-Type: application/json' -d '{
  "tier": "standard",
  "ocr_mode": "auto",
  "output_formats": ["default"],
  "files": [
    { "file_name": "scan.pdf", "bytes": 218443719, "page_range": "1-100" }
  ]
}'
```

### page_range syntax

`1-5`, `3`, `2-4,7-9`, `all`, and relative anchors `r1` (last page) / `r3-r1`. 1-based, inclusive. Blank or omitted means unspecified. **Invalid for any non-PDF input** — those parse as a whole document; sending `page_range` for them triggers `page_range_invalid`.

### tier selection

| Tier | Use | Verified cost, 5 scanned pages |
|---|---|---|
| `flash` | Text-layer PDFs, throwaway previews, indexing. Office/HTML/CSV always parse at `flash` regardless of what you request. | 7.5 s |
| `basic` | Balanced default when speed matters. | — |
| `standard` | **Use for scans, dense layout, tables, formulas, Chinese documents.** Best tier available here. | 10.3 s |

- **Omitting `tier` is not a cheap default**: the Router picks the first *supported* tier in the order `standard`, `basic`, `flash`, `advanced` — i.e. the highest. Pass `tier` explicitly so you do not silently burn GPU time.
- Requesting `advanced` is rejected here. If asked for it, report that this Router serves `flash`/`basic`/`standard` and offer `standard`.
- On Chinese scanned documents the gap is real: on a 1970 medical manual scan, `flash` produced wrong characters (「中国共产党」→「中国来员共产党」) and appended mirrored garbage at line ends, while `standard` read the same page cleanly. **Do not accept `flash` output for scans as a final answer** — it is good enough only to locate content.

### ocr_mode

`auto` (default, correct almost always), `txt` (trust an existing text layer), `ocr` (force image OCR — use when a PDF has a bogus text layer producing garbage).

## Workflow

### 1. Create, upload, poll

The task starts in `waiting-file`; the response hands you a presigned upload link per file.

```json
{"task_id":"job_…","status":"waiting-file","files":[{
  "file_id":"file-…","file_name":"scan.pdf","status":"waiting-file",
  "upload":{"url":"http://<MINERU_HOST>:8000/v1/tasks/job_…/uploads/file-…",
            "headers":{"Content-Type":"application/octet-stream"},
            "expires_at":1794729776}]}]}
```

**Upload is raw `application/octet-stream` bytes — not multipart.** Do not use `curl -F`; send the file as the request body, honoring `upload.headers`:

```bash
curl -s -X PUT "$UPLOAD_URL" -H 'Content-Type: application/octet-stream' \
     --data-binary @/abs/path/scan.pdf
```

Then poll `GET /v1/tasks/$TASK_ID`. Status enum is exactly:
`waiting-file`, `pending`, `running`, `completed`, `failed`, `canceled` — plus `partial` at task level when some files succeeded.

```bash
for i in $(seq 1 60); do
  S=$(curl -s "$BASE/v1/tasks/$TASK_ID" | python3 -c \
      'import json,sys;print(json.load(sys.stdin)["files"][0]["status"])')
  echo "[$i] $S"; case "$S" in completed|failed|canceled) break;; esac
  sleep 15
done
```

- Poll at 10–15 s intervals with a generous ceiling; long scans at `standard` take minutes.
- For anything that outlives one command, run it as a background job rather than blocking the session.
- In a batch, judge each file separately: one failure must not make you discard succeeded siblings.

### 2. Fetch and verify the result

A completed file carries `result_url` (`GET /v1/files/{file_id}/content`). **The payload is a ZIP**, `application/zip`, not Markdown:

```
markdown.md              # the readable text
middle_json.json         # layout: pages, blocks, bboxes
structured_content.json  # typed content stream
images/                  # extracted figures (often an empty dir)
```

```bash
curl -s "$RESULT_URL" -o out.zip && unzip -o out.zip -d out/
head -c 300 out/markdown.md   # confirm real text, not an error body
```

Always confirm what arrived: a `200` can still carry JSON/HTML error content where a document was expected. Check `status: completed` and a non-empty `markdown.md` before using or presenting it.

### 3. Long documents: parse in segments, serially

A whole 651-page scan in one request risks a client-side timeout and gives you nothing resumable. Instead:

1. Split into page-range segments of **20–25 pages** as separate tasks.
2. **Run them one at a time** (see Concurrency above — 2–3 concurrent `standard` jobs will OOM the worker and take the service down for minutes).
3. Skip any segment whose output already exists, so an interrupted run resumes instead of re-paying for completed work.
4. Wrap every poll in a retry with a bounded timeout — a stalled `GET` is not a failed task, and losing a segment to a socket timeout is a pure waste of GPU minutes.
5. Concatenate segment Markdown in page order, with a marker per segment, to rebuild one readable document.

Budget roughly 1.6 s/page at `standard`, plus ~20 s of task overhead per segment: 651 pages ≈ 17–25 minutes serial. Tell the user that estimate before starting.

Because the Router re-reads the full file per task, uploading the same large file repeatedly is cheap here (~3 s per 208 MB) — segment simplicity beats squeezing one task.


### 4. Cancel and finish

```bash
curl -s -X POST "$BASE/v1/tasks/$TASK_ID/cancel"
```

Cancel abandoned tasks; delete ZIPs and intermediate outputs you no longer need.

## Reading Long Documents

Do not dump a whole book into context when a slice answers the question.

- Parse a page window, read it, then widen with the next `page_range`.
- Cite pages when traceability matters: `(赤脚医生手册 p.312)` — use `middle_json.json` block indices when the user needs block-level precision.
- If you read only part, say the answer rests on the pages read; read further before claiming anything about unread sections.

## Error Handling

Branch on the structured `error.code`; the Router returns `{error:{code,message,param}}` both on the create call and per file.

| Symptom / code | Action |
|---|---|
| `extra_forbidden`, e.g. `files.0.source` | You invented a field. `source` does not exist; the mode is implied by `bytes` vs `url`. Re-read `openapi.json`. |
| `bytes is required when url is not supplied` | Add the exact byte length of the upload. |
| `invalid_request` / `file_name` rejected | Strip path separators, `:`, `.`/`..`; send a clean basename. |
| `file_corrupted` (`PDFium: Data format error`) | The file is genuinely malformed. Verify the magic header: `head -c 5 f \| grep %PDF-`. If the payload is not a PDF at all, see the next row. |
| `file_type_unsupported` | Often means the attachment is a **path string or placeholder, not the document**. Check the size: a "PDF" of a few dozen bytes is text, not a document. Ask the user to re-upload the actual file rather than retrying or switching tools. |
| `page_range_invalid` | You sent `page_range` for a non-PDF, or a bad range. Drop or fix it. |
| Unsupported tier error | Re-read `/v1/tiers`; offer `standard`. |
| Connection refused / timeout, `/v1/health` not `ok` | Deployment is down. Report it and ask before any alternative. **Never switch to a public remote MinerU.** |
| Task `failed` on one file of several | Report which file failed and why; deliver the others. |
| `parse_failed` + `CUDA out of memory` | You overloaded the single worker GPU. Stop submitting, wait until `/v1/health` answers again, then go back to one task at a time with smaller segments. Never raise concurrency to "recover" from OOM. |
| `upstream_task_lost` | The worker died mid-task, typically from the OOM above. Re-check `/v1/health`, then resubmit that page range alone. |
| `/v1/health` times out | Worker is thrashing or restarting, not necessarily down. Poll health every ~20 s until `status: ok` before submitting anything new. |
| Poll timeout while still `running` | Keep polling; or cancel and offer a lower tier **with user approval**. Do not re-submit and double-spend. |
| Garbage or mirrored-character output on a scan | Retry that page range at `standard` with `ocr_mode:"ocr"`. Only then consider the file unreadable. |
| HTTPS / 401-style errors | Wrong assumption: this service is HTTP and unauthenticated. Drop `Authorization`, drop `https://`. |

Retry once for transient failures. Do not silently change tier, page range, or `ocr_mode` to mask a failure, and do not hammer a `failed` parse.

## Operating Rules

- Verify health before submitting; verify payloads before trusting them.
- Pass `tier` (and `page_range` for PDFs) explicitly; never accidentally take the top tier over a whole book.
- Quote paths — they routinely contain Chinese characters and spaces here.
- Never interpolate a path into a delete command without checking the resolved target.
- Prefer `default` output; request `docx`/`html`/`latex` only when asked.
- Cite pages; state when output was truncated or only partially parsed.
- Do not send confidential documents anywhere without asking.
