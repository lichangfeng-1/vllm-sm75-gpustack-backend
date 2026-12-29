// MODEL-CONSUMERS 单测：快速会话＋3 测试（speedtest/SQL/BenchLocal）统一消费当前使用配置（OpenAI-only）。
// 覆盖：active default/custom 切换后的注入（speedtest 绝对 URL、SQL 相对同源）、非 OpenAI/无探针可读提示、
// /bench-app 转发动态切换（mock HTTP）、BenchLocal 上下文来自 active、/api/chat-models active 标记、DSH 复核。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import {
  ENGINE_PROVIDER_ID,
  defaultAccessFromProbe,
  setActiveDefault,
  setActiveCustom,
  resolveActiveOpenAiTarget,
  openAiRootUrl,
  openAiChatCompletionsUrl,
  targetUnavailableMessage,
  benchModelContextFromTarget,
  publicState,
} from "../model-access.mjs";
import {
  saveConnection,
  chatModelsResponse,
  chatModelActiveValue,
} from "../chat-models.mjs";
import { managedHarnessConfig } from "../harness-config.mjs";
import {
  OriginalTests,
  speedtestTargetDefaults,
  applySpeedtestPage,
  applySqlPage,
} from "../original-tests.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const panelDir = path.join(consoleDir, "..");
const speedHtml = fs.readFileSync(
  path.join(panelDir, "extensions/speedtest/LLM_Speed_Test_v3_Python_Backend.html"),
  "utf8",
);
const sqlHtml = fs.readFileSync(
  path.join(panelDir, "extensions/sql/sql_benchmark.html"),
  "utf8",
);
const serverSrc = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
const appSrc = fs.readFileSync(path.join(consoleDir, "public/app.js"), "utf8");
const originalSrc = fs.readFileSync(path.join(consoleDir, "original-tests.mjs"), "utf8");

const TS = 1798292000.123;
function access(baseUrl = "http://192.0.2.10:40001/v1", models = ["m1", "m2"], hasKey = false) {
  return {
    provider: "gpustack-engine",
    name: "GPUStack 引擎",
    api: "openai-completions",
    baseUrl,
    models,
    hasKey,
    source: "probe",
    updatedAt: TS,
  };
}
function probeState(ma = access(), { stale = false, engineId = "eng-a" } = {}) {
  return {
    engines: {
      [engineId]: {
        frame: {
          schema: "sm75.probe.v1",
          engine_id: engineId,
          ts: TS,
          seq: 1,
          gpus: [],
          model_access: ma,
        },
        receivedAt: Date.now(),
        stale,
      },
    },
  };
}
function fakeStore() {
  const map = new Map();
  return {
    get(kind, id) { return map.get(kind + ":" + id) ?? null; },
    put(kind, id, value) { map.set(kind + ":" + id, structuredClone(value)); return value; },
    list(kind) {
      return [...map.entries()].filter(([k]) => k.startsWith(kind + ":")).map(([, v]) => structuredClone(v));
    },
    remove(kind, id) { map.delete(kind + ":" + id); },
  };
}

test("MC1 resolveActiveOpenAiTarget：默认配置取探针 model_access；apiKey 取面板 engineKey、hasKey=false 留空", () => {
  const store = fakeStore();
  const st = probeState(access("http://192.0.2.10:40001/v1", ["m1", "m2"], true));
  const t = resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "engine-key-for-test" });
  assert.deepEqual(t, {
    available: true,
    api: "openai-completions",
    baseUrl: "http://192.0.2.10:40001/v1",
    model: "m1",
    provider: "gpustack-engine",
    name: "GPUStack 引擎",
    apiKey: "engine-key-for-test",
    hasKey: true,
    source: "probe",
  });
  setActiveDefault(store, { state: st, env: {}, model: "m2" });
  assert.equal(resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "engine-key-for-test" }).model, "m2");
  const t2 = resolveActiveOpenAiTarget(
    probeState(access("http://192.0.2.10:40001/v1", ["m1"], false)),
    fakeStore(),
    { env: {}, apiKey: "engine-key-for-test" },
  );
  assert.equal(t2.available, true);
  assert.equal(t2.hasKey, false);
  assert.equal(t2.apiKey, "", "hasKey=false 时页面/测试默认 apiKey 留空");
  assert.equal(openAiChatCompletionsUrl("http://192.0.2.10:40001/v1/"), "http://192.0.2.10:40001/v1/chat/completions");
  assert.equal(openAiRootUrl("http://192.0.2.10:40001/v1/"), "http://192.0.2.10:40001");
});

