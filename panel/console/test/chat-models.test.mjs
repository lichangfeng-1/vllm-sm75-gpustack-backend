// T3.1/T3.2 模型连接（DSH 提供商形态）＋快速会话模型来源合并：chat-models.mjs 单测＋静态接线
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  normalizeConnection,
  publicConnection,
  connectionList,
  saveConnection,
  deleteConnection,
  mergeChatModels,
  resolveChatTarget,
  connectionChatUrl,
  probeConnection,
} from "../chat-models.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");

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

const base = {
  id: "My-Gateway",
  name: " 公司网关 ",
  api: "openai-completions",
  baseUrl: "https://gateway.example/v1/",
  apiKey: "sk-test-12345678",
  models: "deepseek-chat\nqwen3-32b\ndeepseek-chat\n",
};

test("C1 normalizeConnection：小写 id、去尾斜杠、模型去重、校验", () => {
  const c = normalizeConnection(base);
  assert.equal(c.id, "my-gateway");
  assert.equal(c.name, "公司网关");
  assert.equal(c.baseUrl, "https://gateway.example/v1");
  assert.deepEqual(c.models, ["deepseek-chat", "qwen3-32b"]);
  assert.equal(c.apiKey, "sk-test-12345678");
  assert.throws(() => normalizeConnection({ ...base, id: "Bad ID!" }), /Provider ID/);
  assert.throws(() => normalizeConnection({ ...base, baseUrl: "ftp://x" }), /http\/https/);
  assert.throws(() => normalizeConnection({ ...base, baseUrl: "not a url" }), /基础 URL 无效/);
  // T2.7 改预期：协议扩为 DSH 4 种（openai-completions / openai-responses / anthropic-messages / google-generative-ai），
  // 原「anthropic-messages 被拒」改为接受；负控改用 pi-ai 有但 DSH UI 不提供的协议。
  assert.equal(normalizeConnection({ ...base, api: "anthropic-messages" }).api, "anthropic-messages");
  assert.equal(normalizeConnection({ ...base, api: "google-generative-ai" }).api, "google-generative-ai");
  assert.throws(() => normalizeConnection({ ...base, api: "mistral-conversations" }), /不支持的 API 协议/);
  assert.throws(() => normalizeConnection({ ...base, models: " , \n" }), /至少填写一个模型/);
  assert.throws(() => normalizeConnection({ ...base, models: "a b" }), /空白或控制字符/);
});

test("C2 Key 只写不读：对外仅 hasKey；留空保持；clearKey 清除", () => {
  const store = fakeStore();
  const saved = saveConnection(store, base);
  assert.deepEqual(saved, {
    id: "my-gateway", name: "公司网关", api: "openai-completions",
    baseUrl: "https://gateway.example/v1", models: ["deepseek-chat", "qwen3-32b"], hasKey: true,
  });
  assert.ok(!("apiKey" in saved), "对外视图不得含 apiKey");
  assert.equal(connectionList(store)[0].hasKey, true);
  // 留空 apiKey → 保留旧 Key
  const kept = saveConnection(store, { ...base, apiKey: "", models: ["m1"] });
  assert.equal(kept.hasKey, true);
  assert.equal(store.get("model-connection", "my-gateway").apiKey, "sk-test-12345678");
  assert.deepEqual(kept.models, ["m1"]);
  // clearKey → 清除
  const cleared = saveConnection(store, { ...base, apiKey: "", clearKey: true, models: ["m1"] });
  assert.equal(cleared.hasKey, false);
  assert.ok(!("apiKey" in store.get("model-connection", "my-gateway")));
});

test("C3 deleteConnection：存在删除 / 不存在幂等", () => {
  const store = fakeStore();
  saveConnection(store, base);
  assert.deepEqual(deleteConnection(store, "MY-GATEWAY"), { deleted: true });
  assert.equal(store.list("model-connection").length, 0);
  assert.deepEqual(deleteConnection(store, "my-gateway"), { deleted: false });
  assert.throws(() => deleteConnection(store, ""), /缺少 Provider ID/);
});

