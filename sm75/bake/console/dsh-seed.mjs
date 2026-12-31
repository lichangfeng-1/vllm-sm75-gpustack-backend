import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Out-of-the-box seeding for the SM75 local DSH plugins. The carriers live on
// the bind runtime volume, not in the image, so the console installs them into
// the DSH profile on first start.
//
// The local plugins (@local/dsh-firecrawl, @local/dsh-mineru) ship as standard
// npm tarballs (dsh-seed/plugins-pkg) and are installed through DSH's own
// plugin manager (`dsh plugin --profile web add <tgz>`), so they end up like
// any registry-installed profile plugin: a dependencies entry, a pnpm-installed
// node_modules directory, a pnpm-lock.yaml entry, and a dsh.profile.bundles
// row. Volumes seeded by older images carry them as link: symlinks into the
// workspace; those are migrated once and the old workspace copies renamed
// aside. The legacy SearXNG carrier (裁182 甲) only runs when a seed tree still
// ships it (removed in 211a7cb).
const PLUGIN = '@local/dsh-web-search-searxng';
const TOOL_UID = 1000;
const DSH_BIN = '/opt/harness/node_modules/@deepseek-ai/dsh/lib/bin.js';
const PNPM_BIN_DIR = '/opt/harness/node_modules/.bin';
const LEGACY_BACKUP_SUFFIX = '.bak-20261223-rc4';
// Q164/A45: ipsenav-browser（dsh-plugin-ipsenav-browser@0.13.0，GPL-3.0-or-later）随面板默认启用。
// 包名无 @local 前缀（npm 正本），seed 循环按 dir 名取 plugins-pkg/ipsenav-browser-0.13.0.tgz，
// dsh plugin add 时由 pnpm 联网解析 ipsenav-browser-core+3 依赖（Q96 探针 15c 实证 7.3s；纯离线
// 需 --offline＋预热 pnpm store，本层未做，见 IPSENAV-IMPL 回投）。Chromium 走镜像 ENV
// IPSENAV_CHROME=/opt/ipsenav/chromium/chrome-linux64/chrome（auto 解析链 findChrome 首选 env）。
const LOCAL_PLUGINS = [
  { name: '@local/dsh-firecrawl', dir: 'dsh-firecrawl' },
  { name: '@local/dsh-mineru', dir: 'dsh-mineru' },
  { name: '@local/dsh-lo26', dir: 'dsh-lo26' },
  { name: '@local/dsh-gsd', dir: 'dsh-gsd' },
  { name: 'dsh-plugin-ipsenav-browser', dir: 'ipsenav-browser' },
  // Q88/D5：三插件汇总（设计 §3.0/§5.2）——PPT Master / SM75 调试手册 / 中文优先。
  { name: '@local/dsh-ppt-master', dir: 'dsh-ppt-master' },
  { name: '@local/dsh-sm75-debug', dir: 'dsh-sm75-debug' },
  { name: '@local/dsh-zh-first', dir: 'dsh-zh-first' },
];
// v54：SM75_DISABLE_BROWSER=1 时不安装 ipsenav-browser（其余 7 枚照旧）；
// 已安装 profile 在 cordis.patch.yml 幂等写 `- id: ipsenav-browser` / `disabled: true`。
export const IPSENAV_PLUGIN_NAME = 'dsh-plugin-ipsenav-browser';
export const IPSENAV_BROWSER_ROW_ID = 'ipsenav-browser';
export const BROWSER_DISABLE_ENV = 'SM75_DISABLE_BROWSER';
export const BROWSER_DISABLE_BLOCK = '- id: ipsenav-browser\n  disabled: true\n';
const PLUGIN_MARKET_BUNDLE = '@deepseek-ai/dsh-experimental-plugin-market-bundle';
const DEFAULT_PLUGIN_INDEXES = ['https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json'];
const DEFAULT_PLUGIN_INDEX_FETCH_TIMEOUT_MS = 60000;
const PLUGIN_INDEX_URL_RE = /^https?:\/\/[^\s#]+$/;
const PLUGIN_MARKET_ENTRY_RE =
  /(?:^|\n)[ \t]*(?:-[ \t]+)?id:[ \t]*(?:'plugin-market'|"plugin-market"|plugin-market)[ \t]*(?:#.*)?(?=\r?\n|$)/;
// Q95: DSH default settings for new and existing profile volumes.
const DEFAULT_BUNDLES = [
  '@deepseek-ai/dsh-experimental-auto-review',
  '@deepseek-ai/dsh-experimental-plugin-market-bundle',
  '@deepseek-ai/dsh-experimental-inspector-profile',
  '@deepseek-ai/dsh-client-ui-connectors',
  '@deepseek-ai/dsh-timeline',
  '@deepseek-ai/dsh-experimental-terminal-bundle',
  '@deepseek-ai/dsh-experimental-voice-input-bundle',
  '@deepseek-ai/dsh-read-aloud-bundle',
  '@deepseek-ai/dsh-experimental-forge-bundle',
];
const DEFAULT_PATCH_BLOCKS = [
  { id: 'subagent', block: '- id: subagent\n  config:\n    maxActiveSubagents: 3\n' },
  { id: 'ui-sidebar-documentpreview', block: '- id: ui-sidebar-documentpreview\n  config:\n    newFilePreview: true\n' },
];
const DEFAULTS_MARKER = '.sm75-defaults-v1';
const DEFAULTS_VERSION = 1;
// PPT Master Python 解释器默认预置。仅当 profile patch 无 ppt-master 条目、
// 且标记 .sm75-ppt-python-v1 不存在时写入；默认路径存在才写；不覆盖用户既有行；
// 用户删除该行后标记仍在 → 不再自动回填（可回退）；删除标记可重新启用默认预置。
export const PPT_MASTER_ROW_ID = 'ppt-master';
export const PPT_MASTER_PYTHON_MARKER = '.sm75-ppt-python-v1';
export const DEFAULT_PPT_MASTER_PYTHON = '/opt/sm75-workbench/dsh-runtime/venv/bin/python3';

export function resolvePptMasterPython(env = process.env, existsSyncImpl = fs.existsSync) {
  const raw = typeof env?.SM75_PPT_MASTER_PYTHON === 'string' ? env.SM75_PPT_MASTER_PYTHON.trim() : '';
  if (raw.toLowerCase() === 'off') return '';
  const candidate = raw || DEFAULT_PPT_MASTER_PYTHON;
  try {
    return existsSyncImpl(candidate) ? candidate : '';
  } catch {
    return '';
  }
}

export function pptMasterPatchBlock(python) {
  return `- id: ${PPT_MASTER_ROW_ID}\n  config:\n    python: ${yamlDoubleQuoted(python)}\n`;
}

// ---- 既有 ppt-master 行的最小化补全（空/缺省 python → 默认解释器；异常形状跳过 warning）----

function splitTextLines(text) {
  const lines = [];
  let i = 0;
  while (i < text.length) {
    const nl = text.indexOf('\n', i);
    if (nl === -1) {
      lines.push({ text: text.slice(i), eol: '' });
      break;
    }
    let end = nl;
    let eol = '\n';
    if (end > i && text[end - 1] === '\r') {
      end -= 1;
      eol = '\r\n';
    }
    lines.push({ text: text.slice(i, end), eol });
    i = nl + 1;
  }
  return lines;
}

function joinTextLines(lines) {
  return lines.map((line) => line.text + line.eol).join('');
}

function lineIndent(text) {
  const m = /^[ \t]*/.exec(text);
  return m ? m[0].length : 0;
}

function lineIgnorable(text) {
  const t = text.trim();
  return t === '' || t.startsWith('#');
}

/** 解析冒号后的 YAML 标量（只接受最小安全子集：带引号/裸标量/空/null；锚点/flow/块标量等判异常）。 */
function yamlScalarState(raw) {
  let s = 0;
  while (s < raw.length && (raw[s] === ' ' || raw[s] === '\t')) s += 1;
  if (s >= raw.length) return { empty: true, tokenStart: s, tokenEnd: s, commentAt: null };
  const ch = raw[s];
  if (ch === '#') return { empty: true, tokenStart: s, tokenEnd: s, commentAt: s };
  if ('&*!|>[]{}'.includes(ch)) return { invalid: true };
  if (ch === '"' || ch === "'") {
    const q = ch;
    let i = s + 1;
    let closed = -1;
    while (i < raw.length) {
      if (q === '"' && raw[i] === '\\' && i + 1 < raw.length) {
        i += 2;
        continue;
      }
      if (raw[i] === q) {
        if (q === "'" && raw[i + 1] === "'") {
          i += 2;
          continue;
        }
        closed = i;
        break;
      }
      i += 1;
    }
    if (closed < 0) return { invalid: true };
    const inner = raw.slice(s + 1, closed);
    let t = closed + 1;
    while (t < raw.length && (raw[t] === ' ' || raw[t] === '\t')) t += 1;
    if (t < raw.length && raw[t] !== '#') return { invalid: true };
    return { empty: inner === '', tokenStart: s, tokenEnd: closed + 1, commentAt: t < raw.length ? t : null };
  }
  let t = s;
  while (t < raw.length && raw[t] !== '#' && raw[t] !== ' ' && raw[t] !== '\t') t += 1;
  const token = raw.slice(s, t);
  let u = t;
  while (u < raw.length && (raw[u] === ' ' || raw[u] === '\t')) u += 1;
  if (u < raw.length && raw[u] !== '#') return { invalid: true };
  if (token === '' || token === '~' || token.toLowerCase() === 'null') {
    return { empty: true, tokenStart: s, tokenEnd: t, commentAt: t < raw.length ? raw.indexOf('#', t) : null };
  }
  return { empty: false, tokenStart: s, tokenEnd: t };
}

/** 把冒号后的空标量替换为 python 路径（保留前后空白/注释字节）。 */
function replaceEmptyYamlScalar(raw, python) {
  const st = yamlScalarState(raw);
  if (st.invalid) return { invalid: true };
  if (!st.empty) return { existing: true };
  const quoted = yamlDoubleQuoted(python);
  if (st.tokenEnd > st.tokenStart) {
    return { ok: true, value: raw.slice(0, st.tokenStart) + quoted + raw.slice(st.tokenEnd) };
  }
  let prefix = raw.slice(0, st.tokenStart);
  let rest = raw.slice(st.tokenEnd);
  if (prefix === '') prefix = ' ';
  if (rest.startsWith('#')) rest = ' ' + rest;
  return { ok: true, value: prefix + quoted + rest };
}

/** 按顶层 `- id:` 行切出 ppt-master 块（块止于下一个顶层 `- ` 行或文件尾）。 */
function findPptMasterBlocks(lines, rowId) {
  const re = new RegExp(`^-\\s+id:\\s*(['"]?)${rowId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1\\s*(?:#.*)?$`);
  const starts = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (re.test(lines[i].text)) starts.push(i);
  }
  return starts.map((start) => {
    let end = lines.length;
    for (let j = start + 1; j < lines.length; j += 1) {
      if (/^-(?:\s|$)/.test(lines[j].text)) {
        end = j;
        break;
      }
    }
    return { start, end };
  });
}

/** 解析 flow mapping 内部（扁平标量键：值；嵌套/锚点/别名/多行均判异常）。 */
function parseFlowMap(inner) {
  const entries = [];
  let segStart = 0;
  let quote = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if ('{}[]&*!|>'.includes(ch)) return { invalid: true };
    if (ch === ',') {
      entries.push({ start: segStart, end: i, text: inner.slice(segStart, i) });
      segStart = i + 1;
    }
  }
  if (quote) return { invalid: true };
  entries.push({ start: segStart, end: inner.length, text: inner.slice(segStart) });
  const parsed = [];
  const seen = new Set();
  for (const ent of entries) {
    if (ent.text.trim() === '') continue;
    let colon = -1;
    let q = null;
    for (let i = 0; i < ent.text.length; i += 1) {
      const ch = ent.text[i];
      if (q) {
        if (q === '"' && ch === '\\') i += 1;
        else if (ch === q) q = null;
        continue;
      }
      if (ch === '"' || ch === "'") q = ch;
      else if (ch === ':' && colon < 0) {
        colon = i;
        break;
      }
    }
    if (colon < 0) return { invalid: true };
    const rawKey = ent.text.slice(0, colon);
    const key = rawKey.trim();
    if (!/^[A-Za-z0-9_.-]+$/.test(key) || seen.has(key)) return { invalid: true };
    seen.add(key);
    const rawValue = ent.text.slice(colon + 1);
    const st = yamlScalarState(rawValue);
    if (st.invalid) return { invalid: true };
    parsed.push({
      key,
      empty: st.empty,
      tokenStart: ent.start + colon + 1 + st.tokenStart,
      tokenEnd: ent.start + colon + 1 + st.tokenEnd,
    });
  }
  return { entries: parsed };
}