test("MC2 custom OpenAI 连接：baseUrl＋apiKey 随 active；非 OpenAI 协议/无探针给可读提示", () => {
  const store = fakeStore();
  const st = probeState();
  saveConnection(store, {
    id: "gw", name: "公司网关", api: "openai-completions",
    baseUrl: "https://gw.example/v1", apiKey: "sk-test-constant", models: "deepseek-chat\nqwen3-32b",
  });
  saveConnection(store, {
    id: "claude", name: "Anthropic 网关", api: "anthropic-messages",
    baseUrl: "https://claude.example/v1", apiKey: "sk-test-claude", models: "claude-x",
  });
  setActiveCustom(store, "GW", "deepseek-chat");
  const t = resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "engine-key-for-test" });
  assert.deepEqual(t, {
    available: true,
    api: "openai-completions",
    baseUrl: "https://gw.example/v1",
    model: "deepseek-chat",
    provider: "gw",
    name: "公司网关",
    apiKey: "sk-test-constant",
    hasKey: true,
  });
  // 非 OpenAI 协议：不静默、不降级
  setActiveCustom(store, "claude", "claude-x");
  const bad = resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "engine-key-for-test" });
  assert.equal(bad.available, false);
  assert.equal(bad.reason, "test-requires-openai");
  const msg = targetUnavailableMessage(bad);
  assert.match(msg, /仅支持 OpenAI 兼容协议/);
  assert.ok(msg.includes("Anthropic 网关"));
  // 无探针帧：默认配置 waiting-probe（不造假）；custom OpenAI 仍可用
  const noProbe = { engines: {} };
  const store2 = fakeStore();
  const none = resolveActiveOpenAiTarget(noProbe, store2, { env: {} });
  assert.deepEqual(none, { available: false, reason: "waiting-probe" });
  assert.match(targetUnavailableMessage(none), /等待引擎上报/);
  saveConnection(store2, {
    id: "gw", name: "公司网关", baseUrl: "https://gw.example/v1",
    apiKey: "sk-test-constant", models: "deepseek-chat",
  });
  setActiveCustom(store2, "gw", "deepseek-chat");
  const t2 = resolveActiveOpenAiTarget(noProbe, store2, { env: {} });
  assert.equal(t2.available, true);
  assert.equal(t2.baseUrl, "https://gw.example/v1");
  assert.equal(t2.model, "deepseek-chat");
});

test("MC3 speedtest 页面注入：绝对 chat/completions URL＋model/apiKey 随 active 切换；无写死引擎 IP/模型", () => {
  const store = fakeStore();
  const st = probeState(access("http://10.20.30.40:41001/v1", ["StateModelA"], true));
  const target = resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "engine-key-for-test" });
  const def = speedtestTargetDefaults(target);
  assert.equal(def.chatUrl, "http://10.20.30.40:41001/v1/chat/completions");
  assert.equal(def.model, "StateModelA");
  assert.equal(def.apiKey, "engine-key-for-test");
  const html = applySpeedtestPage(speedHtml, def, { prefix: "/bench-app/speedtest" });
  assert.ok(html.includes('let d_openai_apiUrl = "http://10.20.30.40:41001/v1/chat/completions"'), "注入绝对 URL");
  assert.ok(!/let d_openai_apiUrl = ['"][^'"]*\/bench-app\//.test(html), "不得注入相对代理路径");
  assert.ok(html.includes('let d_openai_modelName = "StateModelA"'));
  assert.ok(html.includes('let d_api_key = "engine-key-for-test";'));
  assert.ok(!html.includes("10.0.0.50:8000"), "上游写死占位地址已被状态值替换");
  assert.ok(!html.includes("Qwen3-30B-A3B-Instruct-2507-Int4-W4A16"), "上游写死占位模型已被状态值替换");
  assert.ok(html.includes("data-sm75-speed-reset"));
  assert.ok(html.includes(JSON.stringify("http://10.20.30.40:41001/v1/chat/completions")), "speedResetScript 比对值＝绝对 URL");
  assert.ok(!html.includes("data-sm75-target-error"), "可用态无错误横幅");
  // 切 custom OpenAI
  saveConnection(store, {
    id: "gw", name: "公司网关", baseUrl: "https://gw.example/v1",
    apiKey: "sk-test-constant", models: "custom-model",
  });
  setActiveCustom(store, "gw", "custom-model");
  const t2 = resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "engine-key-for-test" });
  const html2 = applySpeedtestPage(speedHtml, speedtestTargetDefaults(t2), { prefix: "/bench-app/speedtest" });
  assert.ok(html2.includes('let d_openai_apiUrl = "https://gw.example/v1/chat/completions"'));
  assert.ok(html2.includes('let d_openai_modelName = "custom-model"'));
  assert.ok(html2.includes('let d_api_key = "sk-test-constant";'));
  assert.ok(!html2.includes("10.20.30.40:41001"), "切配置后旧引擎地址不残留");
  assert.ok(!html2.includes("StateModelA"), "切配置后旧模型不残留");
  assert.ok(!html2.includes("10.0.0.50:8000"));
});

