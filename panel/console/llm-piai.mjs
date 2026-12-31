// T2.7 模型连接协议执行层：复用镜像内 DSH 同款 @earendil-works/pi-ai（v1.11.0，/opt/harness/node_modules）。
// T2.10 协议清单优先从 DSH 插件 dsh-llm-pi-ai 的 supportedProtocols() 派生（失败回退静态常量 PI_AI_APIS）。
// 不自写协议；本模块只做两处薄转换：面板消息 → pi-ai Model/Context；pi-ai 事件 → OpenAI chat.completion.chunk SSE。
// 不新增 npm 依赖：按绝对路径 pathToFileURL 动态 import（dist/index.js 的 normalizeContext＋dist/api/<api>.js 的 stream）。
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// 静态回退常量：与 DSH 模型设置 UI（PROTOCOL_LABEL_KEYS）同序的 4 协议（api id 即 pi-ai dist/api/<id>.js 文件名）。
// 运行时协议集由 resolveProtocols() 从 DSH 插件派生，插件缺失/异常时回退本常量。
export const PI_AI_APIS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
export const DEFAULT_PI_AI_DIR = "/opt/harness/node_modules/@earendil-works/pi-ai";
export const DEFAULT_DSH_LLM_PI_AI_PLUGIN = "/opt/harness/node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js";
// 连接只填模型 ID（无容量字段）：上下文 128K、输出上限 8K（anthropic max_tokens 必填，取常见安全值）。
export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_TOKENS = 8_192;
const MISSING = "模型连接协议栈不可用：/opt/harness 缺少 @earendil-works/pi-ai";
const resolvedProtocolsCache = new Map();

// 派生协议清单：动态 import DSH 插件 → supportedProtocols()（数组）；插件缺失、加载抛错或返回无效 → 回退 PI_AI_APIS。
// 按插件路径缓存（进程内一次）；测试/零卡可用 options.dshPluginPath 或 env SM75_DSH_LLM_PI_AI_PLUGIN 指向假插件。
export async function resolveProtocols(pluginFile = process.env.SM75_DSH_LLM_PI_AI_PLUGIN || DEFAULT_DSH_LLM_PI_AI_PLUGIN) {
  const key = String(pluginFile ?? "");
  if (resolvedProtocolsCache.has(key)) return resolvedProtocolsCache.get(key);
  let protocols = [...PI_AI_APIS];
  try {
    if (key && fs.existsSync(key)) {
      const mod = await import(pathToFileURL(key).href);
      if (typeof mod?.supportedProtocols === "function") {
        const list = await mod.supportedProtocols();
        const clean = Array.isArray(list)
          ? [...new Set(list.filter((p) => typeof p === "string" && p.trim()).map((p) => p.trim()))]
          : [];
        if (clean.length) protocols = clean;
      }
    }
  } catch {
    protocols = [...PI_AI_APIS];
  }
  resolvedProtocolsCache.set(key, protocols);
  return protocols;
}

// 面板连接 → pi-ai Model（types.d.ts:671-720 Model<Api>）。baseUrl 原样交给 pi-ai（anthropic 根不带 /v1；gemini 含版本段）。
export function buildModel(connection, modelId, protocols = PI_AI_APIS) {
  const api = String(connection?.api || "openai-completions").trim();
  if (!protocols.includes(api)) throw Error("不支持的模型连接协议：" + api);
  const id = String(modelId ?? "").trim();
  if (!id) throw Error("缺少模型 ID");
  const baseUrl = String(connection?.baseUrl || "").trim().replace(/\/+$/, "");
  if (!baseUrl) throw Error("缺少基础 URL");
  return {
    id,
    name: id,
    api,
    provider: String(connection?.id || "panel"),
    baseUrl,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    maxTokens: DEFAULT_MAX_TOKENS,
  };
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (typeof b === "string" ? b : b?.type === "text" ? String(b.text ?? "") : ""))
    .filter(Boolean)
    .join("\n");
}

// 面板 messages（{role,content}，含旧会话纯字符串）→ pi-ai Context（types.d.ts:584）。
// system/developer 合并为 systemPrompt（DSH 同样以 "\n\n" 连接）；历史 assistant 按 pi-ai AssistantMessage 形状构造，
// api 用 "dsh-foreign"（与 DSH 同法：非本模型响应只保留文本，不带思考签名）。
export function buildContext(messages) {
  const system = [];
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    const role = m?.role;
    const text = messageText(m?.content);
    if (!text) continue;
    if (role === "system" || role === "developer") {
      system.push(text);
    } else if (role === "user") {
      out.push({ role: "user", content: text, timestamp: Date.now() });
    } else if (role === "assistant") {
      out.push({
        role: "assistant",
        content: [{ type: "text", text }],
        api: "dsh-foreign",
        provider: "",
        model: "",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "stop",
        timestamp: Date.now(),
      });
    }
  }
  return { ...(system.length ? { systemPrompt: system.join("\n\n") } : {}), messages: out };
}