function analyzePptMasterPatch(current, rowId) {
  const lines = splitTextLines(current);
  const blocks = findPptMasterBlocks(lines, rowId);
  if (blocks.length > 1) return { status: 'invalid', warning: `发现 ${blocks.length} 个顶层 ppt-master 条目，无法安全判定，跳过` };
  if (blocks.length === 0) {
    if (hasPatchEntry(current, rowId)) return { status: 'invalid', warning: '存在 ppt-master 标识但无法定位顶层条目（异常形状），跳过' };
    return { status: 'none' };
  }
  const { start, end } = blocks[0];
  const blockLines = lines.slice(start, end);
  const childLines = blockLines.slice(1).filter((line) => !lineIgnorable(line.text));
  if (childLines.length === 0) return { status: 'invalid', warning: 'ppt-master 条目为空块，跳过' };
  const directIndent = Math.min(...childLines.map((line) => lineIndent(line.text)));
  if (directIndent === 0) return { status: 'invalid', warning: 'ppt-master 条目缺少缩进子键，跳过' };
  const configIdx = [];
  for (let i = start + 1; i < end; i += 1) {
    if (lineIndent(lines[i].text) !== directIndent) continue;
    if (/^config\s*:/.test(lines[i].text.trimStart())) configIdx.push(i);
  }
  if (configIdx.length !== 1) {
    return { status: 'invalid', warning: configIdx.length === 0 ? 'ppt-master 条目缺少 config 键，跳过' : 'ppt-master 条目出现多个 config 键，跳过' };
  }
  const ci = configIdx[0];
  const cm = /^(\s*config\s*:\s*)(.*)$/.exec(lines[ci].text);
  if (!cm) return { status: 'invalid', warning: '无法解析 ppt-master config 行，跳过' };
  const afterConfig = cm[2];
  const trimmedAfter = afterConfig.trimStart();
  const eol = lines[ci].eol || '\n';
  const quote = (python) => yamlDoubleQuoted(python);

  // flow 风格 config: { python: "", ... }（生产同形；只做标量替换/插入，保留其它字节）
  if (trimmedAfter.startsWith('{')) {
    const openIdx = afterConfig.indexOf('{');
    let quoteState = null;
    let closeIdx = -1;
    for (let i = openIdx + 1; i < afterConfig.length; i += 1) {
      const ch = afterConfig[i];
      if (quoteState) {
        if (quoteState === '"' && ch === '\\') i += 1;
        else if (ch === quoteState) quoteState = null;
        continue;
      }
      if (ch === '"' || ch === "'") quoteState = ch;
      else if (ch === '{') return { status: 'invalid', warning: 'ppt-master config 含嵌套 flow mapping，跳过' };
      else if (ch === '}') {
        closeIdx = i;
        break;
      }
    }
    if (closeIdx < 0) return { status: 'invalid', warning: 'ppt-master config flow mapping 未在同一行闭合（可能多行/异常），跳过' };
    const trail = afterConfig.slice(closeIdx + 1);
    if (trail.trim() !== '' && !trail.trimStart().startsWith('#')) return { status: 'invalid', warning: 'ppt-master config flow mapping 后存在异常内容，跳过' };
    const inner = afterConfig.slice(openIdx + 1, closeIdx);
    const parsed = parseFlowMap(inner);
    if (parsed.invalid) return { status: 'invalid', warning: 'ppt-master config flow mapping 含异常结构（锚点/别名/嵌套/重复键等），跳过' };
    const pythonEntry = parsed.entries.filter((e) => e.key === 'python');
    if (pythonEntry.length > 1) return { status: 'invalid', warning: 'ppt-master config 出现多个 python 键，跳过' };
    if (pythonEntry.length === 1 && !pythonEntry[0].empty) return { status: 'existing' };
    const build = (python) => {
      const q = quote(python);
      let newInner;
      if (pythonEntry.length === 1) {
        const e = pythonEntry[0];
        newInner = inner.slice(0, e.tokenStart) + q + inner.slice(e.tokenEnd);
      } else if (inner.trim() === '') {
        newInner = ` python: ${q} `;
      } else {
        newInner = `python: ${q},` + (/^[ \t]/.test(inner) ? '' : ' ') + inner;
      }
      const newAfter = afterConfig.slice(0, openIdx + 1) + newInner + afterConfig.slice(closeIdx);
      const newLines = lines.map((line, idx) => (idx === ci ? { ...line, text: cm[1] + newAfter } : line));
      return joinTextLines(newLines);
    };
    return { status: 'empty', build };
  }

  // 非 flow：config: 后面必须为空或注释
  if (trimmedAfter !== '' && !trimmedAfter.startsWith('#')) {
    return { status: 'invalid', warning: 'ppt-master config 为非块/非 flow 标量形状（锚点/别名等），跳过' };
  }
  // block 风格：收集 config 子块（缩进 > directIndent 的连续行）
  let subEnd = ci + 1;
  while (subEnd < end) {
    const t = lines[subEnd].text;
    if (!lineIgnorable(t) && lineIndent(t) <= directIndent) break;
    subEnd += 1;
  }
  const subNonEmpty = [];
  for (let i = ci + 1; i < subEnd; i += 1) {
    if (!lineIgnorable(lines[i].text)) subNonEmpty.push(i);
  }
  const childIndent = subNonEmpty.length ? Math.min(...subNonEmpty.map((i) => lineIndent(lines[i].text))) : directIndent + 2;
  const pythonIdx = [];
  for (const i of subNonEmpty) {
    if (lineIndent(lines[i].text) !== childIndent) continue;
    if (/^python\s*:/.test(lines[i].text.trimStart())) pythonIdx.push(i);
  }
  if (pythonIdx.length > 1) return { status: 'invalid', warning: 'ppt-master config 出现多个 python 键，跳过' };
  if (pythonIdx.length === 1) {
    const pi = pythonIdx[0];
    const pm = /^(\s*python\s*:)(.*)$/.exec(lines[pi].text);
    if (!pm) return { status: 'invalid', warning: '无法解析 ppt-master 的 python 行，跳过' };
    const st = yamlScalarState(pm[2]);
    if (st.invalid) return { status: 'invalid', warning: 'ppt-master 的 python 值形状异常（锚点/flow/块标量等），跳过' };
    if (!st.empty) return { status: 'existing' };
    const build = (python) => {
      const r = replaceEmptyYamlScalar(pm[2], python);
      if (!r.ok) return null;
      const newLines = lines.map((line, idx) => (idx === pi ? { ...line, text: pm[1] + r.value } : line));
      return joinTextLines(newLines);
    };
    return { status: 'empty', build };
  }
  // 无 python 键：在 config: 行后按子键缩进插入一行
  const build = (python) => {
    const newLines = lines.map((line) => ({ ...line }));
    const indent = ' '.repeat(childIndent);
    const lineEol = newLines[ci].eol || '\n';
    if (newLines[ci].eol === '') newLines[ci].eol = '\n';
    newLines.splice(ci + 1, 0, { text: `${indent}python: ${quote(python)}`, eol: ci + 2 < end || lineEol === '\r\n' ? lineEol : lineEol });
    return joinTextLines(newLines);
  };
  return { status: 'empty', build };
}

