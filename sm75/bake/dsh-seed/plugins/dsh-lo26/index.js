/**
 * LibreOffice 26 完整版 CLI＋UNO 自动化集成（@local/dsh-lo26）。
 *
 * 薄封装：compat（DSH API 接触面）→ probe（soffice/UNO Python 可用性）→
 * tools（lo26_probe / lo26_export / lo26_uno / lo26_doc_info）＋ skills（lo26-full，rank 600）。
 * 降级原则：apply 不抛异常；缺失 soffice/python 时工具返回中文不可用提示，不拖垮 DSH。
 * UNO 是容器内代码执行面：仅 127.0.0.1 随机端口/pipe、独立临时 profile、超时强杀与清理、
 * 大小/工作区上限、unoEnabled 可关（详见 docs/DETAIL.md 与 skills/lo26-full/SKILL.md）。
 * 不触碰内置 office / office-kit / dsoffice。
 *
 * @module @local/dsh-lo26
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultProfileRoot } from './lib/tmpdir.js'
import { z, defineTool, uv, loggerOf, resolveSkills, probeCaps, resolveWorkspaceRoot } from './lib/compat.js'
import { createProbe, resolveSofficePath } from './lib/probe.js'
import { createRunner, validateExportPaths } from './lib/runner.js'
import { createUnoRunner, resolvePythonPath, validateUnoInputPath } from './lib/uno.js'
import { FORMATS, resolveExportSpec } from './lib/formats.js'

/** 插件名（cordis.patch.yml row id 对应 'lo26'）。 */
export const name = 'lo26'

/** 必需服务：仅 tools；skills 缺失时仅跳过 skill provider。 */
export const inject = ['tools']

const DEFAULTS = {
  timeoutMs: 120000,
  maxConcurrency: 1,
  maxInputBytes: 209715200,
  maxOutputBytes: 524288000,
  skillRank: 600,
  unoTimeoutMs: 60000,
  unoMaxOutputBytes: 1048576,
  unoMaxScriptBytes: 65536,
}

/** Host Config（全部 volatile 可热更；skillRank 固定非 volatile）。 */
export const Config = z.object({
  sofficePath: z.string().default('').description('LibreOffice 26 启动器路径；留空回退 env SM75_LO26_SOFFICE，再回退默认独立安装路径').volatile(),
  timeoutMs: z.number().min(1000).max(600000).default(120000).description('单次转换总超时（毫秒，含排队后执行）').volatile(),
  maxConcurrency: z.number().min(1).max(4).default(1).description('并发转换队列上限（1–4，导出与 UNO 共享）').volatile(),
  profileRoot: z.string().default('').description('临时 profile 根目录；留空默认 <tmp>/dsh-lo26-<uid>（按 uid 隔离；不可写自动回退 ~/.cache/dsh-lo26-<uid> 或系统临时目录）').volatile(),
  maxInputBytes: z.number().default(209715200).description('输入文件大小上限（字节，默认 200MB）').volatile(),
  maxOutputBytes: z.number().default(524288000).description('输出文件大小上限（字节，默认 500MB）').volatile(),
  skillRank: z.number().default(600).description('skill provider 优先级（非 volatile，默认 600 与内置 bundled 同值）'),
  pythonPath: z.string().default('').description('UNO Python（pyuno）路径；留空回退 env SM75_LO26_PYTHON，再回退 /opt/libreoffice26.8/program/python').volatile(),
  unoEnabled: z.boolean().default(true).description('是否启用 lo26_uno/lo26_doc_info（UNO＝容器内代码执行面，关闭后两工具中文降级）').volatile(),
  unoTimeoutMs: z.number().min(1000).max(600000).default(60000).description('单次 UNO 调用总超时上限（毫秒，含 soffice 启动与脚本执行）').volatile(),
  unoMaxOutputBytes: z.number().default(1048576).description('UNO 脚本 stdout/stderr 单流截断上限（字节，默认 1MiB）').volatile(),
  unoMaxScriptBytes: z.number().default(65536).description('UNO 脚本（内联或文件）大小上限（字节，默认 64KiB）').volatile(),
  unoEndpointMode: z.string().default('socket').description("UNO 端点模式：'socket'（127.0.0.1 随机端口，默认）或 'pipe'（命名管道，无 TCP）；非法值回退 socket").volatile(),
})