test("MC4 SQL 页面注入：同源相对地址＋active.model；不注入绝对地址；切配置跟随", () => {
  const store = fakeStore();
  const st = probeState(access("http://10.20.30.40:41001/v1", ["StateModelA"], true));
  const target = resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "engine-key-for-test" });
  const html = applySqlPage(sqlHtml, speedtestTargetDefaults(target), { prefix: "/bench-app/sql" });
  assert.ok(html.includes("/bench-app/sql/model/v1/chat/completions"), "SQL 同源相对地址");
  assert.ok(!html.includes("https://api.openai.com/v1/chat/completions"), "外网默认地址已替换");
  assert.ok(html.includes("data-sm75-sql-align") && html.includes("StateModelA"), "sqlAlignScript 注入 active.model");
  assert.ok(html.includes("data-sm75-sql-reset"), "sqlResetScript 同步");
  assert.ok(!html.includes("10.20.30.40:41001"), "SQL 页面不暴露引擎绝对地址（同源代理转发）");
  assert.ok(!html.includes("10.0.0.50"), "无上游占位残留");
  // 切 custom
  saveConnection(store, {
    id: "gw", name: "公司网关", baseUrl: "https://gw.example/v1",
    apiKey: "sk-test-constant", models: "custom-model",
  });
  setActiveCustom(store, "gw", "custom-model");
  const t2 = resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "engine-key-for-test" });
  const html2 = applySqlPage(sqlHtml, speedtestTargetDefaults(t2), { prefix: "/bench-app/sql" });
  assert.ok(html2.includes("custom-model"));
  assert.ok(!html2.includes("StateModelA"));
  assert.ok(!html2.includes("https://gw.example"), "SQL 页面不写连接绝对地址（避免 CORS）");
  assert.ok(html2.includes("/bench-app/sql/model/v1/chat/completions"));
});

test("MC5 非 OpenAI / 无探针：speedtest/SQL 横幅提示＋默认值清空；BenchLocal 明确报错不崩", () => {
  const store = fakeStore();
  const st = probeState();
  saveConnection(store, {
    id: "claude", name: "Anthropic 网关", api: "anthropic-messages",
    baseUrl: "https://claude.example/v1", apiKey: "sk-test-claude", models: "claude-x",
  });
  setActiveCustom(store, "claude", "claude-x");
  const bad = resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "engine-key-for-test" });
  assert.equal(bad.reason, "test-requires-openai");
  const def = speedtestTargetDefaults(bad);
  assert.equal(def.available, false);
  assert.equal(def.chatUrl, "");
  assert.equal(def.model, "");
  assert.equal(def.apiKey, "");
  assert.match(def.error, /仅支持 OpenAI 兼容协议/);
  const sp = applySpeedtestPage(speedHtml, def, { prefix: "/bench-app/speedtest" });
  assert.ok(sp.includes("data-sm75-target-error"));
  assert.ok(sp.includes("Anthropic 网关") && sp.includes("仅支持 OpenAI 兼容协议"));
  assert.ok(!sp.includes("10.0.0.50:8000") && !sp.includes("Qwen3-30B-A3B-Instruct-2507-Int4-W4A16"), "不可用态不保留写死占位");
  const sq = applySqlPage(sqlHtml, def, { prefix: "/bench-app/sql" });
  assert.ok(sq.includes("data-sm75-target-error") && sq.includes("仅支持 OpenAI 兼容协议"));
  // BenchLocal
  assert.throws(() => benchModelContextFromTarget(bad, { requireReady: true }), /仅支持 OpenAI 兼容协议/);
  const bl = benchModelContextFromTarget(bad);
  assert.equal(bl.available, false);
  assert.equal(bl.running, false);
  assert.equal(bl.reason, "test-requires-openai");
  assert.match(bl.message, /仅支持 OpenAI 兼容协议/);
  assert.equal(bl.capabilities.toggle, false);
  // 无探针帧默认配置
  const waiting = resolveActiveOpenAiTarget({ engines: {} }, fakeStore(), { env: {} });
  assert.equal(waiting.reason, "waiting-probe");
  assert.throws(() => benchModelContextFromTarget(waiting, { requireReady: true }), /等待引擎上报/);
  assert.match(benchModelContextFromTarget(waiting).message, /等待引擎上报/);
  const spw = applySpeedtestPage(speedHtml, speedtestTargetDefaults(waiting), { prefix: "/bench-app/speedtest" });
  assert.ok(spw.includes("data-sm75-target-error") && spw.includes("等待引擎上报"));
  assert.ok(!spw.includes("10.0.0.50:8000"));
  const sqw = applySqlPage(sqlHtml, speedtestTargetDefaults(waiting), { prefix: "/bench-app/sql" });
  assert.ok(sqw.includes("data-sm75-target-error") && sqw.includes("等待引擎上报"));
});