export function seedPptMasterPython({ home, writeFile, env = process.env, existsSyncImpl = fs.existsSync }) {
  const profileDir = path.join(home, 'profiles', 'web');
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const markerFile = path.join(profileDir, PPT_MASTER_PYTHON_MARKER);
  const result = { seeded: false, skipped: false, python: null, reason: '', markerWritten: false, warnings: [] };
  const warn = (message) => {
    result.warnings.push(message);
    console.error('[sm75-seed] ' + message);
  };
  const writeMarker = (python) => {
    try {
      writeFile(markerFile, JSON.stringify({ version: 1, row: PPT_MASTER_ROW_ID, python }, null, 2) + '\n');
      result.markerWritten = true;
    } catch (error) {
      warn('PPT Master 默认解释器标记写入失败：' + (error?.message || String(error)));
    }
  };
  try {
    if (existsSyncImpl(markerFile)) {
      result.skipped = true;
      result.reason = 'marker';
      return result;
    }
    const current = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, 'utf8') : '';
    const analyzed = analyzePptMasterPatch(current, PPT_MASTER_ROW_ID);
    if (analyzed.status === 'invalid') {
      result.skipped = true;
      result.reason = 'unsupported-shape';
      warn(`PPT Master 既有行形状异常（保持文件不变）：${analyzed.warning}`);
      return result;
    }
    if (analyzed.status === 'existing') {
      result.skipped = true;
      result.reason = 'existing-entry';
      return result;
    }
    const python = resolvePptMasterPython(env, existsSyncImpl);
    if (!python) {
      result.skipped = true;
      result.reason = 'no-default-interpreter';
      return result;
    }
    if (analyzed.status === 'empty') {
      const next = analyzed.build(python);
      if (typeof next !== 'string') {
        result.skipped = true;
        result.reason = 'unsupported-shape';
        warn('PPT Master 既有空 python 行无法安全替换（保持文件不变）');
        return result;
      }
      writeFile(patchFile, next);
      result.python = python;
      result.reason = 'filled-empty';
      writeMarker(python);
      result.seeded = true;
      return result;
    }
    // 无 ppt-master 行：原逻辑追加 block＋marker
    writeFile(patchFile, insertPatchBlock(current, pptMasterPatchBlock(python)));
    result.python = python;
    writeMarker(python);
    result.seeded = true;
  } catch (error) {
    warn('PPT Master 默认解释器预置失败：' + (error?.message || String(error)));
  }
  return result;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// v54：SM75_DISABLE_BROWSER=1 的兼容策略——仅当 profile 已安装/登记 ipsenav-browser 时写禁用 patch；
