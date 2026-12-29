/**
 * MinerU document parsing integration for DSH.
 * Parses PDFs and documents through a MinerU (V1 Router) service, extracting
 * text, tables, formulas and structure as Markdown. Supports local file paths
 * and http(s) URLs, multiple output formats, and persists the full result
 * (markdown + images + extra formats) to disk so large documents never have to
 * live entirely in the model context.
 * @module @local/dsh-mineru
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'

/** Plugin name. */
export const name = 'mineru'

/** Services used by this plugin. */
export const inject = ['tools']

/** Plugin config schema. Volatile fields are editable from the Plugins page. */
export const Config = z.object({
  apiUrl: z.string().description('MinerU V1 API 根地址；留空回退环境变量 MINERU_URL').volatile(),
  timeout: z.number().min(1).default(600000).volatile(),
  requestTimeout: z.number().min(1).default(60000).volatile(),
  outputDir: z.string().description('结果落盘根目录；留空使用 /tmp/mineru-results').volatile(),
})

/** Terminal task states reported by the MinerU router. */
const FINAL_STATES = new Set(['completed', 'failed', 'partial', 'canceled'])

/** Files emitted by the router inside the result zip. */
const OUTPUT_FILES = ['markdown.md', 'document.docx', 'document.html', 'document.tex']

/** Strip a name down to something safe to use as a directory component. */
function sanitize(name) {
  const cleaned = String(name || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80)
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'document'
}

/** Derive a logical basename from an http(s) URL. */
function nameFromUrl(value) {
  try {
    const name = basename(new URL(value).pathname)
    return name || 'document'
  } catch {
    return 'document'
  }
}

/** Count image files present in a directory (ignoring dotfiles). */
function countImages(dir) {
  if (!existsSync(dir)) return 0
  try {
    return readdirSync(dir).filter((f) => !f.startsWith('.')).length
  } catch {
    return 0
  }
}

/**
 * Rewrite relative `images/...` references in Markdown to absolute local paths
 * so the returned document links to the images persisted on disk.
 */