test("C4 mergeChatModels：本机模型在前＋配置连接模型在后，按 value 去重", () => {
  const conns = [
    { id: "my-gateway", name: "公司网关", models: ["deepseek-chat", "qwen3-32b"] },
    { id: "backup", name: "", models: ["deepseek-chat"] },
  ];
  const merged = mergeChatModels(["Qwen4-35B", "Qwen4-35B", "deepseek-chat"], conns);
  assert.deepEqual(merged.map((m) => m.value), [
    "Qwen4-35B", "deepseek-chat",
    "my-gateway:deepseek-chat", "my-gateway:qwen3-32b", "backup:deepseek-chat",
  ]);
  assert.equal(merged[0].label, "Qwen4-35B · GPUStack 引擎");
  assert.equal(merged[0].source, "local");
  assert.equal(merged[2].source, "configured");
  assert.equal(merged[2].label, "deepseek-chat · 公司网关");
  assert.equal(merged[4].label, "deepseek-chat · backup");
  assert.equal(merged[2].model, "deepseek-chat");
});

test("C5 resolveChatTarget：仅命中已保存 provider 前缀才改道，否则走本机", () => {
  const conns = [{ id: "my-gateway", baseUrl: "https://gw.example/v1", models: ["deepseek-chat"], apiKey: "k" }];
  assert.equal(resolveChatTarget("Qwen4-35B", conns), null);
  assert.equal(resolveChatTarget("other:deepseek-chat", conns), null);
  assert.equal(resolveChatTarget("my-gateway:", conns), null);
  const hit = resolveChatTarget("my-gateway:deepseek-chat", conns);
  assert.equal(hit.model, "deepseek-chat");
  assert.equal(hit.connection.id, "my-gateway");
  // 本机模型 id 自带冒号但前缀非 provider → 仍走本机原值
  assert.equal(resolveChatTarget("Qwen4:35B", conns), null);
});

test("C6 connectionChatUrl 拼接与去尾斜杠", () => {
  assert.equal(connectionChatUrl({ baseUrl: "https://gw.example/v1/" }), "https://gw.example/v1/chat/completions");
  assert.equal(connectionChatUrl({ baseUrl: "http://127.0.0.1:9000" }), "http://127.0.0.1:9000/chat/completions");
});

test("C7 probeConnection：成功解析 data[].id；HTTP 错误/空列表抛可读错误", async () => {
  const okFetch = async (url, opts) => {
    assert.equal(url, "https://gw.example/v1/models");
    assert.equal(opts.headers.Authorization, "Bearer sk-x");
    return { ok: true, status: 200, json: async () => ({ data: [{ id: "a" }, { id: "b" }, { id: "a" }] }) };
  };
  assert.deepEqual(await probeConnection({ baseUrl: "https://gw.example/v1/", apiKey: "sk-x", fetchImpl: okFetch }), ["a", "b"]);
  const bad = async () => ({ ok: false, status: 401, json: async () => ({}) });
  await assert.rejects(() => probeConnection({ baseUrl: "https://gw.example/v1", fetchImpl: bad }), /HTTP 401/);
  const empty = async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) });
  await assert.rejects(() => probeConnection({ baseUrl: "https://gw.example/v1", fetchImpl: empty }), /未返回模型列表/);
  await assert.rejects(() => probeConnection({ baseUrl: "ftp://x", fetchImpl: okFetch }), /http\/https/);
});

test("C8 publicConnection 不泄漏 Key", () => {
  const view = publicConnection({ id: "a", name: "A", api: "openai-completions", baseUrl: "https://x/v1", models: ["m"], apiKey: "secret" });
  assert.deepEqual(view, { id: "a", name: "A", api: "openai-completions", baseUrl: "https://x/v1", models: ["m"], hasKey: true });
});