// 未安装 profile 只跳过安装、不写未知 id 的 disabled 条目（避免 DSH 启动告警）；已有用户条目逐字节保留不重复追加。
export function seedBrowserDisabled({ home, writeFile }) {
  const profileDir = path.join(home, 'profiles', 'web');
  const pkgFile = path.join(profileDir, 'package.json');
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const result = { seeded: false, skipped: false, reason: '', patchWritten: false, warnings: [] };
  const warn = (message) => {
    result.warnings.push(message);
    console.error('[sm75-seed] ' + message);
  };
  try {
    const pkg = readJson(pkgFile);
    const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : [];
    const st = lstatOrNull(pluginDir(profileDir, IPSENAV_PLUGIN_NAME));
    const installed =
      typeof pkg?.dependencies?.[IPSENAV_PLUGIN_NAME] === 'string' ||
      bundles.includes(IPSENAV_PLUGIN_NAME) ||
      !!(st && st.isDirectory());
    if (!installed) {
      result.skipped = true;
      result.reason = 'not-installed';
      return result;
    }
    const current = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, 'utf8') : '';
    if (hasPatchEntry(current, IPSENAV_BROWSER_ROW_ID)) {
      result.skipped = true;
      result.reason = 'existing-entry';
      return result;
    }
    writeFile(patchFile, insertPatchBlock(current, BROWSER_DISABLE_BLOCK));
    result.seeded = true;
    result.reason = 'disabled';
    result.patchWritten = true;
  } catch (error) {
    result.skipped = true;
    result.reason = 'error';
    warn('ipsenav-browser 禁用条目写入失败：' + (error?.message || String(error)));
  }
  return result;
}

