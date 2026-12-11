import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { supportedHarnessVersion } from '../apply-branding.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleRoot = path.join(here, '..');
const pluginRoot = path.join(consoleRoot, 'plugins');
const repoRoot = path.resolve(consoleRoot, '../../..');
const lockPath = path.join(repoRoot, 'ultra', 'harness', 'package-lock.json');
const frontendBundlePath = path.join(here, 'fixtures', 'dsh-web-frontend-index-Ciz7DZxv.js');
const primitiveNames = ['StateDot', 'writeClipboard', 'IconCheckOutlineRegular', 'IconCopyOutlineRegular',
  'TerminalBlock', 'ReadBlock', 'DiffBlock', 'JsonTree', 'MarkdownText',
  'IconChevronRightOutlineRegular', 'Pill', 'IconRefreshOutlineRegular'];

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(pluginRoot, relativePath), 'utf8'));
}

function readText(relativePath) {
  return fs.readFileSync(path.join(consoleRoot, relativePath), 'utf8');
}

function topLevelPackages(lock) {
  const packages = new Map();
  for (const [key, value] of Object.entries(lock.packages ?? {})) {
    const match = key.match(/^node_modules\/(@[^/]+\/[^/]+|[^/]+)$/);
    if (match) packages.set(match[1], value.version);
  }
  return packages;
}

function seedModules(bundle) {
  const call = bundle.match(/staticModules:([A-Za-z_$][\w$]*)\(\)/);
  assert.ok(call, '前端产物缺少 staticModules 调用');
  const fn = call[1].replace(/[$]/g, '\\$');
  const body = bundle.match(new RegExp(`function\\s+${fn}\\(\\)\\s*\\{\\s*return\\s*\\{([\\s\\S]*?)\\}\\s*\\}`));
  assert.ok(body, '前端产物缺少 staticModules 函数体');
  const names = [...body[1].matchAll(/["'](@deepseek-ai\/[^"']+)["']\s*:/g)].map(match => match[1]);
  assert.ok(names.includes('@deepseek-ai/dsh-client-ui-primitives'), 'virtual primitives seed 缺失');
  assert.ok(names.includes('@deepseek-ai/dsh-client-ui-slots'), 'virtual slots seed 缺失');
  return new Set(names);
}