function rewriteImages(markdown, imagesDir) {
  if (!existsSync(imagesDir)) return markdown
  const dir = imagesDir.replace(/\\/g, '/')
  return markdown
    .replace(/(\]\()images\//g, `$1${dir}/`)
    .replace(/(src=")images\//g, `$1${dir}/`)
    .replace(/(src=')images\//g, `$1${dir}/`)
}

/**
 * Register MinerU tools.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis context
 * @param {object} config - Plugin configuration
 */
export function apply(ctx, config) {
  const uv = (value) =>
    value !== null && typeof value === 'object' && typeof value.get === 'function'
      ? value.get()
      : value
  /**
   * Instance endpoint: row config wins, otherwise fall back to MINERU_URL from
   * the environment. The image ships no built-in address, so each deployment
   * supplies its own through GPUStack model-instance env. Values are read on
   * every call so volatile config updates apply without reloading the plugin.
   */
  const envOf = (name) => {
    try {
      const v = process.env[name]
      return typeof v === 'string' && v.length > 0 ? v : void 0
    } catch {
      return void 0
    }
  }
  const pos = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback)
  const readConfig = () => {
    const source = config && typeof config === 'object' ? config : {}
    const apiUrl = typeof uv(source.apiUrl) === 'string' ? uv(source.apiUrl).trim() : ''
    const outputDir = typeof uv(source.outputDir) === 'string' ? uv(source.outputDir).trim() : ''
    return {
      apiUrl: (apiUrl.length > 0 ? apiUrl : undefined) ?? envOf('MINERU_URL'),
      timeout: pos(uv(source.timeout), 600000),
      requestTimeout: pos(uv(source.requestTimeout), 60000),
      outputDir: (outputDir.length > 0 ? outputDir : undefined) ?? join(tmpdir(), 'mineru-results'),
    }
  }

  /**
   * Make a single request to the MinerU API with a per-request timeout.
   * @param {string} path - API endpoint path
   * @param {object} [options] - Fetch options
   * @param {AbortSignal} [signal] - Caller abort signal
   * @returns {Promise<Response>} Response
   */
  async function mineruRequest(path, options = {}, signal) {
    const { apiUrl, requestTimeout } = readConfig()
    if (!apiUrl) throw new Error('MinerU apiUrl is not configured')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), requestTimeout)
    if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true })
    try {
      return await fetch(`${apiUrl}${path}`, { ...options, signal: controller.signal })
    } catch (error) {
      if (error.name === 'AbortError') {
        throw new Error(`MinerU request timed out or was cancelled: ${path}`)
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  /** GET a JSON endpoint, throwing on non-2xx. */
  async function getJson(path, signal) {
    const r = await mineruRequest(path, {}, signal)
    if (!r.ok) throw new Error(`MinerU ${path} failed (${r.status}): ${await r.text()}`)
    return r.json()
  }

  /**
   * Poll a task until it reaches a terminal state or the wait budget expires.
   * @param {string} taskId - Task ID
   * @param {AbortSignal} [signal] - Caller abort signal
   * @returns {Promise<object>} Final task detail
   */
  async function waitForTask(taskId, signal) {
    const start = Date.now()
    const { timeout } = readConfig()
    const pollInterval = 2000
    let last = null
    while (Date.now() - start < timeout) {
      if (signal?.aborted) throw new Error('Task wait cancelled')
      last = await getJson(`/v1/tasks/${taskId}`, signal)
      if (FINAL_STATES.has(last.status)) return last
      await new Promise((resolve) => setTimeout(resolve, pollInterval))
    }
    throw new Error(
      `MinerU task ${taskId} did not complete within ${timeout}ms (last status: ${last?.status || 'unknown'})`,
    )
  }

  /**
   * Extract a zip archive into targetDir using unzip, falling back to python3.
   * @param {string} zipPath - Path to the zip file
   * @param {string} targetDir - Destination directory
   */
  function extractZip(zipPath, targetDir) {
    mkdirSync(targetDir, { recursive: true })
    try {
      execFileSync('unzip', ['-o', zipPath, '-d', targetDir], { stdio: 'pipe' })
      return
    } catch {
      /* fall through to python3 */
    }
    try {
      execFileSync(
        'python3',
        [
          '-c',
          `import zipfile,sys; zipfile.ZipFile(sys.argv[1],'r').extractall(sys.argv[2])`,
          zipPath,
          targetDir,
        ],
        { stdio: 'pipe' },
      )
    } catch {
      throw new Error('Cannot extract MinerU result: neither unzip nor python3 available')
    }
  }

  ctx.tools.register(
    defineTool({
      name: 'mineru_parse',
      description:
        'Parse a PDF or document using the MinerU service (GPU-accelerated). Accepts a local file path or an http(s) URL. Extracts text, tables, formulas and structure as Markdown, persists the full result and images to disk, and returns Markdown whose image links point at the saved files.',
      parameters: {
        file: {
          type: 'string',
          required: true,
          description: 'Local file path OR http(s) URL of the document to parse',
        },
        tier: {
          type: 'string',
          description:
            'Parsing tier: "flash" (fast text extraction), "basic" (lightweight models), "standard" (default, GPU models), "advanced". Native documents always use flash.',
        },
        ocr_mode: {
          type: 'string',
          description: 'OCR mode: "auto" (detect, default), "txt" (text only), "ocr" (force OCR).',
        },
        page_range: {
          type: 'string',
          description:
            'PDF page selection: 1-based inclusive ranges, e.g. "1-5,8,r3-r1". "r1" is the last page. Blank means all pages.',
        },
        output_formats: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Output formats: "default" (markdown+images, default), "docx", "html", "latex".',
        },
        save_dir: {
          type: 'string',
          description:
            'Override the directory where the result (markdown, images, extra formats) is saved. Defaults to the plugin outputDir config.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const {
          file,
          tier,
          ocr_mode,
          page_range,
          output_formats = ['default'],
          save_dir,
        } = args

        const isUrl = /^https?:\/\//i.test(file)
        const fileName = isUrl ? nameFromUrl(file) : basename(file)

        // Step 1: create the task with the right source (bytes or url).
        const fileEntry = { file_name: fileName }
        let localBuffer = null
        if (isUrl) {
          fileEntry.url = file
        } else {
          localBuffer = await readFile(file)
          fileEntry.bytes = localBuffer.length
        }
        if (page_range) fileEntry.page_range = page_range

        const createBody = { files: [fileEntry], output_formats }
        if (tier) createBody.tier = tier
        if (ocr_mode) createBody.ocr_mode = ocr_mode

        const r1 = await mineruRequest(
          '/v1/tasks',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(createBody),
          },
          exec.signal,
        )
        if (!r1.ok) {
          throw new Error(`MinerU task creation failed (${r1.status}): ${await r1.text()}`)
        }
        const task = await r1.json()
        if (!task.task_id) {
          throw new Error(`MinerU task creation returned no task_id: ${JSON.stringify(task)}`)
        }
        const taskId = task.task_id

        // Step 2: upload the bytes (local files only; URL sources skip this).
        if (!isUrl) {
          const upload = task.files?.[0]?.upload
          if (!upload?.url) {
            throw new Error(`MinerU task has no upload link: ${JSON.stringify(task)}`)
          }
          const r2 = await fetch(upload.url, {
            method: 'PUT',
            headers: { ...(upload.headers || {}), 'Content-Length': String(localBuffer.length) },
            body: localBuffer,
            signal: exec.signal,
          })
          if (!r2.ok) {
            throw new Error(`MinerU file upload failed (${r2.status}): ${await r2.text()}`)
          }
        }

        // Step 3: wait for completion.
        const final = await waitForTask(taskId, exec.signal)
        const resultFile = final.files?.[0]
        if (resultFile?.status === 'failed' || final.status === 'failed') {
          const message =
            resultFile?.error?.message || final.error?.message || 'unknown error'
          throw new Error(`MinerU task failed: ${message}`)
        }
        if (!resultFile?.result_url) {
          throw new Error(
            `MinerU task ended as "${final.status}" but no result_url: ${JSON.stringify(final)}`,
          )
        }

        // Step 4: download and extract the result zip into a stable folder.
        const { outputDir, apiUrl } = readConfig()
        const baseDir = save_dir || outputDir
        const targetDir = join(baseDir, `${sanitize(fileName)}-${taskId}`)
        const rr = await mineruRequest(resultFile.result_url.replace(apiUrl ?? '', ''), {}, exec.signal)
        if (!rr.ok) {
          throw new Error(`Failed to download MinerU result (${rr.status})`)
        }
        mkdirSync(targetDir, { recursive: true })
        const zipPath = join(targetDir, 'result.zip')
        writeFileSync(zipPath, Buffer.from(await rr.arrayBuffer()))
        extractZip(zipPath, targetDir)
        try {
          rmSync(zipPath)
        } catch {
          /* best effort */
        }

        // Step 5: read markdown and repoint image links at the saved files.
        const mdPath = join(targetDir, 'markdown.md')
        const imagesDir = join(targetDir, 'images')
        let markdown = existsSync(mdPath) ? readFileSync(mdPath, 'utf8') : null
        if (markdown) markdown = rewriteImages(markdown, imagesDir)

        const parse = resultFile.parse || {}
        const produced = OUTPUT_FILES.filter((f) => existsSync(join(targetDir, f)))
        const imageCount = countImages(imagesDir)

        const parts = []
        parts.push(`# MinerU Parse Result: ${fileName}`)
        parts.push(
          `Tier: ${parse.tier || 'unknown'} | Duration: ${parse.duration_ms ?? '?'}ms | Parser: ${parse.parser_version || '?'}`,
        )
        parts.push(`Task: ${taskId} | Status: ${final.status}`)
        parts.push(`Saved to: ${targetDir}`)
        parts.push(`Outputs: ${produced.join(', ') || '(none)'} | Images: ${imageCount}`)
        parts.push('')
        parts.push(markdown || `(no markdown.md; outputs saved under ${targetDir})`)

        return parts.join('\n')
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'mineru_status',
      description: 'Check the status of a MinerU parsing task by task ID.',
      parameters: {
        task_id: {
          type: 'string',
          required: true,
          description: 'MinerU task ID (e.g. job_xxxx)',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const status = await getJson(`/v1/tasks/${args.task_id}`, exec.signal)
        const parts = []
        parts.push(`Task: ${status.task_id}`)
        parts.push(`Status: ${status.status}`)
        if (status.created_at) parts.push(`Created: ${status.created_at}`)
        if (status.finished_at) parts.push(`Finished: ${status.finished_at}`)
        if (Array.isArray(status.files)) {
          for (const f of status.files) {
            const detail = f.error?.message ? ` (${f.error.message})` : ''
            const tier = f.parse?.tier ? ` [${f.parse.tier}]` : ''
            parts.push(`  - ${f.file_name}: ${f.status}${tier}${detail}`)
          }
        }
        return parts.join('\n')
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'mineru_cancel',
      description: 'Cancel a running MinerU parsing task by task ID.',
      parameters: {
        task_id: {
          type: 'string',
          required: true,
          description: 'MinerU task ID (e.g. job_xxxx)',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const r = await mineruRequest(
          `/v1/tasks/${args.task_id}/cancel`,
          { method: 'POST' },
          exec.signal,
        )
        if (!r.ok) {
          throw new Error(`MinerU cancel failed (${r.status}): ${await r.text()}`)
        }
        const result = await r.json()
        return `Canceled task ${result.task_id} | Status: ${result.status}`
      },
    }),
  )
}