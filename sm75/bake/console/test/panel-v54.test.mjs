// PANEL-v54（窗口Q277-SRC）：独立面板·无引擎形态（不设 SM75_ENGINE_URL 且非单容器）
// ① 独立无引擎：/api/session.independentPanel=true、/api/harness 不再 409、/api/runtime/live-summary/profiles/system 无异常无假数据；
// ② 三形态回归：external / 单容器 / 独立 判定字段与前端渲染（external 风格只隐藏 modelApiSettings，不隐藏模型接入/引擎对接）；
// ③ 无引擎文案：external 风格（含 independentPanel / external 无引擎）不出现「本机直读」；单容器保留原文案；
// ④ SM75_DISABLE_BROWSER=1：跳过 ipsenav-browser 安装（其余 7 枚照旧）＋已安装 profile 幂等写禁用 patch＋未安装仅跳过＋未设不变＋保留用户既有条目；
// ⑤ Dockerfile pins/阈值/节点检查 与 源码静态断言。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  seedDshPlugins, BROWSER_DISABLE_ENV, BROWSER_DISABLE_BLOCK, IPSENAV_PLUGIN_NAME,
} from "../dsh-seed.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const panelDir = path.join(consoleDir, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const serverSrc = read("server.mjs");
const appSrc = read("public/app.js");
const seedSrc = read("dsh-seed.mjs");
const htmlSrc = read("public/index.html");
const dockerSrc = fs.readFileSync(path.join(panelDir, "Dockerfile.sm75-panel"), "utf8");
const seedPluginsDir = path.join(panelDir, "dsh-seed", "plugins");

if (!globalThis.document) globalThis.document = { getElementById: () => null };
const { engineEmptyCopy } = await import("../public/app.js");

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

async function startPanel(root, env = {}) {
  const port = await freePort();
  const childEnv = { ...process.env };
  for (const k of [
    "SM75_ENGINE_ID", "SM75_PROBE_ENGINE_ID", "SM75_ENGINE_URL", "SM75_SINGLE_CONTAINER",
    "SM75_EXTENSIONS", "SM75_EXTENSIONS_FORCE", "SM75_LAUNCH_PROFILE", "SM75_ENGINE_MODEL",
    "SM75_ENGINE_KEY", "SM75_ENGINE_ARGS", "SM75_ENGINE_MODEL_PATH", "SM75_ENGINE_IMAGE",
    "SM75_DSH_ROOT", "SM75_DISABLE_BROWSER", "SM75_PPT_MASTER_PYTHON",
  ]) delete childEnv[k];
  Object.assign(childEnv, {
    SM75_CONSOLE_ROOT: root, SM75_CONSOLE_PORT: String(port), SM75_CONSOLE_HOST: "127.0.0.1",
    SM75_PROBE_TOKEN: "v54-probe-token", SM75_HISTORY_SAMPLE_MS: "0", ...env,
  });
  const child = spawn(process.execPath, ["server.mjs"], { cwd: consoleDir, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (c) => { output += c; });
  child.stderr.on("data", (c) => { output += c; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  let up = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw Error("panel exited early: " + output);
    try { if ((await fetch(base + "/console-api/session")).ok) { up = true; break; } } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  if (!up) { try { child.kill(); } catch {} throw Error("panel failed to start: " + output); }
  const key = fs.readFileSync(path.join(root, "key"), "utf8").trim();
  const req = async (p, { method = "GET", body } = {}) => {
    const headers = { Authorization: "Bearer " + key };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let d = null;
    try { d = JSON.parse(text); } catch {}
    return { status: r.status, d, text };
  };
  const session = async () => {
    const r = await fetch(base + "/console-api/session");
    const text = await r.text();
    let d = null;
    try { d = JSON.parse(text); } catch {}
    return { status: r.status, d, text };
  };
  const stop = async () => {
    try { child.kill(); } catch {}
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(); }, 2000);
      child.once("exit", () => { clearTimeout(t); resolve(); });
    });
  };
  return { base, session, get: (p) => req(p), post: (p, body) => req(p, { method: "POST", body }), stop, output: () => output };
}