export function mapUsage(u) {
  if (!u || typeof u !== "object") return undefined;
  const input = Number(u.input) || 0;
  const output = Number(u.output) || 0;
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: Number(u.totalTokens) || input + output,
    ...(Number(u.cacheRead) > 0 ? { prompt_tokens_details: { cached_tokens: Number(u.cacheRead) } } : {}),
  };
}

// pi-ai AssistantMessageEvent → 归一事件（text / thinking / done / error）；start、*_start、*_end、toolcall_* 忽略。
export function mapPiAiEvent(ev) {
  if (!ev || typeof ev !== "object") return null;
  if (ev.type === "text_delta" && typeof ev.delta === "string" && ev.delta)
    return { type: "text", delta: ev.delta };
  if (ev.type === "thinking_delta" && typeof ev.delta === "string" && ev.delta)
    return { type: "thinking", delta: ev.delta };
  if (ev.type === "done") {
    const m = ev.message || {};
    return { type: "done", stopReason: m.stopReason || ev.reason || "stop", usage: mapUsage(m.usage) };
  }
  if (ev.type === "error") {
    const m = ev.error || {};
    return { type: "error", message: m.errorMessage || "模型连接返回错误" };
  }
  return null;
}

// 归一事件 → OpenAI chat.completion.chunk SSE 帧（app.js 既有的 choices[0].delta / usage / error 解析）。
export function openAiSseChunk(event, meta = {}) {
  const base = {
    id: meta.id || "chatcmpl-panel",
    object: "chat.completion.chunk",
    created: meta.created ?? 0,
    model: meta.model || "",
  };
  if (event?.type === "text" || event?.type === "thinking") {
    const delta = event.type === "text" ? { content: event.delta } : { reasoning_content: event.delta };
    return "data: " + JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] }) + "\n\n";
  }
  if (event?.type === "done") {
    const finish = event.stopReason === "length" ? "length" : event.stopReason === "toolUse" ? "tool_calls" : "stop";
    return "data: " + JSON.stringify({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: finish }],
      ...(event.usage ? { usage: event.usage } : {}),
    }) + "\n\n";
  }
  if (event?.type === "error")
    return "data: " + JSON.stringify({ error: { message: event.message || "模型连接返回错误" } }) + "\n\n";
  return "";
}

// 流式调用：取协议清单（DSH 插件派生，回退 PI_AI_APIS）→ 加载 pi-ai（缺件/缺导出直接抛清楚错误）→ normalizeContext
// → api.stream(model, context, {apiKey,signal,...}) → 逐个产出归一事件。流内错误以 {type:"error"} 产出；流异常结束（无 done/error）补 error。
export async function* streamChat(connection, modelId, messages, options = {}) {
  const protocols = await resolveProtocols(options.dshPluginPath);
  const model = buildModel(connection, modelId, protocols);
  const base = options.piAiDir || process.env.SM75_PI_AI_DIR || DEFAULT_PI_AI_DIR;
  const indexFile = path.join(base, "dist", "index.js");
  const apiFile = path.join(base, "dist", "api", model.api + ".js");
  if (!fs.existsSync(indexFile) || !fs.existsSync(apiFile))
    throw Error(`${MISSING}（${base}）`);
  let index, apiMod;
  try {
    index = await import(pathToFileURL(indexFile).href);
    apiMod = await import(pathToFileURL(apiFile).href);
  } catch (e) {
    throw Error(`模型连接协议栈加载失败：@earendil-works/pi-ai（${e?.message || e}）`);
  }
  if (typeof index.normalizeContext !== "function" || typeof apiMod.stream !== "function")
    throw Error(`${MISSING}（缺少 normalizeContext/stream 导出）`);
  const context = index.normalizeContext(buildContext(messages));
  const callOptions = {
    ...(connection?.apiKey ? { apiKey: connection.apiKey } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(Number.isFinite(options.temperature) ? { temperature: options.temperature } : {}),
    ...(Number.isFinite(options.maxTokens) ? { maxTokens: options.maxTokens } : {}),
    maxRetries: 0,
  };
  let raw;
  try {
    raw = apiMod.stream(model, context, callOptions);
  } catch (e) {
    yield { type: "error", message: e?.message || String(e) };
    return;
  }
  let terminal = false;
  try {
    for await (const ev of raw) {
      const mapped = mapPiAiEvent(ev);
      if (!mapped) continue;
      yield mapped;
      if (mapped.type === "done" || mapped.type === "error") { terminal = true; return; }
    }
  } catch (e) {
    yield { type: "error", message: options.signal?.aborted ? "已停止" : (e?.message || String(e)) };
    return;
  }
  if (!terminal) yield { type: "error", message: "模型连接协议栈流意外结束（未收到 done/error 事件）" };
}