const SKILL_NAME = 'lo26-full'
const SKILL_PROVIDER = 'dsh-lo26'
const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url))
const SKILL_DIR = path.join(PLUGIN_ROOT, 'skills', SKILL_NAME)

function boundedNumber(value, min, max, fallback) {
  const n = Number(uv(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function positiveNumber(value, fallback) {
  const n = Number(uv(value))
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback
}

function trimmedText(value) {
  const v = uv(value)
  return typeof v === 'string' ? v.trim() : ''
}

/** 将行配置解析为完整默认设置（支持 Volatile<T> 包装与普通值）。 */
export function resolveSettings(config) {
  const source = config && typeof config === 'object' ? config : {}
  const profileRoot = trimmedText(source.profileRoot)
  return {
    sofficePath: resolveSofficePath(uv(source.sofficePath), process.env),
    timeoutMs: boundedNumber(source.timeoutMs, 1000, 600000, DEFAULTS.timeoutMs),
    maxConcurrency: boundedNumber(source.maxConcurrency, 1, 4, DEFAULTS.maxConcurrency),
    profileRoot: profileRoot !== '' ? path.resolve(profileRoot) : defaultProfileRoot(),
    maxInputBytes: positiveNumber(source.maxInputBytes, DEFAULTS.maxInputBytes),
    maxOutputBytes: positiveNumber(source.maxOutputBytes, DEFAULTS.maxOutputBytes),
    skillRank: positiveNumber(source.skillRank, DEFAULTS.skillRank),
    pythonPath: resolvePythonPath(uv(source.pythonPath), process.env),
    unoEnabled: uv(source.unoEnabled) !== false,
    unoTimeoutMs: boundedNumber(source.unoTimeoutMs, 1000, 600000, DEFAULTS.unoTimeoutMs),
    unoMaxOutputBytes: positiveNumber(source.unoMaxOutputBytes, DEFAULTS.unoMaxOutputBytes),
    unoMaxScriptBytes: positiveNumber(source.unoMaxScriptBytes, DEFAULTS.unoMaxScriptBytes),
    unoEndpointMode: ['socket', 'pipe'].includes(trimmedText(source.unoEndpointMode)) ? trimmedText(source.unoEndpointMode) : 'socket',
  }
}

/** 解析 SKILL.md 的简化 YAML frontmatter（name/description 等单行标量）。 */
export function parseSkillFrontmatter(raw) {
  const text = String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  if (!match) return { data: {}, body: text.trim() }
  const data = {}
  for (const line of match[1].split('\n')) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (!m) continue
    let value = m[2].trim()
    if (value.startsWith('"') && value.endsWith('"')) {
      try {
        value = JSON.parse(value)
      } catch {
        value = value.slice(1, -1)
      }
    } else if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1)
    }
    data[m[1]] = value
  }
  return { data, body: match[2].trim() }
}

/** 构造 lo26-full skill provider（rank 默认 600）。 */
export function createSkillProvider({ rank = DEFAULTS.skillRank, skillDir = SKILL_DIR } = {}) {
  const dir = skillDir
  const file = path.join(dir, 'SKILL.md')
  const load = () => {
    const raw = fs.readFileSync(file, 'utf8')
    const { data, body } = parseSkillFrontmatter(raw)
    return { data, body }
  }
  const summaryOf = (data) => ({
    name: typeof data.name === 'string' && data.name !== '' ? data.name : SKILL_NAME,
    description: typeof data.description === 'string' ? data.description : '',
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'bundled',
    provider: SKILL_PROVIDER,
    resourceBase: { kind: 'directory', path: dir },
    path: file,
  })
  return {
    name: SKILL_PROVIDER,
    async list() {
      try {
        const { data } = load()
        const summary = summaryOf(data)
        if (summary.description === '') return []
        return [{ ...summary, rank, locator: file }]
      } catch {
        return []
      }
    },
    async get(candidate) {
      if (candidate?.name !== undefined && candidate.name !== SKILL_NAME) return undefined
      let loaded
      try {
        loaded = load()
      } catch (error) {
        throw new Error(`读取 skill 文件失败：${file}（${error?.message || String(error)}）`)
      }
      const summary = summaryOf(loaded.data)
      return { ...summary, description: summary.description, content: loaded.body }
    },
  }
}