test("C9 接线静态断言：server 路由/聊天改道/静态资源 + app.js 合并下拉 + index.html 设置面板", () => {
  const server = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
  const app = fs.readFileSync(path.join(consoleDir, "public/app.js"), "utf8");
  const html = fs.readFileSync(path.join(consoleDir, "public/index.html"), "utf8");
  const ui = fs.readFileSync(path.join(consoleDir, "public/model-connections-ui.js"), "utf8");
  assert.ok(server.includes('u.pathname === "/api/chat-models"'), "server：/api/chat-models 路由在册");
  assert.ok(server.includes("resolveChatTarget(b.model"), "server：chat 路由按连接改道");
  assert.ok(server.includes("proxyUrl("), "server：proxyUrl 可改道到连接 baseUrl");
  assert.ok(server.includes('"/model-connections-ui.js": "model-connections-ui.js"'), "server：静态资源登记");
  assert.ok(app.includes("mountModelConnections($('modelConnectionsMount'),{api"), "app：挂载模型接入配置卡片面板（PANEL-v32 增 onChanged 回调）");
  assert.ok(app.includes('api("/console-api/chat-models?profile="'), "app：快速会话模型列表取合并接口");
  assert.ok(app.includes('=== "configured"'), "app：配置来源模型不附加本机思考/采样默认");
  assert.ok(app.includes("readDefaultChatModel"), "app：默认模型记忆");
  assert.ok(html.includes('id="modelConnectionsMount"'), "index.html：模型接入挂载点");
  assert.ok(html.includes('data-settings-panel="connections" hidden><h2>模型接入（配置卡片）</h2>'), "index.html：模型接入（配置卡片）在模型接入页签");
  assert.ok(ui.includes('api("/console-api/model-access"'), "UI（PANEL-v32 卡片化）：设置→模型接入改用 /console-api/model-access 卡片接口");
});

test("T29 模型连接卡片协议显示标签而非原始 id（value→label 映射 4 协议）", async () => {
  const { mountModelConnections } = await import("../public/model-connections-ui.js");
  class FakeEl {
    constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.text = ""; this.className = ""; this.value = ""; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    addEventListener() {}
    get textContent() { return this.text || this.children.map((c) => c.textContent || "").join(""); }
    set textContent(v) { this.text = String(v); this.children = []; }
  }
  const host = new FakeEl("div");
  host.ownerDocument = { createElement: (tag) => new FakeEl(tag) };
  const prevOption = globalThis.Option;
  globalThis.Option = class Option { constructor(label, value) { this.label = label; this.value = value; } };
  try {
    const expected = [
      ["OpenAI Chat Completions", "openai-completions"],
      ["OpenAI Responses", "openai-responses"],
      ["Anthropic Messages", "anthropic-messages"],
      ["Gemini API", "google-generative-ai"],
    ];
    // PANEL-v32 §A：设置→模型接入＝配置卡片（cards 字段）；协议标签映射继续生效。
    const cards = expected.map(([, api], i) => ({
      id: "p" + i, name: "p" + i, api, baseUrl: "https://gw.example/v1", model: "m1", models: ["m1"], hasKey: i === 0,
      note: "", noteAuto: true, validatedAt: null, validateState: "valid", isDefault: i === 0, source: "manual",
    }));
    const ui = mountModelConnections(host, {
      api: async () => ({
        cards, defaultCardId: "p0",
        cardDefault: { available: true, id: "p0", name: "p0", model: "m1", baseUrl: "https://gw.example/v1" },
      }),
    });
    await ui.load();
    const list = host.children.find((n) => n.className === "model-connection-list");
    assert.equal(list.children.length, 4, "4 张配置卡片各出一张卡");
    for (let i = 0; i < expected.length; i++) {
      const [label, api] = expected[i];
      const meta = list.children[i].children[1].textContent;
      assert.ok(meta.startsWith(label + " · "), `卡片 ${api} 应显示标签「${label}」，实得：${meta}`);
      assert.ok(!meta.startsWith(api + " · "), `卡片 ${api} 不得回退显示原始协议 id`);
    }
  } finally {
    if (prevOption === undefined) delete globalThis.Option; else globalThis.Option = prevOption;
  }
});