// Plugin-market index seeding (Q92): the Discover tab only lists indexes the
// user configured on the `plugin-market` row. profiles are user-owned, so this
// only fills gaps: bundle row absent -> append; patch has no `plugin-market`
// entry -> append the default block. Anything already present stays byte-for-byte.
export function resolvePluginMarketConfig(env = process.env) {
  const raw = typeof env.SM75_PLUGIN_INDEXES === 'string' ? env.SM75_PLUGIN_INDEXES : '';
  const filtered = raw
    .split(',')
    .map((value) => value.trim())
    .filter((value) => PLUGIN_INDEX_URL_RE.test(value));
  const indexes = filtered.length > 0 ? [...new Set(filtered)] : [...DEFAULT_PLUGIN_INDEXES];
  const rawTimeout = typeof env.SM75_PLUGIN_INDEX_FETCH_TIMEOUT_MS === 'string'
    ? env.SM75_PLUGIN_INDEX_FETCH_TIMEOUT_MS.trim()
    : '';
  const timeout = /^\d+$/.test(rawTimeout) ? Number(rawTimeout) : NaN;
  const fetchTimeoutMs = Number.isSafeInteger(timeout) && timeout >= 1
    ? timeout
    : DEFAULT_PLUGIN_INDEX_FETCH_TIMEOUT_MS;
  return { indexes, fetchTimeoutMs };
}

function yamlDoubleQuoted(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function pluginMarketBlock({ indexes, fetchTimeoutMs }) {
  const lines = ['- id: plugin-market', '  config:', '    indexes:'];
  for (const url of indexes) lines.push('      - ' + yamlDoubleQuoted(url));
  lines.push('    fetchTimeoutMs: ' + fetchTimeoutMs);
  return lines.join('\n') + '\n';
}

export function hasPluginMarketEntry(text) {
  return PLUGIN_MARKET_ENTRY_RE.test(String(text ?? ''));
}

export function hasPatchEntry(text, id) {
  const escaped = String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `(?:^|\\n)[ \\t]*(?:-[ \\t]+)?id:[ \\t]*(?:'${escaped}'|"${escaped}"|${escaped})[ \\t]*(?:#.*)?(?=\\r?\\n|$)`,
  );
  return re.test(String(text ?? ''));
}