function toolOutput() {
  return {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: value }],
  }
}

/** 构造两个工具定义（供 apply 注册与单测直接断言）。 */
export function buildTools({ readSettings, probe, runner, unoRunner, ctx }) {
  const probeTool = defineTool({
    name: 'lo26_probe',
    description:
      '探测独立安装的 LibreOffice 26 是否可用及版本信息（返回 JSON 文本，含 available/version/sofficePath/python/features.uno/kit；不可用时给出中文原因）。调用 lo26_export/lo26_uno/lo26_doc_info 前可用它排障。',
    parameters: {
      refresh: {
        type: 'boolean',
        description: '为 true 时强制重新探测（跳过进程内缓存，失败缓存 30 秒）',
      },
    },
    output: toolOutput(),
    async execute(args) {
      try {
        const result = await probe.probe({ refresh: args?.refresh === true })
        return JSON.stringify(result)
      } catch (error) {
        return JSON.stringify({ available: false, reason: `探测 LibreOffice 26 失败：${error?.message || String(error)}` })
      }
    },
  })

  const exportTool = defineTool({
    name: 'lo26_export',
    description:
      '使用独立安装的 LibreOffice 26 完整版 CLI 把文档转换/导出为 pdf/html/epub/rtf/md/csv/txt/docx/xlsx/pptx/odt/ods/odp，支持 PDF 滤镜选项（PDF/A、Tagged PDF、书签、嵌入标准字体、图片压缩）。基础 docx/pptx/xlsx 转换渲染优先用内置 office 工具。',
    parameters: {
      inputPath: {
        type: 'string',
        required: true,
        description: '输入文件路径（相对路径按当前工作区/工作目录解析）',
      },
      outputPath: {
        type: 'string',
        required: true,
        description: '输出文件路径（扩展名必须与 format 一致；不得等于输入路径或覆盖已存在文件）',
      },
      format: {
        type: 'string',
        description: `输出格式（可选，默认取输出扩展名）：${FORMATS.join('/')}`,
      },
      pdfOptions: {
        type: 'object',
        additionalProperties: true,
        description:
          '仅 format=pdf 时可用：白名单键 SelectPdfVersion（1/2/3=PDF/A-1b/2b/3b）、UseTaggedPDF、ExportBookmarks、EmbedStandardFonts、ReduceImageResolution（布尔）',
      },
      timeoutMs: {
        type: 'number',
        description: '单次转换超时（毫秒，可选，不超过全局 timeoutMs 配置）',
      },
    },
    output: toolOutput(),
    async execute(args, exec) {
      try {
        const settings = readSettings()
        const input = args && typeof args === 'object' ? args : {}
        const specResult = resolveExportSpec({
          outputPath: input.outputPath,
          format: input.format,
          pdfOptions: input.pdfOptions,
          inputPath: input.inputPath,
        })
        if (!specResult.ok) return `lo26_export 失败：${specResult.error}`

        let timeoutMs = settings.timeoutMs
        if (input.timeoutMs !== undefined) {
          const requested = Number(input.timeoutMs)
          if (!Number.isFinite(requested) || requested <= 0) {
            return 'lo26_export 失败：timeoutMs 必须为正数（毫秒）'
          }
          timeoutMs = Math.min(Math.round(requested), settings.timeoutMs)
        }

        const workspaceRoot = await resolveWorkspaceRoot(ctx, exec)
        const cwd = (() => {
          try {
            return typeof exec?.cwd === 'string' && exec.cwd !== '' ? exec.cwd : process.cwd()
          } catch {
            return process.cwd()
          }
        })()
        const pathCheck = validateExportPaths({
          inputPath: input.inputPath,
          outputPath: input.outputPath,
          format: specResult.format,
          settings,
          workspaceRoot,
          cwd,
        })
        if (!pathCheck.ok) return `lo26_export 失败：${pathCheck.error}`

        const availability = await probe.probe({ refresh: false })
        if (!availability.available) return `lo26_export 不可用：${availability.reason}`

        const outcome = await runner.convert({
          sofficePath: settings.sofficePath,
          version: availability.version,
          inputPath: pathCheck.inputPath,
          outputPath: pathCheck.outputPath,
          format: specResult.format,
          spec: specResult.spec,
          timeoutMs,
          maxConcurrency: settings.maxConcurrency,
          profileRoot: settings.profileRoot,
          maxOutputBytes: settings.maxOutputBytes,
          maxInputBytes: settings.maxInputBytes,
        })
        if (!outcome.ok) return `lo26_export 失败：${outcome.error}`
        return [
          `导出成功：${outcome.outputPath}`,
          `输入：${outcome.inputPath}`,
          `format：${outcome.format}`,
          `bytes：${outcome.bytes}`,
          `durationMs：${outcome.durationMs}`,
          `version：${outcome.version || '未知'}`,
        ].join('\n')
      } catch (error) {
        return `lo26_export 失败：${error?.message || String(error)}`
      }
    },
  })

  const unoTool = defineTool({
    name: 'lo26_uno',
    description:
      '【警告：UNO 脚本等同容器内代码执行，仅运行可信脚本】在独立安装的 LibreOffice 26 上执行 Python/UNO 自动化脚本（script 内联或 scriptPath 工作区 .py 二选一）：可新建/编辑 Writer/Calc/Impress/Draw 文档、读写单元格与公式、表格、PDF 导出滤镜、元数据等 LibreOffice 全能力。插件托管：仅 127.0.0.1 随机端口或 pipe 连接、独立临时 profile、超时强杀进程组、输出截断与临时目录清理；脚本经环境变量 LO26_UNO_ENDPOINT/LO26_ARGS/LO26_ARGS_FILE/LO26_WORKSPACE/LO26_TMPDIR/LO26_PROFILE/LO26_SOFFICE 取连接与参数。返回 JSON：ok/exitCode/durationMs/timedOut/stdout/stderr/truncated/endpointMode。',
    parameters: {
      script: {
        type: 'string',
        description: '内联 Python/UNO 源码（UTF-8，≤ unoMaxScriptBytes；与 scriptPath 二选一）',
      },
      scriptPath: {
        type: 'string',
        description: '工作区内 .py 脚本路径（相对工作区根或根内绝对路径；与 script 二选一）',
      },
      args: {
        type: 'object',
        additionalProperties: true,
        description: '注入脚本的 JSON 对象参数（经 LO26_ARGS/LO26_ARGS_FILE 传递，不拼命令行；序列化 ≤16KiB）',
      },
      timeoutMs: {
        type: 'number',
        description: '单次 UNO 执行总超时（毫秒，可选，不超过 unoTimeoutMs 配置）',
      },
    },
    output: toolOutput(),
    async execute(args, exec) {
      try {
        const settings = readSettings()
        const input = args && typeof args === 'object' ? args : {}
        const workspaceRoot = await resolveWorkspaceRoot(ctx, exec)
        const cwd = (() => {
          try {
            return typeof exec?.cwd === 'string' && exec.cwd !== '' ? exec.cwd : process.cwd()
          } catch {
            return process.cwd()
          }
        })()
        const result = await unoRunner.execute({
          input,
          settings,
          workspaceRoot,
          cwd,
          semaphore: runner.semaphore,
        })
        return JSON.stringify(result)
      } catch (error) {
        return JSON.stringify({ ok: false, reason: `lo26_uno 失败：${error?.message || String(error)}`, timedOut: false })
      }
    },
  })

  const docInfoTool = defineTool({
    name: 'lo26_doc_info',
    description:
      '经 UNO 只读打开工作区内的文档（docx/xlsx/pptx/odt/ods/odp/pdf 等），返回类型、文档属性（标题/作者/主题/关键词/创建与修改时间）、页数/工作表/幻灯片数与文本预览（JSON）。只读不保存；比 lo26_uno 更适合取元数据。',
    parameters: {
      inputPath: {
        type: 'string',
        required: true,
        description: '输入文件路径（须位于会话工作区内，规则同 lo26_export）',
      },
      includeText: {
        type: 'boolean',
        description: '是否包含文本预览（默认 true）',
      },
      maxTextChars: {
        type: 'number',
        description: '文本预览最大字符数（0–4000，默认 300；0 关闭预览）',
      },
      timeoutMs: {
        type: 'number',
        description: '单次调用超时（毫秒，可选，不超过 unoTimeoutMs 配置）',
      },
    },
    output: toolOutput(),
    async execute(args, exec) {
      try {
        const settings = readSettings()
        const input = args && typeof args === 'object' ? args : {}
        const workspaceRoot = await resolveWorkspaceRoot(ctx, exec)
        const cwd = (() => {
          try {
            return typeof exec?.cwd === 'string' && exec.cwd !== '' ? exec.cwd : process.cwd()
          } catch {
            return process.cwd()
          }
        })()
        const pathCheck = validateUnoInputPath({
          inputPath: input.inputPath,
          settings,
          workspaceRoot,
          cwd,
        })
        if (!pathCheck.ok) return `lo26_doc_info 失败：${pathCheck.error}`
        let maxTextChars = 300
        if (input.maxTextChars !== undefined) {
          const n = Number(input.maxTextChars)
          if (!Number.isFinite(n) || n < 0 || n > 4000) return 'lo26_doc_info 失败：maxTextChars 须为 0–4000'
          maxTextChars = Math.round(n)
        }
        const result = await unoRunner.execute({
          internal: true,
          internalArgs: {
            inputPath: pathCheck.inputPath,
            includeText: input.includeText !== false,
            maxTextChars,
          },
          input: { timeoutMs: input.timeoutMs },
          settings,
          workspaceRoot,
          cwd,
          semaphore: runner.semaphore,
        })
        if (!result.ok) return JSON.stringify(result)
        let parsed = null
        try {
          parsed = JSON.parse(result.stdout)
        } catch {
          parsed = null
        }
        if (parsed === null) {
          return JSON.stringify({
            ok: false,
            reason: `lo26_doc_info 输出无法解析为 JSON（脚本退出码 ${result.exitCode}）`,
            stdoutHead: String(result.stdout || '').slice(0, 800),
            stderrTail: String(result.stderr || '').slice(-800),
          })
        }
        return JSON.stringify(parsed)
      } catch (error) {
        return JSON.stringify({ ok: false, reason: `lo26_doc_info 失败：${error?.message || String(error)}` })
      }
    },
  })

  return [probeTool, exportTool, unoTool, docInfoTool]
}

