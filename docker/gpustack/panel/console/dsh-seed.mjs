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
const LEGACY_BACKUP_SUFFIX = '.bak-20261223-rc4';
const LOCAL_PLUGINS = [
  { name: '@local/dsh-firecrawl', dir: 'dsh-firecrawl' },
  { name: '@local/dsh-mineru', dir: 'dsh-mineru' },
];

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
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
    env: { ...process.env, HOME: work, DSH_HOME: home },
  });
}

export function seedDshPlugins({ home, work, seedRoot = '/opt/sm75-workbench/dsh-seed', writeFile, install = installProfile, runPlugin = addPluginViaDsh }) {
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

  return { seeded: changed, installed, skipped, backups };
}

function installProfile(profileDir, homeDir) {
  // pnpm runs as the tool user (uid 1000); point HOME at a directory that user owns
  // (the workspace root) so pnpm's config/store writes do not hit the manager's HOME.
  return spawnSync('pnpm', ['install', '--prefer-offline', '--ignore-scripts'], {
    cwd: profileDir, encoding: 'utf8', timeout: 180000, uid: TOOL_UID, gid: TOOL_UID,
    env: { ...process.env, HOME: homeDir },
  });
}
