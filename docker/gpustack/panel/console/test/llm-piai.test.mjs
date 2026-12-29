// T2.7 模型连接协议层＝复用 DSH 同款 @earendil-works/pi-ai：薄桥 llm-piai.mjs ＋ 4 协议 probe ＋ 接线静态断言。
// 假 pi-ai 目录（临时）按真实 dist 布局：dist/index.js 导出 normalizeContext；dist/api/<api>.js 导出 stream。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CONNECTION_APIS,
  normalizeConnection,
  probeConnection,
} from "../chat-models.mjs";
import {
  PI_AI_APIS,
  DEFAULT_PI_AI_DIR,
  DEFAULT_DSH_LLM_PI_AI_PLUGIN,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_TOKENS,
  buildModel,
  buildContext,
  mapPiAiEvent,
  mapUsage,
  openAiSseChunk,
  resolveProtocols,
  streamChat,
} from "../llm-piai.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");

// 假 pi-ai 包：dist/index.js normalizeContext 与 dist/api/<id>.js 的 stream（事件由 globalThis.__t27Stream 注入）。
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-piai-test-"));
for (const api of PI_AI_APIS) {
  fs.mkdirSync(path.join(fakeDir, "dist", "api"), { recursive: true });
  fs.writeFileSync(path.join(fakeDir, "dist", "api", api + ".js"), `
export const stream = (model, context, options) => {
  if (typeof globalThis.__t27Stream === "function") return globalThis.__t27Stream(model, context, options);
  return (async function* () {
    yield { type: "start", partial: {} };
    yield { type: "text_delta", contentIndex: 0, delta: "默认" };
    yield { type: "done", reason: "stop", message: { stopReason: "stop", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 } } };
  })();
};
`);
}
fs.writeFileSync(path.join(fakeDir, "dist", "index.js"), `
export function normalizeContext(context) {
  const head = context.systemPrompt ? [{ role: "system", content: context.systemPrompt, timestamp: 0 }] : [];
  return { messages: [...head, ...context.messages] };
}
`);
after(() => {
  delete globalThis.__t27Stream;
  fs.rmSync(fakeDir, { recursive: true, force: true });
});

async function collect(gen) {
  const out = [];
  for await (const ev of gen) out.push(ev);
  return out;
}
function makeConn(api, extra = {}) {
  return { id: "gw", api, baseUrl: "https://gateway.example/v1", apiKey: "sk-secret", ...extra };
}
function parseFrame(frame) {
  assert.ok(frame.startsWith("data: ") && frame.endsWith("\n\n"), "SSE 帧形如 data: {...}\\n\\n");
  return JSON.parse(frame.slice(6));
}