export function insertPatchBlock(text, block) {
  const source = String(text ?? '');
  const empty = /^[ \t]*\[\][ \t]*(?:#.*)?$/m.exec(source);
  if (empty) {
    const before = source.slice(0, empty.index);
    const after = source.slice(empty.index + empty[0].length).replace(/^\r?\n/, '');
    return before + block + after;
  }
  if (source === '') return block;
  return (source.endsWith('\n') ? source : source + '\n') + block;
}

export function insertPluginMarketBlock(text, block) {
  return insertPatchBlock(text, block);
}

export function seedPluginMarket({ home, writeFile, env = process.env }) {
  const profileDir = path.join(home, 'profiles', 'web');
  const pkgFile = path.join(profileDir, 'package.json');
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const { indexes, fetchTimeoutMs } = resolvePluginMarketConfig(env);
  const result = { seeded: false, bundlesAdded: [], patchUpdated: false, indexes, fetchTimeoutMs, warnings: [] };
  const warn = (message) => {
    result.warnings.push(message);
    console.error('[sm75-seed] ' + message);
  };

  try {
    const pkg = readJson(pkgFile);
    if (!pkg) {
      warn('profile package.json 缺失或不可读，跳过 plugin-market bundle 预置');
    } else {
      pkg.dsh ||= {};
      pkg.dsh.profile ||= {};
      const bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : [];
      if (!bundles.includes(PLUGIN_MARKET_BUNDLE)) {
        bundles.push(PLUGIN_MARKET_BUNDLE);
        pkg.dsh.profile.bundles = bundles;
        writeFile(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
        result.bundlesAdded.push(PLUGIN_MARKET_BUNDLE);
        result.seeded = true;
      }
    }
  } catch (error) {
    warn('plugin-market bundle 预置失败：' + (error?.message || String(error)));
  }

  try {
    const current = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, 'utf8') : '';
    if (!hasPluginMarketEntry(current)) {
      const next = insertPluginMarketBlock(current, pluginMarketBlock({ indexes, fetchTimeoutMs }));
      writeFile(patchFile, next);
      result.patchUpdated = true;
      result.seeded = true;
    }
  } catch (error) {
    warn('plugin-market 索引源写入失败：' + (error?.message || String(error)));
  }

  return result;
}

// DSH default settings (Q95): enable the 9 main-list experimental bundles, cap
// subagent concurrency at 3 and turn on the new file preview. Applied once per
// profile volume; the marker makes later users edits (UI toggles, manual patch
// changes) authoritative, so missing defaults are not re-added afterwards.
export function seedDshDefaults({ home, writeFile, env = process.env }) {
  const profileDir = path.join(home, 'profiles', 'web');
  const pkgFile = path.join(profileDir, 'package.json');
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const markerFile = path.join(profileDir, DEFAULTS_MARKER);
  const result = {
    seeded: false,
    skipped: false,
    bundlesAdded: [],
    patchAdded: [],
    markerWritten: false,
    warnings: [],
  };
  const warn = (message) => {
    result.warnings.push(message);
    console.error('[sm75-seed] ' + message);
  };

  try {
    if (fs.existsSync(markerFile)) {
      result.skipped = true;
      return result;
    }
  } catch (error) {
    warn('DSH 默认项标记检查失败：' + (error?.message || String(error)));
    return result;
  }

  let ok = true;

  try {
    const pkg = readJson(pkgFile);
    if (!pkg) {
      warn('profile package.json 缺失或不可读，跳过 DSH 默认 bundle 预置');
      ok = false;
    } else {
      pkg.dsh ||= {};
      pkg.dsh.profile ||= {};
      const bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : [];
      const added = DEFAULT_BUNDLES.filter((name) => !bundles.includes(name));
      if (added.length > 0) {
        bundles.push(...added);
        pkg.dsh.profile.bundles = bundles;
        writeFile(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
        result.bundlesAdded.push(...added);
        result.seeded = true;
      }
    }
  } catch (error) {
    ok = false;
    warn('DSH 默认 bundle 预置失败：' + (error?.message || String(error)));
  }

  try {
    const current = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, 'utf8') : '';
    let next = current;
    const added = [];
    for (const entry of DEFAULT_PATCH_BLOCKS) {
      if (hasPatchEntry(next, entry.id)) continue;
      next = insertPatchBlock(next, entry.block);
      added.push(entry.id);
    }
    if (added.length > 0) {
      writeFile(patchFile, next);
      result.patchAdded.push(...added);
      result.seeded = true;
    }
  } catch (error) {
    ok = false;
    warn('DSH 默认配置项写入失败：' + (error?.message || String(error)));
  }

  if (ok) {
    try {
      const marker = {
        version: DEFAULTS_VERSION,
        bundles: DEFAULT_BUNDLES,
        patch: DEFAULT_PATCH_BLOCKS.map((entry) => entry.id),
      };
      writeFile(markerFile, JSON.stringify(marker, null, 2) + '\n');
      result.markerWritten = true;
      result.seeded = true;
    } catch (error) {
      warn('DSH 默认项迁移标记写入失败：' + (error?.message || String(error)));
    }
  }

  return result;
}

// pnpm lives under /opt/harness/node_modules/.bin in the panel image but is not
// on the default PATH; dsh plugin add and pnpm install both spawn pnpm, so
// prepend that dir to PATH (skip if already the leading entry).
export function withPnpmPath(env = process.env) {
  const current = String(env.PATH || '');
  const prefix = PNPM_BIN_DIR + path.delimiter;
  if (current === PNPM_BIN_DIR || current.startsWith(prefix)) return { ...env, PATH: current };
  return { ...env, PATH: current ? prefix + current : PNPM_BIN_DIR };
}

function lstatOrNull(file) {
  try { return fs.lstatSync(file); } catch { return null; }
}

function copyTreeNoClobber(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name), to = path.join(target, entry.name);
    if (entry.isDirectory()) copyTreeNoClobber(from, to);
    else if (entry.isFile()) {
      if (!fs.existsSync(to)) fs.copyFileSync(from, to);
      fs.chownSync(to, TOOL_UID, TOOL_UID);
    }
  }
  fs.chownSync(target, TOOL_UID, TOOL_UID);
}

function pluginDir(profileDir, name) {
  return path.join(profileDir, 'node_modules', ...name.split('/'));
}

function lockHasPlugin(profileDir, name) {
  try {
    return fs.readFileSync(path.join(profileDir, 'pnpm-lock.yaml'), 'utf8').includes(name);
  } catch {
    return false;
  }
}

function standardProblem(profileDir, pkg, plugin, expected) {
  const spec = pkg?.dependencies?.[plugin.name];
  if (typeof spec !== 'string' || spec === '') return 'dependencies 缺失';
  if (spec.startsWith('link:')) return 'dependencies 仍为 link:' + spec.slice(5);
  const installedDir = pluginDir(profileDir, plugin.name);
  const st = lstatOrNull(installedDir);
  if (!st) return 'node_modules 缺失';
  if (st.isSymbolicLink() || !st.isDirectory()) return 'node_modules 不是实体目录';
  const installed = readJson(path.join(installedDir, 'package.json'));
  if (!installed) return '已安装 package.json 不可读';
  if (installed.version !== expected.version) return `版本不一致（装 ${installed.version}，seed ${expected.version}）`;
  const wantEngines = expected.engines?.dsh;
  if (wantEngines !== undefined && installed.engines?.dsh !== wantEngines)
    return `engines.dsh 不一致（装 ${installed.engines?.dsh}，seed ${wantEngines}）`;
  const wantPeer = expected.peerDependencies?.['@deepseek-ai/dsh-tools'];
  if (wantPeer !== undefined && installed.peerDependencies?.['@deepseek-ai/dsh-tools'] !== wantPeer)
    return `peer @deepseek-ai/dsh-tools 不一致（装 ${installed.peerDependencies?.['@deepseek-ai/dsh-tools']}，seed ${wantPeer}）`;
  const bundles = pkg?.dsh?.profile?.bundles;
  if (!Array.isArray(bundles) || !bundles.includes(plugin.name)) return 'dsh.profile.bundles 未含该名';
  if (!lockHasPlugin(profileDir, plugin.name)) return 'pnpm-lock.yaml 缺条目';
  return null;
}