test("MC6 BenchLocal 上下文来自 active（default/custom），非硬查引擎", () => {
  const store = fakeStore();
  const st = probeState(access("http://192.0.2.10:40001/v1", ["m1", "m2"], true));
  setActiveDefault(store, { state: st, env: {}, model: "m2" });
  const target = resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "engine-key-for-test" });
  const profile = { id: "p1", args: ["/models/x"] };
  const notReady = benchModelContextFromTarget(target, {
    engineState: { running: false, phase: "stopped" },
    capabilities: { toggle: true, budget: true },
  });
  assert.equal(notReady.available, true);
  assert.equal(notReady.running, false);
  assert.equal(notReady.modelName, "m2");
  assert.equal(notReady.profileName, "GPUStack 引擎");
  assert.equal(notReady.source, "default");
  assert.throws(
    () => benchModelContextFromTarget(target, { requireReady: true, profile, engineState: { running: false, phase: "stopped" } }),
    /请先启动当前模型/,
  );
  assert.throws(
    () => benchModelContextFromTarget(target, { requireReady: true, profile, engineState: { running: true, phase: "starting" } }),
    /正在加载/,
  );
  const ctx = benchModelContextFromTarget(target, {
    requireReady: true, profile,
    engineState: { running: true, phase: "ready" },
    capabilities: { toggle: true, budget: true },
    engineKey: "engine-key-for-test",
  });
  assert.equal(ctx.url, "http://192.0.2.10:40001", "url=baseUrl 去 /v1");
  assert.equal(ctx.model, "m2");
  assert.equal(ctx.modelName, "m2");
  assert.equal(ctx.profileName, "GPUStack 引擎");
  assert.equal(ctx.profile, "p1");
  assert.equal(ctx.source, "default");
  assert.equal(ctx.engineKey, "engine-key-for-test");
  assert.equal(ctx.running, true);
  assert.equal(ctx.loading, false);
  // custom active
  saveConnection(store, {
    id: "gw", name: "公司网关", baseUrl: "https://gw.example/v1",
    apiKey: "sk-test-constant", models: "deepseek-chat",
  });
  setActiveCustom(store, "gw", "deepseek-chat");
  const t2 = resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "engine-key-for-test" });
  const c2 = benchModelContextFromTarget(t2, {
    requireReady: true,
    capabilities: { toggle: false, budget: false, reason: "自定义连接" },
    engineKey: t2.apiKey,
  });
  assert.equal(c2.url, "https://gw.example");
  assert.equal(c2.model, "deepseek-chat");
  assert.equal(c2.modelName, "deepseek-chat");
  assert.equal(c2.profileName, "公司网关");
  assert.equal(c2.profile, "gw");
  assert.equal(c2.source, "custom");
  assert.equal(c2.running, true);
  assert.equal(c2.engineKey, "sk-test-constant");
});

