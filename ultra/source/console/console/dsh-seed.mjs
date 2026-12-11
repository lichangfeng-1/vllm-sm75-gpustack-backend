import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Out-of-the-box seeding for the self-hosted SearXNG search plugin and the
// MinerU skill (裁182 甲). The carriers live on the bind runtime volume, not in
// the image, so the console copies baked seeds into the DSH profile on first
// start. No-clobber: a profile that already registers the plugin is left wholly
// untouched (user configuration wins), and existing files are never overwritten.
const PLUGIN = '@local/dsh-web-search-searxng';
const TOOL_UID = 1000;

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

export function seedDshPlugins({ home, work, seedRoot = '/opt/sm75-workbench/dsh-seed', writeFile, install = installProfile }) {
  const profileDir = path.join(home, 'profiles', 'web');
  const pkgFile = path.join(profileDir, 'package.json');
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')); } catch { /* absent or unreadable ⇒ seed */ }
  if (Array.isArray(pkg?.dsh?.profile?.bundles) && pkg.dsh.profile.bundles.includes(PLUGIN))
    return { seeded: false, reason: 'already-registered' };

  const workspaceRoot = path.join(work, 'deepseek-harness', 'Default workspace');
  const pluginTarget = path.join(workspaceRoot, 'dsh-web-search-searxng');
  const skillTarget = path.join(workspaceRoot, '.dsh', 'skills', 'mineru-local-api');
  copyTreeNoClobber(path.join(seedRoot, 'plugins', 'dsh-web-search-searxng'), pluginTarget);
  copyTreeNoClobber(path.join(seedRoot, 'skills', 'mineru-local-api'), skillTarget);

  fs.mkdirSync(profileDir, { recursive: true });
  fs.chownSync(profileDir, TOOL_UID, TOOL_UID);
  if (!pkg) pkg = JSON.parse(fs.readFileSync(path.join(seedRoot, 'profile-web', 'package.json'), 'utf8'));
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
  return { seeded: true };
}

function installProfile(profileDir, homeDir) {
  // pnpm runs as the tool user (uid 1000); point HOME at a directory that user owns
  // (the workspace root) so pnpm's config/store writes do not hit the manager's HOME.
  return spawnSync('pnpm', ['install', '--prefer-offline', '--ignore-scripts'], {
    cwd: profileDir, encoding: 'utf8', timeout: 180000, uid: TOOL_UID, gid: TOOL_UID,
    env: { ...process.env, HOME: homeDir },
  });
}