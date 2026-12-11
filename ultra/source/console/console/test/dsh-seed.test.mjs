import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedDshPlugins } from '../dsh-seed.mjs';

const PLUGIN = '@local/dsh-web-search-searxng';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sm75-seed-'));
  const home = path.join(root, 'home'), work = path.join(root, 'workspace');
  const seedRoot = path.join(root, 'seed');
  fs.mkdirSync(path.join(seedRoot, 'plugins', 'dsh-web-search-searxng'), { recursive: true });
  fs.mkdirSync(path.join(seedRoot, 'skills', 'mineru-local-api'), { recursive: true });
  fs.mkdirSync(path.join(seedRoot, 'profile-web'), { recursive: true });
  fs.writeFileSync(path.join(seedRoot, 'plugins', 'dsh-web-search-searxng', 'index.js'), 'export default {};');
  fs.writeFileSync(path.join(seedRoot, 'plugins', 'dsh-web-search-searxng', 'cordis.patch.yml'), '- insert: []');
  fs.writeFileSync(path.join(seedRoot, 'skills', 'mineru-local-api', 'SKILL.md'), '# MinerU');
  fs.writeFileSync(path.join(seedRoot, 'profile-web', 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', PLUGIN] } },
  }));
  fs.writeFileSync(path.join(seedRoot, 'profile-web', 'cordis.yml'), '[]');
  fs.writeFileSync(path.join(seedRoot, 'profile-web', 'cordis.patch.yml'), '[]');
  fs.writeFileSync(path.join(seedRoot, 'profile-web', 'pnpm-workspace.yaml'), 'packages:\n  - .');
  const writes = [];
  const writeFile = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); writes.push(file); };
  const installs = [];
  const install = (cwd, homeDir) => { installs.push({ cwd, homeDir }); return { status: 0 }; };
  return { root, home, work, seedRoot, writeFile, install, writes, installs };
}
const readPkg = f => JSON.parse(fs.readFileSync(path.join(f.home, 'profiles', 'web', 'package.json'), 'utf8'));

test('fresh profile seeds plugin, skill, derived link and profile files', () => {
  const f = fixture();
  try {
    assert.deepEqual(seedDshPlugins(f), { seeded: true });
    const pkg = readPkg(f);
    assert.ok(pkg.dsh.profile.bundles.includes(PLUGIN));
    const expectedLink = 'link:' + path.join(f.work, 'deepseek-harness', 'Default workspace', 'dsh-web-search-searxng');
    assert.equal(pkg.dependencies[PLUGIN], expectedLink);
    assert.ok(fs.existsSync(path.join(f.work, 'deepseek-harness', 'Default workspace', 'dsh-web-search-searxng', 'index.js')));
    assert.ok(fs.existsSync(path.join(f.work, 'deepseek-harness', 'Default workspace', '.dsh', 'skills', 'mineru-local-api', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(f.home, 'profiles', 'web', 'cordis.yml')));
    assert.ok(fs.existsSync(path.join(f.home, 'profiles', 'web', 'pnpm-workspace.yaml')));
    assert.deepEqual(f.installs, [{ cwd: path.join(f.home, 'profiles', 'web'), homeDir: f.work }], 'pnpm 以工具用户 HOME=workspace 跑（避 root HOME EACCES）');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('already-registered profile is left wholly untouched (no-clobber)', () => {
  const f = fixture();
  try {
    const profileDir = path.join(f.home, 'profiles', 'web');
    fs.mkdirSync(profileDir, { recursive: true });
    const userPkg = { name: 'user', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', PLUGIN] } }, dependencies: { [PLUGIN]: 'link:/custom/user/path' } };
    fs.writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify(userPkg));
    fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), '- id: user-override');
    const before = fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8');
    assert.deepEqual(seedDshPlugins(f), { seeded: false, reason: 'already-registered' });
    assert.equal(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'), before);
    assert.equal(fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8'), '- id: user-override');
    assert.deepEqual(f.installs, []);
    assert.deepEqual(f.writes, []);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('existing user profile keeps its bundles and files, appends only the plugin', () => {
  const f = fixture();
  try {
    const profileDir = path.join(f.home, 'profiles', 'web');
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify({
      name: 'user', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-experimental-auto-review'] } },
      dependencies: { 'some-user-dep': '1.0.0' },
    }));
    fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), '- id: keep-me');
    assert.deepEqual(seedDshPlugins(f), { seeded: true });
    const pkg = readPkg(f);
    assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-experimental-auto-review', PLUGIN]);
    assert.equal(pkg.dependencies['some-user-dep'], '1.0.0');
    assert.ok(pkg.dependencies[PLUGIN].startsWith('link:'));
    assert.equal(fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8'), '- id: keep-me');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('existing plugin files are never overwritten', () => {
  const f = fixture();
  try {
    const pluginDir = path.join(f.work, 'deepseek-harness', 'Default workspace', 'dsh-web-search-searxng');
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'index.js'), '// user customized');
    seedDshPlugins(f);
    assert.equal(fs.readFileSync(path.join(pluginDir, 'index.js'), 'utf8'), '// user customized');
    assert.ok(fs.existsSync(path.join(pluginDir, 'cordis.patch.yml')), 'missing seed files still added');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('install failure surfaces as a throw the caller can downgrade to a warning', () => {
  const f = fixture();
  try {
    f.install = () => ({ status: 1, stderr: 'synthetic pnpm failure' });
    assert.throws(() => seedDshPlugins(f), /pnpm install 失败.*synthetic pnpm failure/s);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});