import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

function sourceBetween(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from + start.length);
  assert(from >= 0 && to > from, 'Actual navigation function boundaries must remain available');
  return source.slice(from, to);
}

function navigationSource(customSource = source) {
  const from = customSource.indexOf('  async function page(');
  const to = customSource.indexOf('  for (const button of document.querySelectorAll("[data-page]"))', from + 1);
  assert(from >= 0 && to > from, 'Actual navigation function boundaries must remain available');
  return customSource.slice(from, to);
}

function harness(customSource = source) {
  const sections = ['profiles', 'config', 'monitor', 'tests', 'settings', 'chat', 'harness', 'plugins'].map(id => ({id, hidden: true}));
  const buttons = ['config', 'monitor', 'tests', 'settings', 'chat', 'harness', 'plugins'].map(page => ({
    dataset: {page}, classList: {toggle() {}}, setAttribute() {}, removeAttribute() {},
  }));
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, {
      id, hidden: false, textContent: '', value: '', checked: false,
      classList: {add() {}, toggle() {}},
      querySelectorAll: () => [], getAttribute: () => null, setAttribute() {}, removeAttribute() {},
    });
    return elements.get(id);
  };
  const events = [];
  const sandbox = {
    $, console, Object, Set, Map, Error, Promise, JSON,
    shell: {hidden: false, dataset: {}, classList: {add() {}, toggle() {}}, querySelectorAll: () => sections},
    document: {
      querySelector: () => buttons[0],
      querySelectorAll: selector => selector === '#nav button' ? buttons : sections,
      dispatchEvent: event => events.push(event),
    },
    CustomEvent: class {constructor(type, init = {}) {this.type = type; this.detail = init.detail;}},
    location: {search: '?page=config'}, history: {pushState() {}},
    options: {embedded: true, headerOnly: false},
    externalEngineMode: false, authState: 'authenticated', active: 'p1',
    navigationGeneration: 0, pendingNavigation: 0, current: 'config',
    nativeRoutes: new Set(['harness', 'usage', 'plugins']),
    nativePanelIds: {usage: 'sm75-usage', plugins: 'plugins'},
    routeTitles: {profiles: '运行配置', config: '运行配置', monitor: '性能监控', tests: '模型测试', settings: '设置', chat: '快速会话', harness: '工作台', usage: '使用统计', plugins: '插件'},
    __SM75_WORKBENCH__: {ready: true, panels: () => [], selectPanel() {}, selectSettings() {}},
    openHarness: async () => {}, resolveDraft: async () => true,
    refreshHardware: async () => {}, refreshBenchmarks: async () => {}, loadChatControls: async () => {},
    refreshProfileCards: async () => {}, activateSettingsTab: async () => {},
    report: error => { $('notice').textContent = error.message; },
    route: action => '/console-api/profiles/p1/' + action,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(navigationSource(customSource), sandbox);
  return {sandbox, sections, buttons, events};
}

test('leaving the native harness route restores the host main visibility', async () => {
  const {sandbox} = harness();
  await sandbox.page('harness');
  sandbox.shell.hidden = true;
  await sandbox.page('monitor');
  assert.equal(sandbox.shell.hidden, false, 'console pages must restore main hidden by the native host takeover');
});

test('negative control: removing the restore line reproduces the hidden main failure', async () => {
  const restoreLine = '    if (!nativeRoutes.has(id)) shell.hidden = false;';
  assert.ok(source.includes(restoreLine), 'the visibility restore line must exist');
  const broken = source.replace(restoreLine, '');
  const {sandbox} = harness(broken);
  await sandbox.page('harness');
  sandbox.shell.hidden = true;
  await sandbox.page('monitor');
  assert.equal(sandbox.shell.hidden, true, 'without the restore line the negative control must stay hidden');
});

test('unknown page names show a fixed notice instead of leaking a raw error message', async () => {
  const {sandbox} = harness();
  await sandbox.page('unknown-page');
  assert.equal(sandbox.$('notice').textContent, '未知页面，已返回运行配置');
  assert.doesNotMatch(sandbox.$('notice').textContent, /unknown-page|raw|secret/i);
});

test('native navigation without an explicit page does not silently reroute to harness', () => {
  const handlerSource = sourceBetween('  const onNativeNavigate =', '  const onNativePanel =');
  const calls = [];
  const sandbox = {page: id => {calls.push(id); return Promise.resolve();}, report: error => {throw error;}, document: {}};
  vm.createContext(sandbox);
  vm.runInContext(handlerSource + ' globalThis.handler = onNativeNavigate;', sandbox);
  sandbox.handler({detail: {}});
  assert.deepEqual(calls, []);
  sandbox.handler({detail: {page: 'monitor'}});
  assert.deepEqual(calls, ['monitor']);
});