function addPluginViaDsh({ home, work, profileDir, tgzPath }) {
  return spawnSync(process.execPath, [DSH_BIN, 'plugin', '--profile', 'web', 'add', tgzPath], {
    cwd: profileDir, encoding: 'utf8', timeout: 180000, uid: TOOL_UID, gid: TOOL_UID,
    env: withPnpmPath({ ...process.env, HOME: work, DSH_HOME: home }),
  });
}

// Q88/D5（设计 §3.3/§5.2）：把 dsh-zh-first 的 AGENTS.template.md 种到
// $DSH_HOME/AGENTS.md（dsh-agent-instructions 的 user-global 链首条）作为中文优先
// 的第二道保险。no-clobber：仅缺失时写（writeFile 同型 0600/1000 原子写）；已存在且
// 与模板逐字节相同 → skipped；不同 → 视为用户修改保留并记 kept（不覆盖）。
export function seedUserAssets({ home, seedRoot = '/opt/sm75-workbench/dsh-seed', writeFile }) {
  const result = { seeded: false, agents: 'missing-template', warnings: [] };
  const warn = (message) => {
    result.warnings.push(message);
    console.error('[sm75-seed] ' + message);
  };
  try {
    const templateFile = path.join(seedRoot, 'plugins', 'dsh-zh-first', 'AGENTS.template.md');
    const targetFile = path.join(home, 'AGENTS.md');
    if (!fs.existsSync(templateFile)) {
      warn('seed 缺少 AGENTS.template.md，跳过 AGENTS.md 预置');
      return result;
    }
    const template = fs.readFileSync(templateFile, 'utf8');
    if (fs.existsSync(targetFile)) {
      const current = fs.readFileSync(targetFile, 'utf8');
      if (current === template) {
        result.agents = 'skipped';
      } else {
        result.agents = 'kept';
        console.log('[sm75-seed] AGENTS.md exists, kept');
      }
      return result;
    }
    writeFile(targetFile, template);
    result.agents = 'written';
    result.seeded = true;
  } catch (error) {
    result.agents = 'error';
    warn('AGENTS.md 预置失败：' + (error?.message || String(error)));
  }
  return result;
}