test("MC7 接线静态断言：server/原项目代理/前端统一走当前配置，无写死引擎地址", () => {
  // PANEL-v32 §B：统一解析源＝默认配置卡片（activeOpenAiTarget(cardId) → resolveCardTarget）。
  assert.ok(serverSrc.includes('import { defaultAccessFromProbe, openAiRootUrl, openAiChatCompletionsUrl, benchModelContextFromTarget, targetUnavailableMessage } from "./model-access.mjs";'));
  assert.ok(serverSrc.includes('from "./model-cards.mjs"') && serverSrc.includes("resolveCardTarget"), "server 引入配置卡片解析");
  assert.ok(serverSrc.includes("activeTarget: () => activeOpenAiTarget()"), "OriginalTests 注入 active target resolver");
  // MULTI-ENGINE（Q75）→ PANEL-v32：benchModelContext 增 cardId 参数（默认卡/选卡 target）
  const benchStart = serverSrc.indexOf("async function benchModelContext(requireReady=false");
  const benchEnd = serverSrc.indexOf("const server = http.createServer", benchStart);
  assert.ok(benchStart > 0 && benchEnd > benchStart);
  const benchBlock = serverSrc.slice(benchStart, benchEnd);
  assert.ok(benchBlock.includes("activeOpenAiTarget(cardId||undefined)"), "BenchLocal 上下文来自配置卡片 target");
  assert.ok(benchBlock.includes("benchModelContextFromTarget("));
  assert.ok(!benchBlock.includes("/v1/models"), "BenchLocal 不再硬查引擎 /v1/models");
  // PANEL-v32 §B：快速会话默认接入＝默认配置卡片（不再按 engine 取 model_access root）
  assert.ok(serverSrc.includes("const _chatCard = activeOpenAiTarget();"), "快速会话默认接入取默认卡");
  assert.ok(serverSrc.includes("openAiChatCompletionsUrl(_chatCard.baseUrl)"), "快速会话转发到卡片 baseUrl");
  assert.ok(!serverSrc.includes("defaultEngineRoot("), "旧按引擎 model_access 的 defaultEngineRoot 路径已移除");
  const chatModelsStart = serverSrc.indexOf('if (u.pathname === "/api/chat-models")');
  const chatModelsEnd = serverSrc.indexOf('if (u.pathname === "/api/model-access")', chatModelsStart);
  assert.ok(chatModelsStart > 0 && chatModelsEnd > chatModelsStart);
  const chatBlock = serverSrc.slice(chatModelsStart, chatModelsEnd);
  assert.ok(chatBlock.includes("chatModelsResponse({ defaultAccess: pub.default, active: pub.active, connections })"));
  assert.ok(chatBlock.includes("publicState(engineReport.getState()"), "active 来自 R1 publicState");
  assert.ok(!chatBlock.includes("localEngineModels") && !chatBlock.includes("/v1/models"), "chat-models 不再查引擎 /v1/models");
  assert.ok(!serverSrc.includes("localEngineModels"), "旧 localEngineModels 已移除");
  assert.ok(serverSrc.includes("b.api.enabled"), "BenchLocal 自定义 API 入口保留不回归");
  // original-tests
  assert.ok(originalSrc.includes("this.activeTarget=typeof options.activeTarget==='function'?options.activeTarget:null"));
  // PANEL-v32 §B/§H：modelUpstream 增 cardId（配置卡片选卡转发）；旧 resolver 兼容。
  assert.ok(originalSrc.includes("modelUpstream(engineId,cardId){"));
  assert.ok(originalSrc.includes("openAiChatCompletionsUrl(target.baseUrl)"));
  assert.ok(!originalSrc.includes("10.0.0.50") && !originalSrc.includes("Qwen4-35B") && !originalSrc.includes(":8000/v1/chat/completions"), "原项目代理不写死引擎地址/模型");
  // app.js
  assert.ok(appSrc.includes("merged.activeValue") && appSrc.includes("sm75-chat-active-value"), "快速会话按 active 默认选中并记忆");
  assert.ok(appSrc.includes("已回退显示可选模型"), "active 不在列表时回退第一项并提示");
  assert.ok(appSrc.includes("items[0].value"), "回退第一项");
});