test("T27-1 CONNECTION_APIS 4 协议；旧数据缺省 openai-completions；不支持协议被拒", () => {
  assert.deepEqual(CONNECTION_APIS, ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"]);
  assert.deepEqual(CONNECTION_APIS, PI_AI_APIS);
  // 旧数据没有 api 字段 → 仍落 openai-completions（兼容）
  const legacy = normalizeConnection({ id: "x", baseUrl: "https://x.example/v1", models: "m" });
  assert.equal(legacy.api, "openai-completions");
  for (const api of CONNECTION_APIS)
    assert.equal(normalizeConnection({ id: "x", api, baseUrl: "https://x.example/v1", models: "m" }).api, api);
  assert.throws(() => normalizeConnection({ id: "x", api: "bedrock-converse-stream", baseUrl: "https://x.example/v1", models: "m" }), /不支持的 API 协议/);
});

test("T27-2 buildModel：pi-ai Model 形状、默认容量常量、校验与旧数据缺省", () => {
  const m = buildModel(makeConn("anthropic-messages", { baseUrl: "https://api.anthropic.com/" }), "claude-x");
  assert.deepEqual(m, {
    id: "claude-x", name: "claude-x", api: "anthropic-messages", provider: "gw",
    baseUrl: "https://api.anthropic.com", input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false, contextWindow: DEFAULT_CONTEXT_WINDOW, maxTokens: DEFAULT_MAX_TOKENS,
  });
  assert.equal(DEFAULT_CONTEXT_WINDOW, 128_000);
  assert.equal(DEFAULT_MAX_TOKENS, 8_192);
  // 旧连接无 api → openai-completions
  assert.equal(buildModel({ id: "old", baseUrl: "https://x.example/v1" }, "m").api, "openai-completions");
  assert.throws(() => buildModel(makeConn("openai-responses"), "  "), /缺少模型 ID/);
  assert.throws(() => buildModel({ ...makeConn("openai-responses"), baseUrl: "" }, "m"), /缺少基础 URL/);
  assert.throws(() => buildModel(makeConn("mistral-conversations"), "m"), /不支持的模型连接协议/);
});

test("T27-3 buildContext：system→systemPrompt；user/assistant 形状；数组内容取 text；空跳过", () => {
  const ctx = buildContext([
    { role: "system", content: "规则A" },
    { role: "system", content: "规则B" },
    { role: "user", content: "你好" },
    { role: "assistant", content: "你好！" },
    { role: "user", content: [{ type: "text", text: "看图" }, { type: "image", attachmentId: "att-1" }] },
    { role: "user", content: "" },
    { role: "developer", content: "补充规则" },
  ]);
  assert.equal(ctx.systemPrompt, "规则A\n\n规则B\n\n补充规则");
  assert.equal(ctx.messages.length, 3);
  assert.equal(ctx.messages[0].role, "user");
  assert.equal(ctx.messages[0].content, "你好");
  assert.equal(typeof ctx.messages[0].timestamp, "number");
  assert.equal(ctx.messages[1].role, "assistant");
  assert.deepEqual(ctx.messages[1].content, [{ type: "text", text: "你好！" }]);
  assert.equal(ctx.messages[1].api, "dsh-foreign");
  assert.equal(ctx.messages[1].stopReason, "stop");
  assert.equal(ctx.messages[1].usage.totalTokens, 0);
  assert.equal(ctx.messages[2].content, "看图");
  // 无 system → 不带 systemPrompt 字段
  assert.ok(!("systemPrompt" in buildContext([{ role: "user", content: "hi" }])));
  assert.deepEqual(buildContext(null), { messages: [] });
});

test("T27-4 streamChat：按 api 加载 dist/api/<id>.js，normalizeContext 后调用，产出归一事件", async () => {
  const calls = [];
  globalThis.__t27Stream = (model, context, options) => (async function* () {
    calls.push({ model, context, options });
    yield { type: "start", partial: {} };
    yield { type: "text_start", contentIndex: 0 };
    yield { type: "text_delta", contentIndex: 0, delta: "你好" };
    yield { type: "thinking_delta", contentIndex: 1, delta: "想想" };
    yield { type: "text_end", contentIndex: 0, content: "你好" };
    yield { type: "done", reason: "stop", message: { stopReason: "stop", usage: { input: 5, output: 2, cacheRead: 1, cacheWrite: 0, totalTokens: 7 } } };
  })();
  const ac = new AbortController();
  const events = await collect(streamChat(
    makeConn("anthropic-messages", { baseUrl: "https://api.anthropic.com" }),
    "claude-x",
    [{ role: "system", content: "sys" }, { role: "user", content: "hi" }],
    { signal: ac.signal, piAiDir: fakeDir, temperature: 0.3, maxTokens: 1024 },
  ));
  assert.deepEqual(events, [
    { type: "text", delta: "你好" },
    { type: "thinking", delta: "想想" },
    { type: "done", stopReason: "stop", usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, prompt_tokens_details: { cached_tokens: 1 } } },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model.api, "anthropic-messages");
  assert.equal(calls[0].model.id, "claude-x");
  assert.equal(calls[0].model.baseUrl, "https://api.anthropic.com");
  assert.equal(calls[0].context.messages[0].role, "system");
  assert.equal(calls[0].context.messages[0].content, "sys");
  assert.equal(calls[0].context.messages[1].content, "hi");
  assert.equal(calls[0].options.apiKey, "sk-secret");
  assert.equal(calls[0].options.signal, ac.signal);
  assert.equal(calls[0].options.temperature, 0.3);
  assert.equal(calls[0].options.maxTokens, 1024);
  assert.equal(calls[0].options.maxRetries, 0);
  // 另两种新协议同样走各自 api 文件
  for (const api of ["openai-responses", "google-generative-ai"]) {
    calls.length = 0;
    const evs = await collect(streamChat(makeConn(api), "m-x", [{ role: "user", content: "hi" }], { piAiDir: fakeDir }));
    assert.equal(calls[0].model.api, api);
    assert.equal(evs.at(-1).type, "done");
  }
});

test("T27-5 streamChat：error 事件 / 同步抛 / 流意外结束 / pi-ai 缺失", async () => {
  globalThis.__t27Stream = () => (async function* () {
    yield { type: "error", reason: "error", error: { stopReason: "error", errorMessage: "401 unauthorized" } };
  })();
  assert.deepEqual(await collect(streamChat(makeConn("openai-responses"), "gpt-x", [{ role: "user", content: "hi" }], { piAiDir: fakeDir })),
    [{ type: "error", message: "401 unauthorized" }]);

  globalThis.__t27Stream = () => { throw Error("boom-sync"); };
  assert.deepEqual(await collect(streamChat(makeConn("openai-responses"), "gpt-x", [{ role: "user", content: "hi" }], { piAiDir: fakeDir })),
    [{ type: "error", message: "boom-sync" }]);

  globalThis.__t27Stream = () => (async function* () { yield { type: "start", partial: {} }; })();
  const ended = await collect(streamChat(makeConn("google-generative-ai"), "gemini-x", [{ role: "user", content: "hi" }], { piAiDir: fakeDir }));
  assert.equal(ended.length, 1);
  assert.equal(ended[0].type, "error");
  assert.match(ended[0].message, /意外结束/);

  await assert.rejects(
    () => collect(streamChat(makeConn("openai-responses"), "gpt-x", [{ role: "user", content: "hi" }], { piAiDir: path.join(fakeDir, "missing") })),
    /模型连接协议栈不可用：\/opt\/harness 缺少 @earendil-works\/pi-ai/,
  );
  assert.equal(DEFAULT_PI_AI_DIR, "/opt/harness/node_modules/@earendil-works/pi-ai");
});

test("T27-6 事件→OpenAI SSE 映射（text/thinking/done+usage/error；app.js 解析口径）", () => {
  const meta = { id: "chatcmpl-1", model: "claude-x", created: 123 };
  const text = parseFrame(openAiSseChunk({ type: "text", delta: "你好" }, meta));
  assert.deepEqual(text, {
    id: "chatcmpl-1", object: "chat.completion.chunk", created: 123, model: "claude-x",
    choices: [{ index: 0, delta: { content: "你好" }, finish_reason: null }],
  });
  const thinking = parseFrame(openAiSseChunk({ type: "thinking", delta: "思考" }, meta));
  assert.equal(thinking.choices[0].delta.reasoning_content, "思考");
  const done = parseFrame(openAiSseChunk({ type: "done", stopReason: "length", usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } }, meta));
  assert.equal(done.choices[0].finish_reason, "length");
  assert.deepEqual(done.usage, { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 });
  const doneNoUsage = parseFrame(openAiSseChunk({ type: "done", stopReason: "stop" }, meta));
  assert.equal(doneNoUsage.choices[0].finish_reason, "stop");
  assert.ok(!("usage" in doneNoUsage));
  const doneTool = parseFrame(openAiSseChunk({ type: "done", stopReason: "toolUse" }, meta));
  assert.equal(doneTool.choices[0].finish_reason, "tool_calls");
  const err = parseFrame(openAiSseChunk({ type: "error", message: "401 未授权" }, meta));
  assert.equal(err.error.message, "401 未授权");
  assert.equal(openAiSseChunk({ type: "other" }, meta), "");
  // 非终态事件被忽略
  for (const t of ["start", "text_start", "text_end", "thinking_start", "thinking_end", "toolcall_delta"])
    assert.equal(mapPiAiEvent({ type: t }), null);
  assert.equal(mapPiAiEvent({ type: "text_delta", delta: "" }), null);
  // usage 映射：无 cacheRead 不出 prompt_tokens_details；缺 totalTokens 回退 input+output
  assert.deepEqual(mapUsage({ input: 2, output: 3, cacheRead: 0, cacheWrite: 0 }), { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 });
  assert.equal(mapUsage(null), undefined);
});