/**
 * 插件入口：apply 不抛异常（顶层 try/catch 兜底）。
 * @param {object} ctx Cordis 上下文
 * @param {object} [config] 行配置（volatile 字段可能为 Volatile<T> 包装）
 */
export function apply(ctx, config) {
  const logger = loggerOf(ctx, 'lo26')
  try {
    const caps = probeCaps(ctx)
    logger.info(`lo26 caps: ${JSON.stringify(caps)}`)
    if (!caps.tools) {
      logger.warn('lo26: tools 服务不可用，跳过工具注册')
      return
    }

    const readSettings = () => resolveSettings(config)
    const initial = readSettings()
    try {
      fs.accessSync(initial.sofficePath, fs.constants.X_OK)
    } catch {
      logger.warn(`lo26 probe: missing ${initial.sofficePath}`)
    }

    const probe = createProbe({
      getConfiguredPath: () => readSettings().sofficePath,
      getPythonConfiguredPath: () => readSettings().pythonPath,
      getProfileRoot: () => readSettings().profileRoot,
    })
    const runner = createRunner()
    const unoRunner = createUnoRunner()

    for (const definition of buildTools({ readSettings, probe, runner, unoRunner, ctx })) {
      try {
        ctx.tools.register(definition)
      } catch (error) {
        logger.warn(`lo26: 工具注册失败（${definition?.name}）：${error?.message || String(error)}`)
      }
    }

    const skills = resolveSkills(ctx)
    if (typeof skills?.registerProvider === 'function') {
      try {
        const register = () => skills.registerProvider(() => createSkillProvider({ rank: readSettings().skillRank }))
        if (typeof ctx.effect === 'function') ctx.effect(register, 'lo26: skill provider')
        else register()
      } catch (error) {
        logger.warn(`lo26: skill provider 注册失败：${error?.message || String(error)}`)
      }
    } else {
      logger.info('lo26: skills 服务不可用，跳过 skill provider（工具仍可用）')
    }
  } catch (error) {
    try {
      logger.warn(`lo26: apply 降级：${error?.message || String(error)}`)
    } catch {
      // 日志也不可用时静默降级
    }
  }
}