test("MC8 /api/chat-models 响应：引擎模型来自 model_access.models、active/activeValue；默认不可用不造假但保留连接", () => {
  const store = fakeStore();
  const st = probeState(access("http://192.0.2.10:40001/v1", ["m1", "m2"], true));
  saveConnection(store, {
    id: "gw", name: "公司网关", baseUrl: "https://gw.example/v1",
    apiKey: "sk-test-constant", models: "deepseek-chat",
  });
  const connections = store.list("model-connection");
  const pub = publicState(st, connections, store, { env: {} });
  const res = chatModelsResponse({ defaultAccess: pub.default, active: pub.active, connections });
  assert.deepEqual(res.models.map((m) => m.value), ["m1", "m2", "gw:deepseek-chat"]);
  assert.deepEqual(res.active, { mode: "default", provider: "gpustack-engine", model: "m1" });
  assert.equal(res.activeValue, "m1");
  assert.ok(!JSON.stringify(res).includes("sk-test-constant"), "响应不泄 Key");
  // active custom
  setActiveCustom(store, "gw", "deepseek-chat");
  const pub2 = publicState(st, connections, store, { env: {} });
  const res2 = chatModelsResponse({ defaultAccess: pub2.default, active: pub2.active, connections });
  assert.deepEqual(res2.active, { mode: "custom", provider: "gw", model: "deepseek-chat" });
  assert.equal(res2.activeValue, "gw:deepseek-chat");
  assert.equal(chatModelActiveValue(pub2.active), "gw:deepseek-chat");
  // 无探针帧：不造假引擎模型；custom 连接模型仍可用
  const pub3 = publicState({ engines: {} }, connections, store, { env: {} });
  const res3 = chatModelsResponse({ defaultAccess: pub3.default, active: pub3.active, connections });
  assert.deepEqual(res3.models.map((m) => m.value), ["gw:deepseek-chat"], "无探针帧不造假引擎模型");
  assert.equal(res3.activeValue, "gw:deepseek-chat");
  // 默认模式且无探针（新 store）→ 空模型列表、active.model=null
  const pub4 = publicState({ engines: {} }, [], fakeStore(), { env: {} });
  const res4 = chatModelsResponse({ defaultAccess: pub4.default, active: pub4.active, connections: [] });
  assert.deepEqual(res4.models, []);
  assert.deepEqual(res4.active, { mode: "default", provider: "gpustack-engine", model: null });
  assert.equal(res4.activeValue, null);
});

test("MC9 DSH 默认接入复核：managedHarnessConfig 与设置默认配置同源（defaultAccessFromProbe），不可用回退旧 env 拼法", () => {
  const standalone = fs.readFileSync(path.join(consoleDir, "standalone.mjs"), "utf8");
  const harness = fs.readFileSync(path.join(consoleDir, "harness-config.mjs"), "utf8");
  assert.ok(standalone.includes("defaultAccessFromProbe(this.probeState(), { env: process.env })"));
  assert.ok(standalone.includes("managedHarnessConfig(p, this.defaultAccess())"));
  const st = probeState(access("http://192.0.2.10:40007/v1", ["m-models"], true));
  const def = defaultAccessFromProbe(st, { env: {} });
  const profile = { id: "p", port: 9000, args: ["/models/x", "--served-model-name", "arg-model"] };
  const cfg = managedHarnessConfig(profile, def);
  assert.equal(cfg.provider.baseURL, def.baseUrl);
  assert.equal(cfg.provider.models[0].id, "m-models");
  assert.equal(cfg.defaultModel.model, "m-models");
  const prev = process.env.SM75_ENGINE_URL;
  try {
    process.env.SM75_ENGINE_URL = "http://192.0.2.10:40000/";
    const fb = managedHarnessConfig(profile, defaultAccessFromProbe({ engines: {} }, { env: {} }));
    assert.equal(fb.provider.baseURL, "http://192.0.2.10:40000/v1");
    assert.equal(fb.provider.models[0].id, "arg-model");
  } finally {
    if (prev === undefined) delete process.env.SM75_ENGINE_URL;
    else process.env.SM75_ENGINE_URL = prev;
  }
  assert.ok(!harness.includes("172." + "17."), "harness-config 不写死引擎地址");
});

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}
function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}
async function mockUpstream() {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "up-model" }] }));
    });
  });
  const port = await listen(server);
  return { server, port, seen };
}
function extensionProxy(ot) {
  return http.createServer((req, res) => {
    const m = req.url.match(/^\/bench-app\/(speedtest|sql)(\/.*)$/);
    if (!m) { res.writeHead(404); res.end(); return; }
    Promise.resolve(ot.handle(req, res, {
      type: m[1], suffix: m[2],
      profile: { args: ["/models/x", "--served-model-name", "m-arg"] },
      ip: "127.0.0.1",
    })).catch((e) => { if (!res.headersSent) res.writeHead(500); res.end(String(e?.message || e)); });
  });
}