test("v54-① 独立面板·无引擎：/api/session.independentPanel＋harness 不再 409＋runtime/live-summary/profiles/system 无异常无假数据", { timeout: 40000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-v54-indep-"));
  // SM75_DSH_ROOT 指向普通文件：进入 startHarness 后 mkdir 立即失败（400），避免在本地/镜像测试里真的拉 DSH。
  const dshBlocker = path.join(root, "dsh-is-a-file");
  fs.writeFileSync(dshBlocker, "not a directory\n");
  let panel;
  try {
    panel = await startPanel(root, { SM75_DSH_ROOT: dshBlocker });
    const s = await panel.session();
    assert.equal(s.status, 200);
    assert.equal(s.d.independentPanel, true, "独立无引擎形态标记独立");
    assert.equal(s.d.externalEngine, false, "不得创建 gpustack-external 假引擎");
    let r = await panel.get("/console-api/harness");
    assert.equal(r.status, 200);
    assert.equal(r.d.backend, "in-container", "独立形态由 Standalone 承载工作台");
    assert.equal(r.d.running, false);
    r = await panel.get("/console-api/runtime");
    assert.equal(r.status, 200);
    assert.equal(r.d.profile, null, "无引擎不假报运行配置");
    assert.equal(r.d.phase, "stopped");
    r = await panel.get("/console-api/profiles");
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.d), "profiles 数组无异常");
    assert.equal(r.d.some((p) => p && p.id === "gpustack-external"), false, "不得创建 gpustack-external 假引擎");
    r = await panel.get("/console-api/chat-models");
    assert.equal(r.status, 200, "无引擎对话模型能力 available 降级不 500：" + r.text);
    assert.ok(Array.isArray(r.d.models) && r.d.models.length === 0, "无引擎且无配置卡时模型列表为空（原有 unavailable 降级）");
    r = await panel.get("/console-api/system");
    assert.equal(r.status, 200);
    assert.equal(r.d.external, false);
    assert.ok(String(r.d.scope).includes("独立面板（尚未接入引擎）"), "scope 如实标注独立面板无引擎：" + r.d.scope);
    r = await panel.get("/console-api/live-summary");
    assert.equal(r.status, 200, "live-summary 无异常：" + r.text);
    assert.ok(r.d && typeof r.d === "object");
    // 原缺陷：standalone=null → 落到最终 409「独立旧版 Harness 构建已移除」；修复后进入 startHarness 分支，
    // 本地无 DSH 时由文件型 SM75_DSH_ROOT 立即抛错返回 400（非 409，证明不再走 legacy 兜底）。
    r = await panel.post("/console-api/harness/start", {});
    assert.notEqual(r.status, 409, "独立无引擎 /api/harness/start 不得回退 409 兜底：" + r.text);
    assert.ok(!String(r.d?.error || "").includes("独立旧版 Harness 构建已移除"), "不得命中 409 兜底文案");
    assert.equal(r.status, 400, "进入独立 Standalone 的 startHarness 分支（本地被文件型 DSH_ROOT 拦截）：" + r.text);
  } finally {
    try { await panel?.stop(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v54-② 三形态回归：external/单容器/独立 判定字段＋external 风格只隐藏 modelApiSettings，不隐藏模型接入/引擎对接", { timeout: 40000 }, async () => {
  // 后端三态字段
  const extRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-v54-ext-"));
  let panel;
  try {
    panel = await startPanel(extRoot, { SM75_ENGINE_URL: "http://127.0.0.1:9" });
    const s = await panel.session();
    assert.equal(s.d.externalEngine, true, "external 形态保持 externalEngine=true");
    assert.equal(s.d.independentPanel, false, "external 不是独立无引擎形态");
  } finally {
    try { await panel?.stop(); } catch {}
    fs.rmSync(extRoot, { recursive: true, force: true });
  }
  const singleRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-v54-single-"));
  try {
    panel = await startPanel(singleRoot, { SM75_SINGLE_CONTAINER: "1" });
    const s = await panel.session();
    assert.equal(s.d.externalEngine, false, "单容器形态 externalEngine=false");
    assert.equal(s.d.independentPanel, false, "单容器形态 independentPanel=false（保留模型库/运行配置）");
    const r = await panel.get("/console-api/system");
    assert.equal(r.status, 200);
    assert.equal(r.d.scope, "单容器内模型与工作区进程", "单容器 scope 原文案保留");
  } finally {
    try { await panel?.stop(); } catch {}
    fs.rmSync(singleRoot, { recursive: true, force: true });
  }
  // 源码/前端接线：external 风格（external 或独立面板）＝同一 externalEngineMode；设置可见性只隐藏 modelApiSettings。
  const standaloneAt = serverSrc.indexOf("const singleContainer = ");
  assert.ok(standaloneAt > 0, "server.mjs 有 singleContainer/independentPanel 判定");
  const standaloneBlock = serverSrc.slice(standaloneAt, serverSrc.indexOf("const configuredEngineKey", standaloneAt));
  assert.ok(standaloneBlock.includes("const independentPanel = !singleContainer && !externalEngine;"), "独立判定=非单容器且无 externalEngine");
  assert.ok(standaloneBlock.includes("new Standalone(root, key, {"), "独立无引擎仍创建 Standalone（不再 null）");
  assert.ok(standaloneBlock.includes("singleContainer ? {} : externalEngine ? { externalEngine } : {}"), "单容器优先级保持（不挂 externalEngine）");
  assert.ok(!standaloneBlock.includes(": null"), "standalone 不再有 null 分支");
  const sessionAt = serverSrc.indexOf('if (u.pathname === "/api/session" && req.method === "GET")');
  const sessionBlock = serverSrc.slice(sessionAt, serverSrc.indexOf('if (u.pathname === "/api/logout"', sessionAt));
  assert.ok(sessionBlock.includes("externalEngine: !!externalEngine,"), "session 保留 externalEngine");
  assert.ok(sessionBlock.includes("independentPanel,"), "session 新增 independentPanel 字段");
  assert.ok(appSrc.includes("externalEngineMode = !!(d.externalEngine || d.independentPanel);"), "前端独立形态按 external 风格渲染");
  const applyAt = appSrc.indexOf("function applyEngineMode() {");
  const applyBlock = appSrc.slice(applyAt, appSrc.indexOf("async function page(id,", applyAt));
  assert.ok(applyBlock.includes('document.documentElement.dataset.externalEngine = "1";'), "external 风格设 dataset.externalEngine=1");
  assert.ok(applyBlock.includes('$("modelApiSettings").hidden = true;'), "隐藏本机模型 API 设置块");
  assert.ok(applyBlock.includes('["models", "profiles"].includes(el.dataset.page)'), "隐藏模型库/运行配置导航");
  assert.ok(!applyBlock.includes("modelConnectionsSettings"), "不得隐藏「模型接入」卡容器");
  assert.ok(!applyBlock.includes("engineOnboardingSettings"), "不得隐藏「引擎对接参数」卡容器");
  assert.ok(htmlSrc.includes('id="modelConnectionsSettings"') && htmlSrc.includes('id="engineOnboardingSettings"'), "两张卡 DOM 在册");
  assert.ok(appSrc.includes('panel.hidden = panel.dataset.settingsPanel !== settingsTab ||\n        (externalEngineMode && panel.id === "modelApiSettings");'), "settings tab 仅对 modelApiSettings 做 external 隐藏");
  assert.ok(appSrc.includes("if (!externalEngineMode) await apiAccessSettings.load();"), "external 风格不加载 api-access");
});

test("v54-③ 无引擎文案：external 风格不出现「本机直读」；单容器保留原文案；paintEngineSelector/hardwareStamp 接线", () => {
  const ext = engineEmptyCopy(true);
  assert.deepEqual(ext, { option: "尚无引擎上报", badge: "无引擎上报", title: "尚无探针引擎上报" });
  for (const v of Object.values(ext)) assert.ok(!v.includes("本机直读"), "external 风格文案不得含本机直读：" + v);
  const single = engineEmptyCopy(false);
  assert.deepEqual(single, {
    option: "无引擎上报（本机直读兜底）",
    badge: "无引擎上报 · 本机直读",
    title: "尚无探针引擎上报；硬件数据走本机直读兜底（仅同机）",
  });
  assert.ok(appSrc.includes("const emptyCopy = engineEmptyCopy(externalEngineMode);"), "选择器/徽标文案随 external 风格切换");
  assert.ok(appSrc.includes(': [new Option(emptyCopy.option, "")];'), "空引擎下拉用 emptyCopy.option");
  assert.ok(appSrc.includes('badge.textContent = rows.length ? "引擎待确认" : emptyCopy.badge;'), "空引擎 badge 用 emptyCopy.badge");
  assert.ok(appSrc.includes("badge.title = emptyCopy.title;"), "空引擎 badge title 用 emptyCopy.title");
  assert.ok(appSrc.includes("if (!data.engine_id && externalEngineMode)"), "hardwareStamp 无引擎 title 走 external 风格覆盖");
  assert.ok(appSrc.includes("engineEmptyCopy(true).badge"), "hardwareStamp 覆盖复用同一文案源");
  // 单容器原文案仍在（external 分支用条件选择，不再把原文案无条件展示）
  assert.ok(appSrc.includes('option: "无引擎上报（本机直读兜底）"') && appSrc.includes('badge: "无引擎上报 · 本机直读"'), "单容器原文案仅保留在 non-external 分支");
});

test("v54-④ SM75_DISABLE_BROWSER=1：跳过 ipsenav 安装＋已安装 profile 幂等禁用 patch＋未安装仅跳过＋未设不变＋保留用户既有条目", () => {
  const PLUGIN_SPECS = [
    { dir: "dsh-firecrawl", name: "@local/dsh-firecrawl" },
    { dir: "dsh-mineru", name: "@local/dsh-mineru" },
    { dir: "dsh-lo26", name: "@local/dsh-lo26" },
    { dir: "dsh-gsd", name: "@local/dsh-gsd" },
    { dir: "ipsenav-browser", name: IPSENAV_PLUGIN_NAME },
    { dir: "dsh-ppt-master", name: "@local/dsh-ppt-master" },
    { dir: "dsh-sm75-debug", name: "@local/dsh-sm75-debug" },
    { dir: "dsh-zh-first", name: "@local/dsh-zh-first" },
  ];
  const MARKET_BUNDLE = "@deepseek-ai/dsh-experimental-plugin-market-bundle";
  const BASE_PATCH = "- id: plugin-market\n  config:\n    indexes: []\n";
  const pluginNodePath = (profileDir, name) =>
    path.join(profileDir, "node_modules", ...name.split("/"));
  function makeFixture({ includeBrowser = true, patchText = BASE_PATCH } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-v54-browser-"));
    const home = path.join(root, "home");
    const work = path.join(root, "work");
    const seedRoot = path.join(root, "seed");
    const profileDir = path.join(home, "profiles", "web");
    fs.mkdirSync(profileDir, { recursive: true });
    fs.mkdirSync(path.join(seedRoot, "plugins"), { recursive: true });
    const dependencies = {};
    const bundles = [MARKET_BUNDLE];
    const lock = [];
    for (const spec of PLUGIN_SPECS) {
      const srcPkg = path.join(seedPluginsDir, spec.dir, "package.json");
      const seedDir = path.join(seedRoot, "plugins", spec.dir);
      fs.mkdirSync(seedDir, { recursive: true });
      fs.copyFileSync(srcPkg, path.join(seedDir, "package.json"));
      if (!includeBrowser && spec.dir === "ipsenav-browser") continue;
      const version = JSON.parse(fs.readFileSync(srcPkg, "utf8")).version;
      const nodeDir = pluginNodePath(profileDir, spec.name);
      fs.mkdirSync(nodeDir, { recursive: true });
      fs.copyFileSync(srcPkg, path.join(nodeDir, "package.json"));
      dependencies[spec.name] = `file:pkg/${spec.dir}-${version}.tgz`;
      bundles.push(spec.name);
      lock.push(spec.name);
    }
    fs.writeFileSync(path.join(profileDir, "package.json"), JSON.stringify({ dependencies, dsh: { profile: { bundles } } }, null, 2) + "\n");
    fs.writeFileSync(path.join(profileDir, "pnpm-lock.yaml"), lock.join("\n") + "\n");
    fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), patchText);
    fs.writeFileSync(path.join(profileDir, ".sm75-defaults-v1"), JSON.stringify({ version: 1 }) + "\n");
    return { root, home, work, seedRoot, profileDir, patchFile: path.join(profileDir, "cordis.patch.yml") };
  }
  const count = (s, needle) => s.split(needle).length - 1;
  const envOff = { SM75_PPT_MASTER_PYTHON: "off" };
  const envDisable = { SM75_PPT_MASTER_PYTHON: "off", [BROWSER_DISABLE_ENV]: "1" };

  // A. 已安装 profile：跳过安装、写一次禁用 patch；二启零写入且仍仅 1 条
  const a = makeFixture();
  try {
    let writes = [];
    let res = seedDshPlugins({
      home: a.home, work: a.work, seedRoot: a.seedRoot, env: envDisable,
      writeFile: (f, c) => { writes.push(f); fs.writeFileSync(f, c); },
      runPlugin: () => { throw Error("全部标准安装且浏览器禁用，不应调用 runPlugin"); },
    });
    assert.deepEqual(writes, [a.patchFile], "仅写 cordis.patch.yml 一次");
    const patch1 = fs.readFileSync(a.patchFile, "utf8");
    assert.equal(patch1, BASE_PATCH + BROWSER_DISABLE_BLOCK, "禁用块按最小编辑追加，既有 patch 字节为前缀");
    assert.equal(count(patch1, "- id: ipsenav-browser"), 1);
    assert.equal(count(patch1, "disabled: true"), 1);
    assert.equal(res.browser.disableRequested, true);
    assert.equal(res.browser.installSkipped, true);
    assert.equal(res.browser.seeded, true);
    assert.equal(res.browser.reason, "disabled");
    assert.equal(res.browser.patchWritten, true);
    assert.deepEqual(res.installed, []);
    assert.equal(res.skipped.length, 7, "其余 7 枚照旧判定；被禁用的 ipsenav 不混入 skipped");
    assert.equal(res.skipped.includes(IPSENAV_PLUGIN_NAME), false);
    assert.equal(res.seeded, true);
    writes = [];
    res = seedDshPlugins({
      home: a.home, work: a.work, seedRoot: a.seedRoot, env: envDisable,
      writeFile: (f, c) => { writes.push(f); fs.writeFileSync(f, c); },
      runPlugin: () => { throw Error("二启不应调用 runPlugin"); },
    });
    assert.deepEqual(writes, [], "二启零写入（幂等）");
    assert.equal(res.seeded, false);
    assert.equal(res.browser.seeded, false);
    assert.equal(res.browser.skipped, true);
    assert.equal(res.browser.reason, "existing-entry");
    assert.equal(fs.readFileSync(a.patchFile, "utf8"), patch1, "二启 patch 不变");
    assert.equal(count(fs.readFileSync(a.patchFile, "utf8"), "- id: ipsenav-browser"), 1, "连续两次仅 1 条");
  } finally { fs.rmSync(a.root, { recursive: true, force: true }); }

  // B. 用户既有 ipsenav 条目：逐字节保留、不重复追加
  const userPatch = "- id: plugin-market\n  config:\n    indexes: []\n- id: ipsenav-browser\n  disabled: false\n  config: {}\n";
  const b = makeFixture({ patchText: userPatch });
  try {
    const writes = [];
    const res = seedDshPlugins({
      home: b.home, work: b.work, seedRoot: b.seedRoot, env: envDisable,
      writeFile: (f, c) => { writes.push(f); fs.writeFileSync(f, c); },
      runPlugin: () => { throw Error("不应调用 runPlugin"); },
    });
    assert.deepEqual(writes, [], "既有条目存在时不写文件");
    assert.equal(fs.readFileSync(b.patchFile, "utf8"), userPatch, "用户既有条目逐字节保留");
    assert.equal(count(fs.readFileSync(b.patchFile, "utf8"), "- id: ipsenav-browser"), 1);
    assert.equal(res.browser.skipped, true);
    assert.equal(res.browser.reason, "existing-entry");
    assert.equal(res.seeded, false);
  } finally { fs.rmSync(b.root, { recursive: true, force: true }); }

  // C. 未设/≠1：行为完全不变（不写禁用 patch、ipsenav 照常进 skipped）
  const c = makeFixture();
  try {
    const writes = [];
    const res = seedDshPlugins({
      home: c.home, work: c.work, seedRoot: c.seedRoot,
      env: { ...envOff, [BROWSER_DISABLE_ENV]: "0" },
      writeFile: (f, x) => { writes.push(f); fs.writeFileSync(f, x); },
      runPlugin: () => { throw Error("不应调用 runPlugin"); },
    });
    assert.deepEqual(writes, [], "未设/≠1 无写入");
    assert.equal(res.browser.disableRequested, false);
    assert.equal(res.browser.skipped, true);
    assert.equal(res.browser.reason, "enabled");
    assert.equal(res.skipped.length, 8, "未设时 8 枚本地插件照旧（含 ipsenav）");
    assert.ok(res.skipped.includes(IPSENAV_PLUGIN_NAME));
    assert.equal(fs.readFileSync(c.patchFile, "utf8"), BASE_PATCH, "不写禁用 patch");
    assert.equal(count(fs.readFileSync(c.patchFile, "utf8"), "ipsenav-browser"), 0);
  } finally { fs.rmSync(c.root, { recursive: true, force: true }); }

  // D. 未安装 ipsenav（未安装 profile）：仅跳过、不写未知 id 的 disabled patch（避免 DSH 启动告警）
  const d = makeFixture({ includeBrowser: false });
  try {
    const writes = [];
    const res = seedDshPlugins({
      home: d.home, work: d.work, seedRoot: d.seedRoot, env: envDisable,
      writeFile: (f, x) => { writes.push(f); fs.writeFileSync(f, x); },
      runPlugin: () => { throw Error("不应调用 runPlugin"); },
    });
    assert.deepEqual(writes, [], "未安装时仅跳过零写入");
    assert.equal(res.browser.disableRequested, true);
    assert.equal(res.browser.installSkipped, true);
    assert.equal(res.browser.seeded, false);
    assert.equal(res.browser.patchWritten, false);
    assert.equal(res.browser.skipped, true);
    assert.equal(res.browser.reason, "not-installed");
    assert.equal(fs.readFileSync(d.patchFile, "utf8"), BASE_PATCH, "未安装不写禁用 patch");
    assert.equal(count(fs.readFileSync(d.patchFile, "utf8"), "ipsenav-browser"), 0);
    assert.equal(res.skipped.length, 7);
    assert.equal(res.skipped.includes(IPSENAV_PLUGIN_NAME), false);
  } finally { fs.rmSync(d.root, { recursive: true, force: true }); }
});