test("T27-7 probeConnection 4 协议分派：URL / 头 / 解析（mock fetch）", async () => {
  const calls = [];
  const mk = (payload) => async (url, opts) => {
    calls.push({ url, headers: opts.headers });
    return { ok: true, status: 200, json: async () => payload };
  };
  // openai-completions：GET {base}/models + Bearer
  calls.length = 0;
  assert.deepEqual(await probeConnection({ baseUrl: "https://gw.example/v1/", apiKey: "sk-1", api: "openai-completions", fetchImpl: mk({ data: [{ id: "a" }] }) }), ["a"]);
  assert.equal(calls[0].url, "https://gw.example/v1/models");
  assert.equal(calls[0].headers.Authorization, "Bearer sk-1");
  // openai-responses：GET {base}/models + Bearer
  calls.length = 0;
  assert.deepEqual(await probeConnection({ baseUrl: "https://gw.example/v1", apiKey: "sk-2", api: "openai-responses", fetchImpl: mk({ data: [{ id: "gpt-5" }] }) }), ["gpt-5"]);
  assert.equal(calls[0].url, "https://gw.example/v1/models");
  assert.equal(calls[0].headers.Authorization, "Bearer sk-2");
  // 旧签名（无 api）默认 openai-completions
  calls.length = 0;
  assert.deepEqual(await probeConnection({ baseUrl: "https://gw.example/v1", apiKey: "sk", fetchImpl: mk({ data: [{ id: "m" }] }) }), ["m"]);
  assert.equal(calls[0].headers.Authorization, "Bearer sk");
  // anthropic-messages：根不带 /v1
  calls.length = 0;
  assert.deepEqual(await probeConnection({ baseUrl: "https://api.anthropic.com", apiKey: "sk-ant", api: "anthropic-messages", fetchImpl: mk({ data: [{ id: "claude-x" }] }) }), ["claude-x"]);
  assert.equal(calls[0].url, "https://api.anthropic.com/v1/models?limit=1000");
  assert.equal(calls[0].headers["x-api-key"], "sk-ant");
  assert.equal(calls[0].headers["anthropic-version"], "2023-06-01");
  assert.ok(!("Authorization" in calls[0].headers));
  // anthropic-messages：根带 /v1 → 列表 URL 归一化（模型请求仍原样 baseUrl）
  calls.length = 0;
  assert.deepEqual(await probeConnection({ baseUrl: "https://gw.example/v1/", apiKey: "k", api: "anthropic-messages", fetchImpl: mk({ data: [{ id: "c" }] }) }), ["c"]);
  assert.equal(calls[0].url, "https://gw.example/v1/models?limit=1000");
  // google-generative-ai：GET {base}/models?pageSize=1000 + x-goog-api-key；models[].name 去 models/；过滤非 generateContent
  calls.length = 0;
  const gem = await probeConnection({
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/", apiKey: "gk", api: "google-generative-ai",
    fetchImpl: mk({ models: [
      { name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"] },
      { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
      { name: "models/gemini-flash", supportedGenerationMethods: ["generateContent"] },
    ] }),
  });
  assert.deepEqual(gem, ["gemini-2.5-pro", "gemini-flash"]);
  assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000");
  assert.equal(calls[0].headers["x-goog-api-key"], "gk");
  assert.ok(!("Authorization" in calls[0].headers));
  await assert.rejects(() => probeConnection({
    baseUrl: "https://generativelanguage.googleapis.com/v1beta", apiKey: "gk", api: "google-generative-ai",
    fetchImpl: mk({ models: [{ name: "models/embed", supportedGenerationMethods: ["embedContent"] }] }),
  }), /未返回模型列表/);
  // 增强型网关 models 富对象（对象键=请求 id）
  assert.deepEqual(await probeConnection({ baseUrl: "https://gw.example/v1", api: "openai-responses", fetchImpl: mk({ models: { "gpt-x": { id: "canonical" }, note: "x" } }) }), ["gpt-x"]);
  // 不支持协议
  await assert.rejects(() => probeConnection({ baseUrl: "https://gw.example/v1", api: "bedrock-converse-stream", fetchImpl: mk({}) }), /不支持的 API 协议/);
});

test("T27-8 接线静态断言：server 分派/旧直通保留、UI 4 选项与 probe api、未新增依赖", () => {
  const server = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
  const ui = fs.readFileSync(path.join(consoleDir, "public/model-connections-ui.js"), "utf8");
  const bridge = fs.readFileSync(path.join(consoleDir, "llm-piai.mjs"), "utf8");
  const pkg = JSON.parse(fs.readFileSync(path.join(consoleDir, "package.json"), "utf8"));
  assert.ok(bridge.includes('DEFAULT_PI_AI_DIR = "/opt/harness/node_modules/@earendil-works/pi-ai"'), "桥默认路径指向镜像内 /opt/harness");
  assert.ok(!/from\s+["']@earendil-works\/pi-ai/.test(bridge), "不静态 import pi-ai（动态 pathToFileURL）");
  assert.ok(server.includes('import { streamChat, openAiSseChunk } from "./llm-piai.mjs";'), "server 引入薄桥");
  assert.ok(server.includes('return await proxyPiAiChat(res, target.connection, target.model, b);'), "chat 非 openai-completions 走 pi-ai 桥");
  assert.ok(server.includes("connectionChatUrl(target.connection)"), "openai-completions 旧直通保留");
  assert.ok(server.includes('api: b.api || prev?.api || "openai-completions"'), "probe 按协议分派并兼容旧请求");
  assert.ok(server.includes('Content-Type": "text/event-stream; charset=utf-8"'), "SSE 响应头");
  for (const [label, value] of [["OpenAI Chat Completions", "openai-completions"], ["OpenAI Responses", "openai-responses"], ["Anthropic Messages", "anthropic-messages"], ["Gemini API", "google-generative-ai"]])
    assert.ok(ui.includes(`["${label}", "${value}"]`), "UI 下拉含 DSH 标签：" + label);
  assert.ok(ui.includes('api: apiSelect.value,'), "UI probe 带 api");
  assert.equal(pkg.dependencies, undefined, "console 未新增 npm 依赖");
});

// T2.10：协议清单从 DSH 插件 supportedProtocols() 派生（失败回退 PI_AI_APIS，缓存一次）。
test("T210-1 resolveProtocols：DSH 插件缺失/抛错/无效返回 → 回退 PI_AI_APIS 4 项", async () => {
  const plugins = path.join(fakeDir, "dsh-plugins");
  fs.mkdirSync(plugins, { recursive: true });
  assert.deepEqual(await resolveProtocols(path.join(fakeDir, "no-such-dsh-plugin", "index.mjs")), PI_AI_APIS);
  const throwing = path.join(plugins, "throwing.mjs");
  fs.writeFileSync(throwing, 'throw new Error("dsh-llm-pi-ai 加载爆炸");\n');
  assert.deepEqual(await resolveProtocols(throwing), PI_AI_APIS);
  const empty = path.join(plugins, "empty.mjs");
  fs.writeFileSync(empty, "export const supportedProtocols = () => [];\n");
  assert.deepEqual(await resolveProtocols(empty), PI_AI_APIS);
  const notFunction = path.join(plugins, "not-function.mjs");
  fs.writeFileSync(notFunction, "export const supportedProtocols = 42;\n");
  assert.deepEqual(await resolveProtocols(notFunction), PI_AI_APIS);
});

test("T210-2 resolveProtocols：从 DSH 插件 supportedProtocols() 派生并缓存（仅调用一次）", async () => {
  const plugins = path.join(fakeDir, "dsh-plugins");
  fs.mkdirSync(plugins, { recursive: true });
  const derived = path.join(plugins, "derived.mjs");
  fs.writeFileSync(derived, `
globalThis.__t210PluginLoads = (globalThis.__t210PluginLoads || 0) + 1;
const PROTOCOLS = ["openai-completions", "anthropic-messages", "custom-protocol"];
export function supportedProtocols() {
  globalThis.__t210SupportedCalls = (globalThis.__t210SupportedCalls || 0) + 1;
  return PROTOCOLS;
}
`);
  try {
    const expected = ["openai-completions", "anthropic-messages", "custom-protocol"];
    assert.deepEqual(await resolveProtocols(derived), expected);
    assert.deepEqual(await resolveProtocols(derived), expected);
    assert.equal(globalThis.__t210PluginLoads, 1, "插件模块仅加载一次");
    assert.equal(globalThis.__t210SupportedCalls, 1, "supportedProtocols() 结果缓存，仅调用一次");
  } finally {
    delete globalThis.__t210PluginLoads;
    delete globalThis.__t210SupportedCalls;
  }
});

test("T210-3 streamChat 使用 resolveProtocols 派生清单：缺插件回退可用，派生清单外协议被拒", async () => {
  const prevStream = globalThis.__t27Stream;
  delete globalThis.__t27Stream;
  try {
    const events = await collect(streamChat(
      makeConn("anthropic-messages", { baseUrl: "https://api.anthropic.com" }),
      "claude-x",
      [{ role: "user", content: "hi" }],
      { piAiDir: fakeDir, dshPluginPath: path.join(fakeDir, "no-such-dsh-plugin", "index.mjs") },
    ));
    assert.equal(events.at(-1).type, "done");
  } finally {
    if (prevStream === undefined) delete globalThis.__t27Stream;
    else globalThis.__t27Stream = prevStream;
  }
  const plugins = path.join(fakeDir, "dsh-plugins");
  fs.mkdirSync(plugins, { recursive: true });
  const subset = path.join(plugins, "subset.mjs");
  fs.writeFileSync(subset, 'export function supportedProtocols() { return ["openai-completions"]; }\n');
  await assert.rejects(
    () => collect(streamChat(
      makeConn("anthropic-messages", { baseUrl: "https://api.anthropic.com" }),
      "claude-x",
      [{ role: "user", content: "hi" }],
      { piAiDir: fakeDir, dshPluginPath: subset },
    )),
    /不支持的模型连接协议：anthropic-messages/,
  );
});

test("T210-4 真实 DSH 插件 supportedProtocols() 与 PI_AI_APIS 相等（无 /opt/harness 条件跳过）", async (t) => {
  if (!fs.existsSync(DEFAULT_DSH_LLM_PI_AI_PLUGIN)) {
    t.skip(`本机无 ${DEFAULT_DSH_LLM_PI_AI_PLUGIN}（不在面板容器内）→ 条件跳过；容器内执行必跑`);
    return;
  }
  const mod = await import(pathToFileURL(DEFAULT_DSH_LLM_PI_AI_PLUGIN).href);
  assert.equal(typeof mod.supportedProtocols, "function", "DSH 插件导出 supportedProtocols");
  assert.deepEqual(await mod.supportedProtocols(), PI_AI_APIS);
  assert.deepEqual(await resolveProtocols(DEFAULT_DSH_LLM_PI_AI_PLUGIN), PI_AI_APIS);
});
