/**
 * 格式白名单、PDF 滤镜选项白名单与 `--convert-to` 规格拼装（纯函数，无 IO）。
 * 所有选项经白名单校验后拼成单个 argv 字符串，禁止 shell 拼接。
 */

/** 允许的输出格式（与 lo26_probe features.formats 一致）。 */
export const FORMATS = Object.freeze([
  'pdf', 'html', 'epub', 'rtf', 'md', 'csv', 'txt', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp',
])

/** pdfOptions 白名单键与值约束（按固定顺序输出，保证确定性）。 */
export const PDF_OPTION_KEYS = Object.freeze([
  'SelectPdfVersion', 'UseTaggedPDF', 'ExportBookmarks', 'EmbedStandardFonts', 'ReduceImageResolution',
])

const BOOLEAN_PDF_KEYS = new Set(['UseTaggedPDF', 'ExportBookmarks', 'EmbedStandardFonts', 'ReduceImageResolution'])
const CALC_EXTS = new Set(['xls', 'xlsx', 'ods', 'csv'])
const IMPRESS_EXTS = new Set(['ppt', 'pptx', 'odp'])

/** 输出扩展名 → 小写格式名。 */
export function extensionOf(filePath) {
  const base = String(filePath ?? '').replace(/\\/g, '/').split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

/** 按输入类型选择 PDF 导出滤镜名。 */
export function pdfFilterForInput(inputPath) {
  const ext = extensionOf(inputPath)
  if (CALC_EXTS.has(ext)) return 'calc_pdf_Export'
  if (IMPRESS_EXTS.has(ext)) return 'impress_pdf_Export'
  return 'writer_pdf_Export'
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 校验并序列化 pdfOptions；返回 { ok, entries } 或中文错误。 */
export function normalizePdfOptions(pdfOptions) {
  if (pdfOptions === undefined || pdfOptions === null) return { ok: true, entries: [] }
  if (!isPlainObject(pdfOptions)) return { ok: false, error: 'pdfOptions 必须为对象' }
  const keys = Object.keys(pdfOptions)
  for (const key of keys) {
    if (!PDF_OPTION_KEYS.includes(key)) {
      return { ok: false, error: `不支持的 pdfOptions 键：${key}（允许：${PDF_OPTION_KEYS.join(', ')}）` }
    }
  }
  const entries = []
  for (const key of PDF_OPTION_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(pdfOptions, key)) continue
    const value = pdfOptions[key]
    if (key === 'SelectPdfVersion') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 3) {
        return { ok: false, error: 'pdfOptions.SelectPdfVersion 必须为整数 1、2 或 3（PDF/A-1b/2b/3b）' }
      }
      entries.push({ key, type: 'long', value: String(value) })
    } else if (BOOLEAN_PDF_KEYS.has(key)) {
      if (typeof value !== 'boolean') {
        return { ok: false, error: `pdfOptions.${key} 必须为布尔值` }
      }
      entries.push({ key, type: 'boolean', value: String(value) })
    }
  }
  return { ok: true, entries }
}

/**
 * 解析一次导出请求的 format 与 `--convert-to` 规格。
 * @returns {{ok:true, format:string, spec:string, filterName?:string} | {ok:false, error:string}}
 */
export function resolveExportSpec({ outputPath, format, pdfOptions, inputPath } = {}) {
  if (typeof outputPath !== 'string' || outputPath.trim() === '') {
    return { ok: false, error: 'outputPath 不能为空' }
  }
  const ext = extensionOf(outputPath)
  if (ext === '') {
    return { ok: false, error: `outputPath 缺少扩展名：${outputPath}` }
  }
  if (!FORMATS.includes(ext)) {
    return { ok: false, error: `不支持的输出格式：${ext}（支持：${FORMATS.join(', ')}）` }
  }
  let target = ext
  if (format !== undefined && format !== null && format !== '') {
    if (typeof format !== 'string') return { ok: false, error: 'format 必须为字符串' }
    target = format.trim().toLowerCase()
    if (!FORMATS.includes(target)) {
      return { ok: false, error: `不支持的输出格式：${format}（支持：${FORMATS.join(', ')}）` }
    }
    if (target !== ext) {
      return { ok: false, error: `输出文件扩展名 .${ext} 与 format=${target} 不一致` }
    }
  }
  const normalized = normalizePdfOptions(pdfOptions)
  if (!normalized.ok) return normalized
  const { entries } = normalized
  if (entries.length > 0 && target !== 'pdf') {
    return { ok: false, error: `pdfOptions 仅适用于 format=pdf（当前 format=${target}）` }
  }
  if (target !== 'pdf' || entries.length === 0) {
    return { ok: true, format: target, spec: target }
  }
  const filterName = pdfFilterForInput(inputPath)
  const parts = entries.map((e) => `"${e.key}":{"type":"${e.type}","value":"${e.value}"}`)
  const filterJson = `{${parts.join(',')}}`
  return { ok: true, format: target, spec: `pdf:${filterName}:${filterJson}`, filterName }
}