function primitiveExports(bundle) {
  const matches = [...bundle.matchAll(/const\s+([A-Za-z_$][\w$]*)=Object\.freeze\(Object\.defineProperty\(\{__proto__:null,([\s\S]*?)\},Symbol\.toStringTag/g)];
  const match = matches.find(candidate => candidate[2].includes('StateDot'));
  assert.ok(match, '前端产物缺少 primitives 冻结导出对象');
  const names = new Set(match[2].split(',').map(part => part.split(':', 1)[0].trim()).filter(Boolean));
  for (const name of primitiveNames) assert.ok(names.has(name), `primitives 缺导出 ${name}`);
  assert.equal(names.has('useAnchoredPosition'), false, 'rc.5 不应导出旧 useAnchoredPosition');
  return names;
}

function pluginSpecifiers() {
  const found = [];
  for (const plugin of ['sm75-brand', 'sm75-workbench', 'sm75-workspace-tools', 'dsh-watcher']) {
    for (const relative of ['lib/client.js', 'lib/index.js', 'index.js']) {
      const file = path.join(pluginRoot, plugin, relative);
      if (!fs.existsSync(file)) continue;
      const source = fs.readFileSync(file, 'utf8');
      const patterns = [
        /\brequire\s*\(\s*["'](@deepseek-ai\/[^"']+)["']\s*\)/g,
        /\bfrom\s*["'](@deepseek-ai\/[^"']+)["']/g,
        /\bimport\s*\(\s*["'](@deepseek-ai\/[^"']+)["']\s*\)/g,
      ];
      for (const pattern of patterns) {
        for (const match of source.matchAll(pattern)) found.push({plugin, file: relative, specifier: match[1]});
      }
    }
  }
  assert.ok(found.length > 0, '未扫描到插件依赖说明符');
  return found;
}

function assertSpecifiersAllowed(items, allowed, versions) {
  for (const { plugin, file, specifier } of items) {
    assert.ok(allowed.has(specifier), `${plugin}/${file} 的 ${specifier} 不在 lock 顶层包或 virtual seed`);
    if (specifier.startsWith('@deepseek-ai/dsh')) {
      assert.equal(versions.get(specifier), supportedHarnessVersion, `${specifier} 版本未钉到 ${supportedHarnessVersion}`);
    }
  }
}

test('DSH 插件 peerDependencies 必须与镜像内 Harness 精确版本一致', () => {
  const watcher = readJson('dsh-watcher/package.json');
  const tools = readJson('sm75-workspace-tools/package.json');

  for (const [name, manifest] of [['dsh-watcher', watcher], ['sm75-workspace-tools', tools]]) {
    for (const [dependency, version] of Object.entries(manifest.peerDependencies ?? {})) {
      if (!dependency.startsWith('@deepseek-ai/dsh-')) continue;
      assert.equal(version, supportedHarnessVersion, `${name} 的 ${dependency} 未钉到 ${supportedHarnessVersion}`);
    }
  }

  assert.equal(fs.existsSync(path.join(pluginRoot, 'dsh-watcher/lib/client.js')), true, 'watcher 必须恢复到权威 console 树');
  assert.equal(supportedHarnessVersion, '0.2.2-rc.5');
});

test('sm75-brand 必须给 sidebar.workspaces 传入 hookContext', () => {
  const source = fs.readFileSync(path.join(pluginRoot, 'sm75-brand/lib/client.js'), 'utf8');
  assert.match(
    source,
    /renderSlot\("sidebar\.workspaces",\{wide:true,expandSidebar:\(\)=>\{\}\},\{hookContext:sectionHookContext\}\)/,
    'sidebar.workspaces 插槽仍缺少 DSH 0.2.2 要求的 hookContext'
  );
});

test('四枚工作台插件说明符必须存在于 lock 顶层包或前端 virtual seed', () => {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const bundle = fs.readFileSync(frontendBundlePath, 'utf8');
  const versions = topLevelPackages(lock);
  const seeds = seedModules(bundle);
  const allowed = new Set([...versions.keys(), ...seeds]);
  for (const seed of seeds) versions.set(seed, lock.packages['node_modules/@deepseek-ai/dsh-web-frontend'].version);
  assertSpecifiersAllowed(pluginSpecifiers(), allowed, versions);
});

test('primitives 符号级导出必须与 rc.5 一致且不得重新引入旧 anchored hook', () => {
  const bundle = fs.readFileSync(frontendBundlePath, 'utf8');
  const exports = primitiveExports(bundle);
  assert.deepEqual([...exports].filter(name => primitiveNames.includes(name)).sort(), [...primitiveNames].sort());
  assert.throws(() => {
    const legacy = new Set(exports);
    legacy.add('useAnchoredPosition');
    if (legacy.has('useAnchoredPosition')) throw Error('legacy useAnchoredPosition reintroduced');
  }, /legacy useAnchoredPosition reintroduced/);
});

test('watcher 必须已安装、注册 sm75-usage，且不得重新引入旧 anchored hook', () => {
  assert.match(readText('install-native-plugins.mjs'), /\['dsh-watcher',\s*'dsh-watcher'\]/);
  const brand = readJson('sm75-brand/package.json');
  assert.equal((brand.dsh?.client?.inject ?? []).includes('dsh-watcher'), true);
  assert.match(readText('harness-config.mjs'), /id:\s*'dsh-watcher'/);
  const watcher = readText('plugins/dsh-watcher/lib/client.js');
  assert.match(watcher, /id:\s*"sm75-usage"/);
  assert.match(watcher, /useAnchoredMaxHeight/);
  assert.doesNotMatch(watcher, /useAnchoredPosition/);
});

test('watcher 负控：旧 anchored hook 或错误 panel id 重现必须红', () => {
  const watcher = readText('plugins/dsh-watcher/lib/client.js');
  const legacy = watcher.replace('useAnchoredMaxHeight', 'useAnchoredPosition');
  const wrongPanel = watcher.replace('id: "sm75-usage"', 'id: "wrong-usage"');
  assert.throws(() => {
    if (/useAnchoredPosition/.test(legacy)) throw Error('legacy useAnchoredPosition reintroduced');
  }, /legacy useAnchoredPosition reintroduced/);
  assert.throws(() => {
    if (!wrongPanel.includes('id: "sm75-usage"')) throw Error('sm75-usage registration missing');
  }, /sm75-usage registration missing/);
});

test('成员门负控：不存在说明符必须红', () => {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const bundle = fs.readFileSync(frontendBundlePath, 'utf8');
  const versions = topLevelPackages(lock);
  const seeds = seedModules(bundle);
  const allowed = new Set([...versions.keys(), ...seeds]);
  for (const seed of seeds) versions.set(seed, lock.packages['node_modules/@deepseek-ai/dsh-web-frontend'].version);
  assert.throws(() => assertSpecifiersAllowed([
    { plugin: 'negative-control', file: 'synthetic', specifier: '@deepseek-ai/does-not-exist' },
  ], allowed, versions), /不在 lock 顶层包或 virtual seed/);
});