export function seedDshPlugins({ home, work, seedRoot = '/opt/sm75-workbench/dsh-seed', writeFile, install = installProfile, runPlugin = addPluginViaDsh, env = process.env }) {
  const profileDir = path.join(home, 'profiles', 'web');
  const pkgFile = path.join(profileDir, 'package.json');
  let pkg = readJson(pkgFile);
  let changed = false;
  const installed = [];
  const skipped = [];
  const backups = [];
  const disableBrowser = String(env?.[BROWSER_DISABLE_ENV] || '') === '1';

  const searxngSeed = path.join(seedRoot, 'plugins', 'dsh-web-search-searxng');
  const hasSearxngSeed = fs.existsSync(searxngSeed);

  if (!pkg) {
    // Fresh volume: seed the web profile from the image template.
    fs.mkdirSync(profileDir, { recursive: true });
    fs.chownSync(profileDir, TOOL_UID, TOOL_UID);
    pkg = JSON.parse(fs.readFileSync(path.join(seedRoot, 'profile-web', 'package.json'), 'utf8'));
    pkg.dsh ||= {};
    pkg.dsh.profile ||= {};
    let bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : [];
    if (!hasSearxngSeed) bundles = bundles.filter((name) => name !== PLUGIN);
    pkg.dsh.profile.bundles = bundles;
    writeFile(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
    for (const name of ['cordis.yml', 'cordis.patch.yml', 'pnpm-workspace.yaml']) {
      const to = path.join(profileDir, name);
      if (!fs.existsSync(to)) writeFile(to, fs.readFileSync(path.join(seedRoot, 'profile-web', name), 'utf8'));
    }
    changed = true;
    pkg = readJson(pkgFile);
  }

  // Legacy SearXNG seeding (裁182 甲) only when the seed tree still ships it.
  const searxngRegistered = Array.isArray(pkg?.dsh?.profile?.bundles) && pkg.dsh.profile.bundles.includes(PLUGIN);
  if (hasSearxngSeed && !searxngRegistered) {
    const workspaceRoot = path.join(work, 'deepseek-harness', 'Default workspace');
    const pluginTarget = path.join(workspaceRoot, 'dsh-web-search-searxng');
    const skillTarget = path.join(workspaceRoot, '.dsh', 'skills', 'mineru-local-api');
    copyTreeNoClobber(searxngSeed, pluginTarget);
    copyTreeNoClobber(path.join(seedRoot, 'skills', 'mineru-local-api'), skillTarget);
    fs.mkdirSync(profileDir, { recursive: true });
    fs.chownSync(profileDir, TOOL_UID, TOOL_UID);
    pkg.dsh ||= {};
    pkg.dsh.profile ||= {};
    const bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : [];
    if (!bundles.includes(PLUGIN)) bundles.push(PLUGIN);
    pkg.dsh.profile.bundles = bundles;
    pkg.dependencies ||= {};
    // link: target derives from SM75_DSH_ROOT (via work), never a hardcoded container path.
    pkg.dependencies[PLUGIN] = 'link:' + pluginTarget;
    writeFile(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
    for (const name of ['cordis.yml', 'cordis.patch.yml', 'pnpm-workspace.yaml']) {
      const to = path.join(profileDir, name);
      if (!fs.existsSync(to)) writeFile(to, fs.readFileSync(path.join(seedRoot, 'profile-web', name), 'utf8'));
    }
    const result = install(profileDir, work);
    if (result.error) throw Error('pnpm 不可用：' + result.error.message);
    if (result.status !== 0)
      throw Error('pnpm install 失败：' + ((result.stderr || result.stdout || '').slice(-400) || '退出码 ' + result.status));
    changed = true;
    pkg = readJson(pkgFile);
  }

  // Local plugins: standard profile packages via the DSH plugin manager.
  for (const plugin of LOCAL_PLUGINS) {
    if (disableBrowser && plugin.dir === 'ipsenav-browser') continue;
    const expected = readJson(path.join(seedRoot, 'plugins', plugin.dir, 'package.json'));
    if (!expected) throw Error(`seed 缺少插件清单：${plugin.dir}/package.json`);
    if (standardProblem(profileDir, pkg, plugin, expected) === null) {
      skipped.push(plugin.name);
      continue;
    }
    const tgzPath = path.join(seedRoot, 'plugins-pkg', `${plugin.dir}-${expected.version}.tgz`);
    if (!fs.existsSync(tgzPath)) throw Error(`seed 缺少插件安装包：${tgzPath}`);
    const result = runPlugin({ home, work, profileDir, tgzPath });
    if (result.error) throw Error(`DSH 插件管理器不可用（${plugin.name}）：` + result.error.message);
    if (result.status !== 0)
      throw Error(`dsh plugin add ${plugin.name} 失败：` + ((result.stderr || result.stdout || '').trim().slice(-400) || '退出码 ' + result.status));
    pkg = readJson(pkgFile);
    const problem = standardProblem(profileDir, pkg, plugin, expected);
    if (problem !== null) throw Error(`标准安装断言失败（${plugin.name}）：` + problem);
    installed.push(plugin.name);
    changed = true;
  }

  // Old workspace copies: renamed aside once the profile no longer links them.
  for (const plugin of LOCAL_PLUGINS) {
    if (disableBrowser && plugin.dir === 'ipsenav-browser') continue;
    const legacy = path.join(work, plugin.dir);
    if (!lstatOrNull(legacy)) continue;
    const backup = legacy + LEGACY_BACKUP_SUFFIX;
    if (lstatOrNull(backup)) throw Error(`旧插件备份目标已存在：${backup}`);
    fs.renameSync(legacy, backup);
    backups.push(backup);
    changed = true;
  }

  // v54：SM75_DISABLE_BROWSER=1——跳过 ipsenav-browser 安装，已安装 profile 幂等写禁用 patch。
  // Isolated so a failure here never blocks startup.
  let browser;
  if (disableBrowser) {
    browser = { disableRequested: true, installSkipped: true, ...seedBrowserDisabled({ home, writeFile }) };
    if (browser.seeded) changed = true;
  } else {
    browser = { disableRequested: false, installSkipped: false, seeded: false, skipped: true, reason: 'enabled', patchWritten: false, warnings: [] };
  }

  // Plugin market: enable the Discover bundle and fill a default index source.
  // Isolated from the local-plugin flow so a failure here never blocks startup.
  let pluginMarket;
  try {
    pluginMarket = seedPluginMarket({ home, writeFile, env });
    if (pluginMarket.seeded) changed = true;
  } catch (error) {
    const warning = '插件索引源预置失败：' + (error?.message || String(error));
    pluginMarket = { seeded: false, bundlesAdded: [], patchUpdated: false, indexes: [], fetchTimeoutMs: DEFAULT_PLUGIN_INDEX_FETCH_TIMEOUT_MS, warnings: [warning] };
    console.error('[sm75-seed] ' + warning);
  }

  // DSH default settings: 9 main-list bundles + subagent limit 3 + new file preview.
  // Isolated so a failure here never blocks startup.
  let defaults;
  try {
    defaults = seedDshDefaults({ home, writeFile, env });
    if (defaults.seeded) changed = true;
  } catch (error) {
    const warning = 'DSH 默认项预置失败：' + (error?.message || String(error));
    defaults = { seeded: false, skipped: false, bundlesAdded: [], patchAdded: [], markerWritten: false, warnings: [warning] };
    console.error('[sm75-seed] ' + warning);
  }

  // PPT Master 默认 Python 解释器预置（幂等/不覆盖用户既有行/有标记可回退）。
  // Isolated so a failure here never blocks startup.
  let pptMaster;
  try {
    pptMaster = seedPptMasterPython({ home, writeFile, env });
    if (pptMaster.seeded) changed = true;
  } catch (error) {
    const warning = 'PPT Master 默认解释器预置失败：' + (error?.message || String(error));
    pptMaster = { seeded: false, skipped: true, python: null, reason: 'error', markerWritten: false, warnings: [warning] };
    console.error('[sm75-seed] ' + warning);
  }

  // Q88/D5 user assets: $DSH_HOME/AGENTS.md（中文优先第二道保险；no-clobber）。
  // Isolated so a failure here never blocks startup.
  let userAssets;
  try {
    userAssets = seedUserAssets({ home, seedRoot, writeFile });
    if (userAssets.seeded) changed = true;
  } catch (error) {
    const warning = 'AGENTS.md 预置失败：' + (error?.message || String(error));
    userAssets = { seeded: false, agents: 'error', warnings: [warning] };
    console.error('[sm75-seed] ' + warning);
  }

  return { seeded: changed, installed, skipped, backups, browser, pluginMarket, defaults, pptMaster, userAssets };
}

function installProfile(profileDir, homeDir) {
  // pnpm runs as the tool user (uid 1000); point HOME at a directory that user owns
  // (the workspace root) so pnpm's config/store writes do not hit the manager's HOME.
  return spawnSync('pnpm', ['install', '--prefer-offline', '--ignore-scripts'], {
    cwd: profileDir, encoding: 'utf8', timeout: 180000, uid: TOOL_UID, gid: TOOL_UID,
    env: withPnpmPath({ ...process.env, HOME: homeDir }),
  });
}
