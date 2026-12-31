// MODEL-SETTINGS 单测：默认配置（探针 model_access）＋active 切换/恢复默认＋保留 ID＋publicState 不泄 Key
// ＋DSH managedHarnessConfig 同源/回退＋接线静态断言＋设置页 DOM 级渲染。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ENGINE_PROVIDER_ID,
  defaultAccessFromProbe,
  getActive,
  reconcileActive,
  setActiveDefault,
  setActiveCustom,
  restoreActiveDefault,
  resolveActiveModelAccess,
  publicState,
} from "../model-access.mjs";
import { normalizeConnection, saveConnection, deleteConnection, connectionList } from "../chat-models.mjs";
import { managedHarnessConfig } from "../harness-config.mjs";
import { mountModelConnections } from "../public/model-connections-ui.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");

const TS = 1798292000.123;
const MODEL_ACCESS = {
  provider: "gpustack-engine",
  name: "GPUStack 引擎",
  api: "openai-completions",
  baseUrl: "http://192.0.2.10:40001/v1",
  models: ["m1", "m2"],
  hasKey: false,
  source: "probe",
  updatedAt: TS,
};

function probeState({ ma = MODEL_ACCESS, stale = false, engineId = "eng-a" } = {}) {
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

test("M1 defaultAccessFromProbe：帧缺失/null/非法 → waiting-probe，不回退 env/硬编码", () => {
  assert.deepEqual(defaultAccessFromProbe(null, { env: {} }), { available: false, reason: "waiting-probe" });
  assert.deepEqual(defaultAccessFromProbe({ engines: {} }, { env: {} }), { available: false, reason: "waiting-probe" });
  assert.deepEqual(defaultAccessFromProbe(probeState({ ma: null }), { env: {} }), { available: false, reason: "waiting-probe" });
  const noKey = { engines: { a: { frame: { ts: TS, gpus: [] }, stale: false } } };
  assert.deepEqual(defaultAccessFromProbe(noKey, { env: {} }), { available: false, reason: "waiting-probe" });
  // 只有 env（无探针帧）不得伪造默认配置
  assert.deepEqual(
    defaultAccessFromProbe({ engines: {} }, { env: { SM75_ENGINE_URL: "http://192.0.2.10:40001", SM75_ENGINE_MODEL: "m1" } }),
    { available: false, reason: "waiting-probe" },
  );
  // 非法 baseUrl / 空 models
  assert.deepEqual(
    defaultAccessFromProbe(probeState({ ma: { ...MODEL_ACCESS, baseUrl: "ftp://x/v1" } }), { env: {} }),
    { available: false, reason: "waiting-probe" },
  );
  assert.deepEqual(
    defaultAccessFromProbe(probeState({ ma: { ...MODEL_ACCESS, models: [] } }), { env: {} }),
    { available: false, reason: "waiting-probe" },
  );
});

test("M2 defaultAccessFromProbe：字段对齐 MODEL-PROBE 契约（去重/env 选引擎/hasKey）；stale 不参与 env/自动选择（PANEL-v32 §E）", () => {
  // PANEL-v32 §E：stale 引擎不再被自动/env 选中（单 stale 引擎 → waiting-probe）；显式 engine_id 仍可取 stale 帧。
  const staleOnly = probeState({
    ma: { ...MODEL_ACCESS, models: [" m1 ", "m2", "m1", ""] },
    stale: true,
  });
  assert.deepEqual(defaultAccessFromProbe(staleOnly, { env: {} }), { available: false, reason: "waiting-probe" });
  const st = probeState({ ma: { ...MODEL_ACCESS, models: [" m1 ", "m2", "m1", ""] } });
  assert.deepEqual(defaultAccessFromProbe(st, { env: {} }), {
    available: true,
    engineId: "eng-a",
    name: "GPUStack 引擎",
    api: "openai-completions",
    baseUrl: "http://192.0.2.10:40001/v1",
    models: ["m1", "m2"],
    hasKey: false,
    updatedAt: TS,
    stale: false,
  });
  assert.equal(defaultAccessFromProbe(probeState({ ma: { ...MODEL_ACCESS, hasKey: true } }), { env: {} }).hasKey, true);
  // 多引擎无 env → 不混帧（等 Q75 多引擎选择器）；env 指定则命中
  const multi = {
    engines: {
      a: { frame: { ts: TS, model_access: { ...MODEL_ACCESS, baseUrl: "http://a.example/v1" } }, stale: false },
      b: { frame: { ts: TS, model_access: { ...MODEL_ACCESS, baseUrl: "http://b.example/v1" } }, stale: false },
    },
  };
  assert.deepEqual(defaultAccessFromProbe(multi, { env: {} }), { available: false, reason: "waiting-probe" });
  const sel = defaultAccessFromProbe(multi, { env: { SM75_ENGINE_ID: "b" } });
  assert.equal(sel.engineId, "b");
  assert.equal(sel.baseUrl, "http://b.example/v1");
});

test("M3 active 存取：默认缺省 default；set_default 缺省 models[0]／非法模型 400 语义", () => {
  const store = fakeStore();
  assert.deepEqual(getActive(store), { mode: "default" });
  const st = probeState();
  assert.deepEqual(setActiveDefault(store, { state: st, env: {} }), { mode: "default", model: "m1" });
  assert.deepEqual(store.get("model-access", "active"), { mode: "default", model: "m1" });
  assert.deepEqual(setActiveDefault(store, { state: st, env: {}, model: "m2" }), { mode: "default", model: "m2" });
  assert.throws(() => setActiveDefault(store, { state: st, env: {}, model: "nope" }), /不在默认配置的模型列表/);
  assert.throws(() => setActiveDefault(store, { state: { engines: {} }, env: {} }), /默认配置不可用/);
  assert.deepEqual(getActive(store), { mode: "default", model: "m2" }, "失败调用不改写 active");
});

test("M4 set_custom 校验（provider 存于 model-connection 且 model 在其 models）＋restore_default", () => {
  const store = fakeStore();
  saveConnection(store, { id: "gw", name: "公司网关", baseUrl: "https://gw.example/v1", models: "deepseek-chat\nqwen3-32b" });
  assert.deepEqual(setActiveCustom(store, "GW", "deepseek-chat"), { mode: "custom", provider: "gw", model: "deepseek-chat" });
  assert.deepEqual(store.get("model-access", "active"), { mode: "custom", provider: "gw", model: "deepseek-chat" });
  assert.throws(() => setActiveCustom(store, "missing", "m"), /模型连接不存在/);
  assert.throws(() => setActiveCustom(store, "gw", "not-there"), /模型不在该连接/);
  assert.throws(() => setActiveCustom(store, "", "x"), /缺少 Provider ID/);
  assert.deepEqual(restoreActiveDefault(store), { mode: "default" });
  assert.deepEqual(getActive(store), { mode: "default" });
  assert.deepEqual(store.get("model-access", "active"), { mode: "default" });
});

test("M5 删除当前使用的用户连接 → active 自动回 default；删非 active 不影响；读取自愈", () => {
  const store = fakeStore();
  saveConnection(store, { id: "gw", baseUrl: "https://gw.example/v1", models: "m1" });
  saveConnection(store, { id: "other", baseUrl: "https://other.example/v1", models: "m2" });
  setActiveCustom(store, "gw", "m1");
  assert.deepEqual(deleteConnection(store, "other"), { deleted: true });
  assert.deepEqual(getActive(store), { mode: "custom", provider: "gw", model: "m1" });
  assert.deepEqual(deleteConnection(store, "GW"), { deleted: true });
  assert.deepEqual(getActive(store), { mode: "default" });
  assert.deepEqual(store.get("model-access", "active"), { mode: "default" });
  // 旧数据/绕过 deleteConnection 的残留：reconcileActive 读取自愈回默认并落盘
  const store2 = fakeStore();
  store2.put("model-access", "active", { mode: "custom", provider: "gone", model: "m1" });
  assert.deepEqual(reconcileActive(store2), { mode: "default" });
  assert.deepEqual(store2.get("model-access", "active"), { mode: "default" });
});

test("M6 保留 ID gpustack-engine 不可被用户连接占用", () => {
  const store = fakeStore();
  assert.throws(
    () => normalizeConnection({ id: "gpustack-engine", baseUrl: "https://x.example/v1", models: "m" }),
    /保留的 Provider ID/,
  );
  assert.throws(
    () => normalizeConnection({ id: "GPUStack-Engine", baseUrl: "https://x.example/v1", models: "m" }),
    /保留的 Provider ID/,
  );
  assert.throws(
    () => saveConnection(store, { id: "gpustack-engine", baseUrl: "https://x.example/v1", models: "m" }),
    /保留的 Provider ID/,
  );
  assert.equal(connectionList(store).length, 0);
});

test("M7 resolveActiveModelAccess：default/custom 两路径；custom 返回 apiKey 仅服务端用", () => {
  const store = fakeStore();
  const st = probeState();
  assert.deepEqual(resolveActiveModelAccess(st, store, { env: {} }), {
    available: true,
    api: "openai-completions",
    baseUrl: "http://192.0.2.10:40001/v1",
    model: "m1",
    provider: ENGINE_PROVIDER_ID,
    name: "GPUStack 引擎",
    hasKey: false,
    source: "probe",
  });
  store.put("model-access", "active", { mode: "default", model: "m2" });
  assert.equal(resolveActiveModelAccess(st, store, { env: {} }).model, "m2");
  store.put("model-access", "active", { mode: "default", model: "stale-model" });
  assert.equal(resolveActiveModelAccess(st, store, { env: {} }).model, "m1", "失效 active.model 回退 models[0]");
  assert.deepEqual(resolveActiveModelAccess({ engines: {} }, store, { env: {} }), { available: false, reason: "waiting-probe" });
  // custom
  saveConnection(store, {
    id: "gw", name: "公司网关", api: "openai-responses",
    baseUrl: "https://gw.example/v1", apiKey: "sk-test-constant", models: "deepseek-chat",
  });
  setActiveCustom(store, "gw", "deepseek-chat");
  assert.deepEqual(resolveActiveModelAccess(st, store, { env: {} }), {
    available: true,
    api: "openai-responses",
    baseUrl: "https://gw.example/v1",
    model: "deepseek-chat",
    provider: "gw",
    name: "公司网关",
    apiKey: "sk-test-constant",
    hasKey: true,
  });
});

test("M8 publicState：绝不包含 apiKey（键/值）；default/connections/active 形状正确", () => {
  const store = fakeStore();
  const st = probeState();
  saveConnection(store, {
    id: "gw", name: "公司网关", baseUrl: "https://gw.example/v1",
    apiKey: "sk-test-constant", models: "deepseek-chat",
  });
  const pub = publicState(st, store.list("model-connection"), store, { env: {} });
  assert.equal(pub.default.available, true);
  assert.equal(pub.default.baseUrl, "http://192.0.2.10:40001/v1");
  assert.equal(pub.default.stale, false);
  // PANEL-v32 §E：stale 帧不参与自动选择 → default 不可用（独立断言保留，避免与形状用例混淆）。
  assert.deepEqual(publicState(probeState({ stale: true }), [], fakeStore(), { env: {} }).default, { available: false, reason: "waiting-probe" });
  assert.deepEqual(pub.active, { mode: "default", provider: "gpustack-engine", model: "m1" });
  assert.deepEqual(pub.connections, [{
    id: "gw", name: "公司网关", api: "openai-completions",
    baseUrl: "https://gw.example/v1", models: ["deepseek-chat"], hasKey: true,
  }]);
  const json = JSON.stringify(pub);
  assert.ok(!json.includes("apiKey"));
  assert.ok(!json.includes("sk-test-constant"));
  // active=custom；且传入 connectionList()（已 public 列表）仍保留 hasKey
  setActiveCustom(store, "gw", "deepseek-chat");
  const pub2 = publicState(st, connectionList(store), store, { env: {} });
  assert.deepEqual(pub2.active, { mode: "custom", provider: "gw", model: "deepseek-chat" });
  assert.ok(!JSON.stringify(pub2).includes("sk-test-constant"));
  assert.ok(!("apiKey" in pub2.connections[0]));
  assert.equal(pub2.connections[0].hasKey, true);
  // 删除 active custom 连接 → active 回 default
  deleteConnection(store, "gw");
  const pub3 = publicState(st, store.list("model-connection"), store, { env: {} });
  assert.equal(pub3.active.mode, "default");
  assert.equal(pub3.active.provider, "gpustack-engine");
  // 无探针帧（且传入 connections 省略时回退 store.list）
  const store2 = fakeStore();
  const pub4 = publicState({ engines: {} }, undefined, store2, { env: {} });
  assert.deepEqual(pub4.default, { available: false, reason: "waiting-probe" });
  assert.deepEqual(pub4.active, { mode: "default", provider: "gpustack-engine", model: null });
  assert.deepEqual(pub4.connections, []);
});

test("M9 managedHarnessConfig：默认配置可用时取探针 baseUrl/models[0]；不可用回退旧 env 拼法", () => {
  const profile = {
    id: "p", port: 9000,
    args: ["/models/x", "--served-model-name", "arg-model", "--max-model-len", "131072"],
  };
  const def = defaultAccessFromProbe(probeState(), { env: {} });
  const cfg = managedHarnessConfig(profile, def);
  assert.equal(cfg.provider.api, "openai-completions");
  assert.equal(cfg.provider.baseURL, "http://192.0.2.10:40001/v1");
  assert.equal(cfg.provider.models[0].id, "m1");
  assert.equal(cfg.provider.models[0].contextWindow, 131072);
  assert.equal(cfg.provider.models[0].maxTokens, 65536);
  assert.deepEqual(cfg.defaultModel, { provider: "sm75-local", model: "m1" });
  // 不可用/未传 → 回退旧 env 拼法（SM75_ENGINE_URL + /v1、--served-model-name）
  const prev = process.env.SM75_ENGINE_URL;
  try {
    process.env.SM75_ENGINE_URL = "http://192.0.2.10:40000/";
    for (const missing of [null, undefined, { available: false, reason: "waiting-probe" }]) {
      const fb = managedHarnessConfig(profile, missing);
      assert.equal(fb.provider.baseURL, "http://192.0.2.10:40000/v1");
      assert.equal(fb.provider.models[0].id, "arg-model");
      assert.deepEqual(fb.defaultModel, { provider: "sm75-local", model: "arg-model" });
    }
    delete process.env.SM75_ENGINE_URL;
    const fb2 = managedHarnessConfig(profile);
    assert.equal(fb2.provider.baseURL, "http://127.0.0.1:9000/v1");
  } finally {
    if (prev === undefined) delete process.env.SM75_ENGINE_URL;
    else process.env.SM75_ENGINE_URL = prev;
  }
});

test("M10 接线静态断言：server 登录门内路由/动作；standalone 两处快照；UI 文案/调用/无硬编码", () => {
  const server = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
  const standalone = fs.readFileSync(path.join(consoleDir, "standalone.mjs"), "utf8");
  const ui = fs.readFileSync(path.join(consoleDir, "public/model-connections-ui.js"), "utf8");
  assert.ok(server.includes('u.pathname === "/api/model-access"'), "server：/api/model-access 路由在册");
  const routeAt = server.indexOf('u.pathname === "/api/model-access"');
  const gateAt = server.lastIndexOf('if (!logged(req)) return json(res, { error: "请先登录" }, 401);', routeAt);
  assert.ok(gateAt > 0 && routeAt > gateAt, "路由位于登录门之后");
  const block = server.slice(routeAt, routeAt + 4500);
  for (const marker of [
    'action === "save_card"', 'action === "set_default_card"', 'action === "delete_card"', 'action === "probe_card"', 'action === "auto_note_card"',
    'action === "set_default"', 'action === "set_custom"', 'action === "restore_default"',
    "publicState(engineReport.getState()", "setActiveDefault(store", "setActiveCustom(store", "restoreActiveDefault(store",
    "cardsPublicState(store)", "saveCard(store", "probeCardModels(",
  ]) assert.ok(block.includes(marker), "server model-access 路由缺少: " + marker);
  assert.ok(
    server.includes('import { publicState, setActiveDefault, setActiveCustom, restoreActiveDefault } from "./model-access.mjs";'),
    "server 引入 model-access",
  );
  assert.ok(server.includes("probeState: () => engineReport.getState()"), "server 向 Standalone 传探针状态快照");
  assert.equal(
    (standalone.match(/managedHarnessConfig\(p, this\.defaultAccess\(\)\)/g) || []).length, 2,
    "standalone startHarness/updateHarnessModel 两处传默认接入快照",
  );
  // PANEL-v32 §A（Q173/Q174）：设置→模型接入＝配置卡片唯一入口；删「一键还原默认/从引擎获取/探针默认只读卡」。
  for (const s of [
    "配置卡片是模型接入", "保存配置卡片", "设为默认", "未配置：去设置→模型接入填写",
    "恢复自动生成", "校验并拉取模型", "/console-api/model-access",
    "save_card", "set_default_card", "delete_card", "probe_card", "auto_note_card",
    "api: apiSelect.value,",
  ]) assert.ok(ui.includes(s), "UI 缺少文案/调用: " + s);
  for (const banned of ["恢复默认（从引擎）", "一键还原默认", "defaultConfig", "restore_default", "默认配置（来自 GPUStack 引擎探针）"]) {
    assert.ok(!ui.includes(banned), "UI 不应再含旧「探针默认/恢复默认」文案或调用：: " + banned);
  }
  assert.ok(!ui.includes("192.0.2.10"), "UI 不得硬编码引擎地址");
  assert.ok(!ui.includes("Qwen4-35B"), "UI 不得硬编码模型名");
});

class FakeEl {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attrs = {};
    this.text = "";
    this.className = "";
    this.value = "";
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener() {}
  get textContent() { return this.text || this.children.map((c) => c.textContent || "").join(""); }
  set textContent(v) { this.text = String(v); this.children = []; }
}

function allNodes(root) {
  const out = [];
  const walk = (n) => {
    out.push(n);
    for (const c of n.children || []) if (c && typeof c === "object") walk(c);
  };
  walk(root);
  return out;
}

function uiState(overrides = {}) {
  return {
    default: {
      available: true, engineId: "eng-a", name: "GPUStack 引擎", api: "openai-completions",
      baseUrl: "http://192.0.2.10:40001/v1", models: ["m1", "m2"], hasKey: false,
      updatedAt: TS, stale: false,
    },
    connections: [
      {
        id: "gw", name: "公司网关", api: "openai-completions",
        baseUrl: "https://gw.example/v1", models: ["deepseek-chat"], hasKey: true,
      },
    ],
    active: { mode: "default", provider: "gpustack-engine", model: "m1" },
    ...overrides,
  };
}

function withOption(fn) {
  return async () => {
    const prevOption = globalThis.Option;
    globalThis.Option = class Option {
      constructor(label, value) { this.label = label; this.value = value; }
    };
    try {
      await fn();
    } finally {
      if (prevOption === undefined) delete globalThis.Option;
      else globalThis.Option = prevOption;
    }
  };
}

function v32State(overrides = {}) {
  const card = {
    id: "gw", name: "公司网关", api: "openai-completions", baseUrl: "https://gw.example/v1",
    model: "deepseek-chat", models: ["deepseek-chat"], hasKey: true, note: "TP4/EP1 · nvfp4 · deepseek-chat",
    noteAuto: true, validatedAt: 1700000000000, validateState: "valid", isDefault: true, source: "manual",
  };
  const card2 = {
    id: "lab", name: "实验卡", api: "openai-completions", baseUrl: "http://127.0.0.1:40001/v1",
    model: "m1", models: ["m1", "m2"], hasKey: false, note: "", noteAuto: true,
    validatedAt: null, validateState: "migrated", isDefault: false, source: "migrated",
  };
  return {
    cards: [card, card2], defaultCardId: "gw",
    cardDefault: { available: true, id: "gw", name: "公司网关", model: "deepseek-chat", baseUrl: "https://gw.example/v1" },
    ...overrides,
  };
}

test("M11 UI DOM（PANEL-v32）：配置卡片列表/默认徽标/校验状态/备注；未配置统一占位；无恢复默认按钮", withOption(async () => {
  let state = v32State();
  const api = async (url) => {
    if (url === "/console-api/model-access") return state;
    throw Error("unexpected " + url);
  };
  const host = new FakeEl("div");
  host.ownerDocument = { createElement: (tag) => new FakeEl(tag) };
  const ui = mountModelConnections(host, { api });
  await ui.load();
  let text = host.textContent;
  assert.ok(text.includes("公司网关（gw）"));
  assert.ok(text.includes("· 默认"), "默认卡片有默认徽标");
  assert.ok(text.includes("https://gw.example/v1"));
  assert.ok(text.includes("模型 deepseek-chat"));
  assert.ok(text.includes("已存 Key"));
  assert.ok(text.includes("校验：通过"));
  assert.ok(text.includes("备注：TP4/EP1 · nvfp4 · deepseek-chat · 自动生成"));
  // W1 P0-4/D3（改既有断言理由：U-27 去重——默认卡信息已由卡片列表「· 默认」/「已是默认」单源显示，「当前使用」重复行仅在未配置时作空态提示）。
  assert.ok(!text.includes("当前使用：默认卡片"), "已配置态不再重复「当前使用：默认卡片…」行（单源默认卡）");
  assert.ok(text.includes("旧连接迁移（待重新校验）"), "迁移卡片校验状态可读");
  assert.ok(!text.includes("恢复默认（从引擎）") && !text.includes("一键还原默认"), "已删「一键还原默认/从引擎获取」");
  assert.ok(!text.includes("默认配置（来自 GPUStack 引擎探针）"), "已删旧探针默认只读卡");
  // 未配置：统一占位文案，不含硬编码地址/模型
  state = { cards: [], defaultCardId: null, cardDefault: { available: false, reason: "unconfigured" } };
  await ui.load();
  assert.ok(host.textContent.includes("未配置：去设置→模型接入填写"));
  assert.ok(!/https?:\/\//.test(host.textContent), "未配置态不得显示硬编码地址");
}));

test("M12 UI DOM（PANEL-v32）：设为默认/恢复自动生成/删除/保存（save_card 校验原子）：调用与状态刷新", withOption(async () => {
  let state = v32State();
  const calls = [];
  const api = async (url, data) => {
    calls.push({ url, data });
    if (url === "/console-api/model-access" && data) {
      if (data.action === "set_default_card") {
        state = v32State({
          cards: state.cards.map((c) => ({ ...c, isDefault: c.id === data.id })),
          defaultCardId: data.id,
          cardDefault: { available: true, id: data.id, name: state.cards.find((c) => c.id === data.id).name, model: state.cards.find((c) => c.id === data.id).model },
        });
        return { ...state, saved: state.cards.find((c) => c.id === data.id) };
      }
      if (data.action === "delete_card") {
        state = v32State({ cards: state.cards.filter((c) => c.id !== data.id), defaultCardId: state.defaultCardId === data.id ? "gw" : state.defaultCardId });
        return { ...state, deleted: data.id === "gw" };
      }
      if (data.action === "auto_note_card") {
        state = v32State({ cards: state.cards.map((c) => (c.id === data.id ? { ...c, note: "自动备注", noteAuto: true } : c)) });
        return { ...state, saved: state.cards.find((c) => c.id === data.id) };
      }
      if (data.action === "probe_card") return { models: ["deepseek-chat", "m2"] };
      if (data.action === "save_card") {
        const a = data.card;
        state = v32State({
          cards: [{ id: "new-card", name: a.name, api: a.api, baseUrl: a.baseUrl, model: a.model, models: [a.model], hasKey: !!a.apiKey, note: a.note || "", noteAuto: a.noteAuto !== false, validatedAt: 1700000099000, validateState: "valid", isDefault: false, source: "manual" }],
          defaultCardId: "new-card",
          cardDefault: { available: true, id: "new-card", name: a.name, model: a.model, baseUrl: a.baseUrl },
        });
        return { ...state, saved: state.cards[0] };
      }
      return state;
    }
    return state;
  };
  const host = new FakeEl("div");
  host.ownerDocument = { createElement: (tag) => new FakeEl(tag) };
  const ui = mountModelConnections(host, { api });
  await ui.load();
  // 设为默认（非默认卡 lab）
  const defBtn = allNodes(host).find((n) => n.tag === "button" && n.textContent === "设为默认");
  assert.ok(defBtn, "非默认卡应有「设为默认」按钮");
  await defBtn.onclick();
  assert.ok(calls.some((c) => c.data?.action === "set_default_card" && c.data.id === "lab"));
  assert.ok(host.textContent.includes("已设为默认卡片：实验卡"));
  // 恢复自动备注
  const autoBtn = allNodes(host).find((n) => n.tag === "button" && n.textContent === "恢复自动生成" && n.onclick);
  await autoBtn.onclick();
  assert.ok(calls.some((c) => c.data?.action === "auto_note_card"));
  // 删除
  const delBtn = allNodes(host).find((n) => n.tag === "button" && n.textContent === "删除" && n.onclick);
  await delBtn.onclick();
  assert.ok(calls.some((c) => c.data?.action === "delete_card"));
  // 保存：先填表再点保存 → save_card（校验在服务端原子执行）
  const inputs = allNodes(host).filter((n) => n.tag === "input" || n.tag === "textarea");
  const byPlaceholder = (part) => inputs.find((n) => String(n.placeholder || "").includes(part));
  byPlaceholder("GPUStack 地址").value = "http://127.0.0.1:40001/v1";
  byPlaceholder("卡片名称").value = "新卡";
  byPlaceholder("模型/路由名").value = "m9";
  byPlaceholder("备注").value = "";
  const saveBtn = allNodes(host).find((n) => n.tag === "button" && n.textContent === "保存配置卡片");
  await saveBtn.onclick();
  const saveCall = calls.find((c) => c.data?.action === "save_card");
  assert.ok(saveCall, "保存应走 save_card");
  assert.equal(saveCall.data.card.baseUrl, "http://127.0.0.1:40001/v1");
  assert.equal(saveCall.data.card.model, "m9");
  assert.equal(saveCall.data.card.name, "新卡");
  assert.equal(saveCall.data.card.noteAuto, true);
  assert.ok(host.textContent.includes("已保存并校验配置卡片 new-card"), "保存后提示校验通过并刷新");
}));
