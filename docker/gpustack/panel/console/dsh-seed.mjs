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

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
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
    const legacy = path.join(work, plugin.dir);
    if (!lstatOrNull(legacy)) continue;
    const backup = legacy + LEGACY_BACKUP_SUFFIX;
    if (lstatOrNull(backup)) throw Error(`旧插件备份目标已存在：${backup}`);
    fs.renameSync(legacy, backup);
    backups.push(backup);
    changed = true;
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

  return { seeded: changed, installed, skipped, backups, pluginMarket, defaults, userAssets };
}

function installProfile(profileDir, homeDir) {
  // pnpm runs as the tool user (uid 1000); point HOME at a directory that user owns
  // (the workspace root) so pnpm's config/store writes do not hit the manager's HOME.
  return spawnSync('pnpm', ['install', '--prefer-offline', '--ignore-scripts'], {
    cwd: profileDir, encoding: 'utf8', timeout: 180000, uid: TOOL_UID, gid: TOOL_UID,
    env: withPnpmPath({ ...process.env, HOME: homeDir }),
  });
}