test("MC10 /bench-app/<type>/model/v1/* 转发目标随 active 切换（mock）：默认→探针 baseUrl；custom→连接 baseUrl＋Key；非 OpenAI→400 不转发；无 resolver 回退 engine", async () => {
  const upA = await mockUpstream();
  const upB = await mockUpstream();
  const store = fakeStore();
  store.put("extension", "speedtest", { enabled: true });
  store.put("extension", "sql", { enabled: true });
  let state = probeState(access(`http://127.0.0.1:${upA.port}/v1`, ["m1"], true));
  const ot = new OriginalTests("/nonexistent-root", store, "legacy-engine-key", {
    engineUrl: `http://127.0.0.1:${upA.port}`,
    external: true,
    activeTarget: () => resolveActiveOpenAiTarget(state, store, { env: {}, apiKey: "engine-key-for-test" }),
  });
  ot.ready = () => true;
  ot.start = async () => {};
  const panel = extensionProxy(ot);
  const panelPort = await listen(panel);
  const base = `http://127.0.0.1:${panelPort}`;
  try {
    // a) 默认配置：转发到探针 baseUrl（去 /v1）＋引擎 Key
    let r = await fetch(base + "/bench-app/speedtest/model/v1/models");
    assert.equal(r.status, 200);
    assert.equal((await r.json()).data[0].id, "up-model");
    assert.equal(upA.seen.at(-1).url, "/v1/models");
    assert.equal(upA.seen.at(-1).headers.authorization, "Bearer engine-key-for-test");
    assert.equal(upB.seen.length, 0);
    // b) custom OpenAI：转发到连接 baseUrl＋连接 Key（POST 正文转发）
    saveConnection(store, {
      id: "gw", name: "公司网关", baseUrl: `http://127.0.0.1:${upB.port}/v1`,
      apiKey: "sk-test-constant", models: "custom-model",
    });
    setActiveCustom(store, "gw", "custom-model");
    r = await fetch(base + "/bench-app/sql/model/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "custom-model", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(r.status, 200);
    const got = upB.seen.at(-1);
    assert.equal(got.url, "/v1/chat/completions");
    assert.equal(got.headers.authorization, "Bearer sk-test-constant");
    assert.ok(got.body.includes("custom-model"));
    // c) 非 OpenAI 自定义连接：400 可读错误，不转发上游
    saveConnection(store, {
      id: "claude", name: "Anthropic 网关", api: "anthropic-messages",
      baseUrl: `http://127.0.0.1:${upB.port}/v1`, apiKey: "sk-test-claude", models: "claude-x",
    });
    setActiveCustom(store, "claude", "claude-x");
    const hits = upA.seen.length + upB.seen.length;
    r = await fetch(base + "/bench-app/speedtest/model/v1/models");
    assert.equal(r.status, 400);
    const errBody = await r.json();
    assert.match(errBody.error, /仅支持 OpenAI 兼容协议/);
    assert.ok(errBody.error.includes("Anthropic 网关"));
    assert.equal(upA.seen.length + upB.seen.length, hits, "非 OpenAI 不转发上游");
    // d) 无 active resolver（旧形态）：回退 this.engine 兼容
    const storeL = fakeStore();
    storeL.put("extension", "speedtest", { enabled: true });
    const otL = new OriginalTests("/nonexistent-root", storeL, "legacy-key", {
      engineUrl: `http://127.0.0.1:${upA.port}/`, external: true,
    });
    otL.ready = () => true;
    otL.start = async () => {};
    const panelL = extensionProxy(otL);
    const portL = await listen(panelL);
    try {
      const before = upA.seen.length;
      r = await fetch(`http://127.0.0.1:${portL}/bench-app/speedtest/model/v1/models`);
      assert.equal(r.status, 200);
      assert.equal(upA.seen.length, before + 1);
      assert.equal(upA.seen.at(-1).url, "/v1/models");
      assert.equal(upA.seen.at(-1).headers.authorization, "Bearer legacy-key");
    } finally {
      await closeServer(panelL);
    }
  } finally {
    await closeServer(panel);
    await closeServer(upA.server);
    await closeServer(upB.server);
  }
});

test("MC11 speedtest POST /api/models：绝对 api_url 原样透传（请求体不丢）；相对旧地址按 active target 改写", async () => {
  const upA = await mockUpstream();
  const upB = await mockUpstream();
  const backendSeen = [];
  const backend = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      backendSeen.push(text ? JSON.parse(text) : {});
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ models: ["m1"] }));
    });
  });
  const backendPort = await listen(backend);
  const store = fakeStore();
  store.put("extension", "speedtest", { enabled: true });
  const state = probeState(access(`http://127.0.0.1:${upA.port}/v1`, ["m1"], true));
  const ot = new OriginalTests("/nonexistent-root", store, "legacy-key", {
    engineUrl: `http://127.0.0.1:${upA.port}`,
    external: true,
    activeTarget: () => resolveActiveOpenAiTarget(state, store, { env: {}, apiKey: "engine-key-for-test" }),
  });
  ot.ready = () => true;
  ot.start = async () => {};
  ot.port = () => backendPort;
  const panel = extensionProxy(ot);
  const panelPort = await listen(panel);
  const url = `http://127.0.0.1:${panelPort}/bench-app/speedtest/api/models`;
  try {
    // 默认配置：页面注入的绝对 URL payload 原样透传（不丢请求体），后端可据此推导 /v1/models
    let r = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_url: `http://127.0.0.1:${upA.port}/v1/chat/completions`,
        api_key: "engine-key-for-test", timeout_ms: 5000,
      }),
    });
    assert.equal(r.status, 200);
    assert.deepEqual(backendSeen.at(-1), {
      api_url: `http://127.0.0.1:${upA.port}/v1/chat/completions`,
      api_key: "engine-key-for-test", timeout_ms: 5000,
    });
    // custom active：旧相对地址按当前 active target 改写（baseUrl 去 /v1＋连接 Key）
    saveConnection(store, {
      id: "gw", name: "公司网关", baseUrl: `http://127.0.0.1:${upB.port}/v1`,
      apiKey: "sk-test-constant", models: "custom-model",
    });
    setActiveCustom(store, "gw", "custom-model");
    r = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_url: "/bench-app/speedtest/model/v1/chat/completions",
        api_key: "", timeout_ms: 5000,
      }),
    });
    assert.equal(r.status, 200);
    assert.deepEqual(backendSeen.at(-1), {
      api_url: `http://127.0.0.1:${upB.port}/v1/chat/completions`,
      api_key: "sk-test-constant", timeout_ms: 5000,
    });
  } finally {
    await closeServer(panel);
    await closeServer(backend);
    await closeServer(upA.server);
    await closeServer(upB.server);
  }
});