test("v54-⑤ 源码静态断言＋Dockerfile v54 头注/pins/阈值/node --check 同步", () => {
  // 源码接线
  assert.ok(seedSrc.includes(`export const BROWSER_DISABLE_ENV = '${BROWSER_DISABLE_ENV}';`) || seedSrc.includes("export const BROWSER_DISABLE_ENV = 'SM75_DISABLE_BROWSER';"), "dsh-seed 导出 SM75_DISABLE_BROWSER 常量");
  assert.ok(seedSrc.includes("export function seedBrowserDisabled({ home, writeFile })"), "seedBrowserDisabled 在册");
  assert.ok(seedSrc.includes("const disableBrowser = String(env?.[BROWSER_DISABLE_ENV] || '') === '1';"), "仅 =1 时禁用浏览器");
  assert.ok(seedSrc.includes("if (disableBrowser && plugin.dir === 'ipsenav-browser') continue;"), "LOCAL_PLUGINS 循环跳过 ipsenav（保持 8 行结构）");
  assert.ok(seedSrc.includes("browser = { disableRequested: true, installSkipped: true, ...seedBrowserDisabled({ home, writeFile }) };"), "seedDshPlugins 接线禁用 patch");
  assert.ok(seedSrc.includes("return { seeded: changed, installed, skipped, backups, browser, pluginMarket, defaults, pptMaster, userAssets };"), "返回值含 browser");
  const entries = [...seedSrc.matchAll(/\{\s*name:\s*'([^']+)',\s*dir:\s*'([^']+)'\s*\}/g)];
  assert.equal(entries.length, 8, "LOCAL_PLUGINS 保持 8 行结构（Dockerfile grep -cE 计数仍=8）");
  // Dockerfile 头注/阈值/node --check/pins
  assert.ok(dockerSrc.startsWith("# sm75-panel:v54 "), "Dockerfile 头注 v54");
  assert.ok(dockerSrc.slice(0, 4000).includes("Q277"), "v54 头注说明 Q277");
  assert.ok(dockerSrc.slice(0, 4000).includes("SM75_DISABLE_BROWSER"), "v54 头注说明浏览器开关");
  assert.ok(dockerSrc.includes('test "$(grep -cE "^  \\{ name: \'" /opt/sm75-workbench/console/dsh-seed.mjs)" = "8"'), "LOCAL_PLUGINS 计数断言仍=8");
  assert.ok(dockerSrc.includes("node --check /opt/sm75-workbench/console/test/panel-v54.test.mjs"), "新测试 node --check 在册");
  assert.ok(dockerSrc.includes('test "$NT_TESTS" -ge 410'), "NT_TESTS 阈值 405→410");
  for (const rel of ["console/server.mjs", "console/public/app.js", "console/dsh-seed.mjs", "console/test/panel-v54.test.mjs"]) {
    const sha = crypto.createHash("sha256").update(fs.readFileSync(path.join(panelDir, rel))).digest("hex");
    const needle = `sha256sum /opt/sm75-workbench/${rel} | cut -d' ' -f1)" = "${sha}"`;
    assert.ok(dockerSrc.includes(needle), `Dockerfile pin 与磁盘一致：${rel} ${sha}`);
  }
});