test("MC12 speedtest POST /api/models：custom active 无 Key 时改写 api_key 为空串（B1：绝不回落主引擎 Key）；default 仍用主引擎 Key", async () => {
  const upA = await mockUpstream();
  const upB = await mockUpstream();
  const backendSeen = [];
  const backend = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      backendSeen.push(text ? JSON.parse(text) : {});
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ models: ["m1"] }));
    });
  });
  const backendPort = await listen(backend);
  const store = fakeStore();
  store.put("extension", "speedtest", { enabled: true });
  // hasKey=false 的默认探针：default target.apiKey 为 ""，B1 修复后对默认（主引擎）仍回落 keyFn()（发回主引擎，安全）
  const state = probeState(access(`http://127.0.0.1:${upA.port}/v1`, ["m1"], false));
  const ot = new OriginalTests("/nonexistent-root", store, "engine-key-for-test", {
    engineUrl: `http://127.0.0.1:${upA.port}`,
    external: true,
    activeTarget: () => resolveActiveOpenAiTarget(state, store, { env: {}, apiKey: "engine-key-for-test" }),
  });
  ot.ready = () => true;
  ot.start = async () => {};
  ot.port = () => backendPort;
  const panel = extensionProxy(ot);
  const panelPort = await listen(panel);
  const url = `http://127.0.0.1:${panelPort}/bench-app/speedtest/api/models`;
  const relBody = JSON.stringify({
    api_url: "/bench-app/speedtest/model/v1/chat/completions",
    api_key: "", timeout_ms: 5000,
  });
  try {
    // default（provider=gpustack-engine）：相对地址改写为主引擎地址＋主引擎 Key（旧行为保持）
    let r = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: relBody,
    });
    assert.equal(r.status, 200);
    assert.deepEqual(backendSeen.at(-1), {
      api_url: `http://127.0.0.1:${upA.port}/v1/chat/completions`,
      api_key: "engine-key-for-test", timeout_ms: 5000,
    });
    // custom 连接无 Key：改写为目标地址但 api_key 为空串，不得把主引擎 Key 发给自定义上游
    saveConnection(store, {
      id: "gw", name: "公司网关", baseUrl: `http://127.0.0.1:${upB.port}/v1`,
      models: "custom-model",
    });
    setActiveCustom(store, "gw", "custom-model");
    r = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: relBody,
    });
    assert.equal(r.status, 200);
    assert.deepEqual(backendSeen.at(-1), {
      api_url: `http://127.0.0.1:${upB.port}/v1/chat/completions`,
      api_key: "", timeout_ms: 5000,
    });
    assert.ok(!JSON.stringify(backendSeen.at(-1)).includes("engine-key-for-test"), "不得把主引擎 Key 发给自定义上游");
  } finally {
    await closeServer(panel);
    await closeServer(backend);
    await closeServer(upA.server);
    await closeServer(upB.server);
  }
});
