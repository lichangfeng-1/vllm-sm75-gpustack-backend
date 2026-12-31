// PANEL-v32（Q173/Q174/Q176/Q177）：模型接入配置卡片（model-card）＝API 信息＋备注的唯一增删改入口。
// 契约：模型接入配置卡片数据形态（见 publicCard 等）；纯函数模块（无 fs/写死网络），store 仅用 get/list/put/remove，fetch 可注入。
// Key 值只留在 store 内；对外只用 publicCard()（只回 hasKey，绝不回明文）。
import crypto from "node:crypto";
import { selectProbeFrame } from "./probe-summary.mjs";

export const CARD_KIND = "model-card";
export const CARD_APIS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
export const UNCONFIGURED_MESSAGE = "未配置：去设置→模型接入填写";
export const CARD_NAME_MAX = 64;
export const CARD_NOTE_MAX = 2000;

function cardError(code, message, status = 400) {
  const e = new Error(message);
  e.code = code;
  e.status = status;
  return e;
}

function cleanText(value, max) {
  return String(value ?? "").trim().slice(0, max);
}

function normalizeBaseUrl(raw) {
  const baseUrl = String(raw ?? "").trim().replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw cardError("invalid-base-url", "基础 URL 无效，例如 http://host:port/v1");
  }
  if (!["http:", "https:"].includes(parsed.protocol))
    throw cardError("invalid-base-url", "基础 URL 仅支持 http/https");
  return baseUrl;
}

export function publicCard(card) {
  if (!card || typeof card !== "object") return null;
  return {
    id: card.id,
    name: card.name || card.id,
    api: card.api || "openai-completions",
    baseUrl: card.baseUrl || "",
    model: card.model || "",
    models: Array.isArray(card.models) ? [...card.models] : card.model ? [card.model] : [],
    hasKey: !!card.apiKey,
    note: typeof card.note === "string" ? card.note : "",
    noteAuto: card.noteAuto !== false,
    validatedAt: Number.isFinite(card.validatedAt) ? card.validatedAt : null,
    validateState: card.validateState || "unverified",
    isDefault: !!card.isDefault,
    engine: typeof card.engine === "string" ? card.engine : "",
    source: card.source || "manual",
  };
}

export function listCards(store) {
  return typeof store?.list === "function" ? store.list(CARD_KIND) : [];
}

// 默认卡：isDefault=true 的唯一一张；若历史数据缺失标记则取排序第一张（读取自愈不写盘）。
export function defaultCard(store) {
  const cards = listCards(store);
  if (!cards.length) return null;
  return cards.find((c) => c && c.isDefault) || cards[0];
}

function ensureSingleDefault(store) {
  const cards = listCards(store);
  if (!cards.length) return;
  const defs = cards.filter((c) => c && c.isDefault);
  if (defs.length === 1) return;
  const keep = defs.length > 1 ? defs[0].id : cards[0].id;
  for (const card of cards) {
    const want = card.id === keep;
    if (!!card.isDefault !== want) store.put(CARD_KIND, card.id, { ...card, isDefault: want });
  }
}

// 迁移：已有 model-connection 条目转卡片（同 id 已存在卡则跳过；旧记录保留不删，不丢）。
export function migrateConnectionsToCards(store) {
  const connections = typeof store?.list === "function" ? store.list("model-connection") : [];
  let migrated = 0;
  for (const conn of connections) {
    if (!conn || !conn.id) continue;
    if (store.get(CARD_KIND, conn.id)) continue;
    const models = Array.isArray(conn.models) ? conn.models.filter(Boolean) : [];
    const card = {
      id: conn.id,
      name: conn.name || conn.id,
      api: CARD_APIS.includes(conn.api) ? conn.api : "openai-completions",
      baseUrl: conn.baseUrl || "",
      model: models[0] || "",
      models,
      ...(conn.apiKey ? { apiKey: conn.apiKey } : {}),
      note: "",
      noteAuto: true,
      validatedAt: null,
      validateState: "migrated",
      isDefault: false,
      engine: "",
      source: "migrated",
    };
    store.put(CARD_KIND, card.id, card);
    migrated += 1;
  }
  if (listCards(store).length) ensureSingleDefault(store);
  return { migrated };
}

// GET {baseUrl}/models（OpenAI 兼容）→ 模型 id 列表；失败抛可读错误（带 code：401/404/unreachable/models-empty）。
export async function probeCardModels({ baseUrl, apiKey = "", fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const url = normalizeBaseUrl(baseUrl) + "/models";
  if (typeof fetchImpl !== "function") throw cardError("no-fetch", "当前环境无法发起模型端点校验", 500);
  const headers = {};
  if (apiKey) headers.Authorization = "Bearer " + apiKey;
  let r;
  try {
    r = await fetchImpl(url, {
      headers,
      signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  } catch (error) {
    throw cardError("unreachable", "无法连接模型端点：" + (error?.message || error), 400);
  }
  if (!r || !r.ok) {
    const status = Number(r?.status || 0);
    if (status === 401 || status === 403)
      throw cardError("unauthorized", "模型端点鉴权失败（HTTP " + status + "）", 400);
    throw cardError(status ? String(status) : "http-error", "模型端点校验失败：HTTP " + (status || "?"), 400);
  }
  let data;
  try {
    data = await r.json();
  } catch {
    throw cardError("invalid-json", "模型端点未返回 JSON 模型列表", 400);
  }
  let ids = [];
  if (Array.isArray(data?.data)) ids = data.data.map((m) => String(m?.id ?? "")).filter(Boolean);
  else if (Array.isArray(data?.models)) ids = data.models.map((m) => String(m?.id ?? m ?? "")).filter(Boolean);
  else if (data?.models && typeof data.models === "object")
    ids = Object.keys(data.models).filter(Boolean);
  ids = [...new Set(ids)];
  if (!ids.length) throw cardError("models-empty", "模型端点未返回模型列表", 400);
  return ids;
}

function normalizeCardInput(input, previous = null) {
  const raw = input && typeof input === "object" ? input : {};
  let id = String(raw.id ?? previous?.id ?? "").trim().toLowerCase();
  if (!id) id = "card-" + crypto.randomUUID().slice(0, 8);
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id))
    throw cardError("invalid-id", "卡片 ID 仅允许小写字母、数字和连字符（≤48 位）");
  const name = cleanText(raw.name ?? previous?.name ?? id, CARD_NAME_MAX + 1);
  if (!name) throw cardError("invalid-name", "请填写卡片名称");
  if (name.length > CARD_NAME_MAX) throw cardError("invalid-name", "卡片名称最多 64 个字符");
  const api = String(raw.api ?? previous?.api ?? "openai-completions").trim();
  if (!CARD_APIS.includes(api)) throw cardError("invalid-api", "不支持的 API 协议：" + api);
  const baseUrl = normalizeBaseUrl(raw.baseUrl ?? previous?.baseUrl ?? "");
  const model = cleanText(raw.model ?? previous?.model ?? "", 201);
  if (!model) throw cardError("model-missing", "请填写或选择模型名称");
  if (model.length > 200 || /[\s\x00-\x1f]/.test(model))
    throw cardError("invalid-model", "模型 ID 不能含空白或控制字符（≤200）");
  let apiKey = previous?.apiKey || "";
  if (raw.clearKey === true) apiKey = "";
  if (typeof raw.apiKey === "string" && raw.apiKey.trim() !== "") {
    const key = raw.apiKey.trim();
    if (key.length > 512 || /[\s\x00-\x1f]/.test(key)) throw cardError("invalid-key", "API Key 格式无效");
    apiKey = key;
  }
  const engine = cleanText(raw.engine ?? previous?.engine ?? "", 200);
  return { id, name, api, baseUrl, model, apiKey, engine, raw };
}

// 保存/更新卡片：先校验 GET {baseUrl}/models 且 model 在列表（原子——失败不覆盖旧值）；
// 成功后写 validatedAt/validateState/models；首张卡自动为默认；key 留空沿用旧值。
export async function saveCard(store, input, { fetchImpl = globalThis.fetch, frameState = null, env = process.env, now = () => Date.now() } = {}) {
  const previous = input && input.id ? store.get(CARD_KIND, String(input.id).trim().toLowerCase()) : null;
  const next = normalizeCardInput(input, previous);
  const models = await probeCardModels({ baseUrl: next.baseUrl, apiKey: next.apiKey, fetchImpl });
  if (!models.includes(next.model)) {
    const hint = models.slice(0, 5).join("、") + (models.length > 5 ? "…" : "");
    throw cardError("model-missing", "模型不在端点模型列表中（model-missing）：" + next.model + "；可用：" + hint);
  }
  const cards = listCards(store);
  const raw = next.raw;
  const wantAutoNote = raw.noteAuto === true || (raw.noteAuto === undefined && raw.note === undefined)
    ? previous?.noteAuto !== false || raw.noteAuto === true
    : false;
  let note = previous?.note || "";
  let noteAuto = previous ? previous.noteAuto !== false : true;
  if (raw.noteAuto === true) {
    noteAuto = true;
    note = noteFromFrame(frameState, { model: next.model, env }) || previous?.note || "";
  } else if (raw.noteAuto === false || typeof raw.note === "string") {
    noteAuto = false;
    note = cleanText(raw.note ?? previous?.note ?? "", CARD_NOTE_MAX);
  } else if (wantAutoNote) {
    note = noteFromFrame(frameState, { model: next.model, env }) || "";
  }
  const card = {
    id: next.id,
    name: next.name,
    api: next.api,
    baseUrl: next.baseUrl,
    model: next.model,
    models: models.slice(0, 200),
    ...(next.apiKey ? { apiKey: next.apiKey } : {}),
    note: cleanText(note, CARD_NOTE_MAX),
    noteAuto,
    validatedAt: now(),
    validateState: "valid",
    // PANEL-v34（Q187）：表单「设为默认卡片」勾选（isDefault:true）对已有卡同样生效；未显式 true 时保持原默认态。
    isDefault: raw.isDefault === true ? true : previous ? !!previous.isDefault : cards.length === 0,
    engine: next.engine,
    source: previous?.source || "manual",
  };
  if (raw.isDefault === true) {
    for (const other of cards)
      if (other.id !== card.id && other.isDefault) store.put(CARD_KIND, other.id, { ...other, isDefault: false });
  }
  store.put(CARD_KIND, card.id, card);
  ensureSingleDefault(store);
  return card;
}

export function setDefaultCard(store, id) {
  const key = String(id ?? "").trim().toLowerCase();
  if (!key) throw cardError("invalid-id", "缺少卡片 ID");
  const target = store.get(CARD_KIND, key);
  if (!target) throw cardError("unknown-card", "配置卡片不存在：" + key);
  for (const card of listCards(store)) {
    const want = card.id === key;
    if (!!card.isDefault !== want) store.put(CARD_KIND, card.id, { ...card, isDefault: want });
  }
  return publicCard(store.get(CARD_KIND, key));
}

export function deleteCard(store, id) {
  const key = String(id ?? "").trim().toLowerCase();
  if (!key) throw cardError("invalid-id", "缺少卡片 ID");
  const existed = !!store.get(CARD_KIND, key);
  if (existed) store.remove(CARD_KIND, key);
  ensureSingleDefault(store);
  return { deleted: existed };
}

// 恢复自动生成备注：按当前探针帧（engine.args 白名单）重算 note 并标记 noteAuto=true。
export function autoNoteCard(store, id, state, { env = process.env } = {}) {
  const key = String(id ?? "").trim().toLowerCase();
  const card = store.get(CARD_KIND, key);
  if (!card) throw cardError("unknown-card", "配置卡片不存在：" + key);
  const next = { ...card, note: noteFromFrame(state, { model: card.model, env }), noteAuto: true };
  store.put(CARD_KIND, key, next);
  return next;
}

function cardTargetUnavailable(reason, extra = {}) {
  const message =
    reason === "unconfigured"
      ? UNCONFIGURED_MESSAGE
      : reason === "unknown-card"
        ? "配置卡片不存在，请到设置→模型接入重新选择"
        : reason === "invalid-base-url"
          ? "配置卡片的 Base URL 无效"
          : "配置卡片的模型配置不可用";
  return { available: false, reason, message, ...extra };
}

// 解析卡片 → OpenAI 兼容 target（服务端内部使用，含 apiKey；绝不进 publicState）。
// 不传 cardId → 默认卡；无任何卡 → {available:false, reason:"unconfigured", message:UNCONFIGURED_MESSAGE}。
export function resolveCardTarget(store, { cardId } = {}) {
  const id = String(cardId ?? "").trim().toLowerCase();
  const card = id ? store?.get?.(CARD_KIND, id) : defaultCard(store);
  if (!card) return cardTargetUnavailable(id ? "unknown-card" : "unconfigured");
  const api = card.api || "openai-completions";
  if (api !== "openai-completions")
    return cardTargetUnavailable("test-requires-openai", { provider: card.id, name: card.name || card.id, api });
  let baseUrl = "";
  try {
    baseUrl = normalizeBaseUrl(card.baseUrl);
  } catch {
    return cardTargetUnavailable("invalid-base-url", { provider: card.id, name: card.name || card.id });
  }
  if (!card.model) return cardTargetUnavailable("invalid-model", { provider: card.id, name: card.name || card.id });
  return {
    available: true,
    api,
    baseUrl,
    model: card.model,
    provider: card.id,
    name: card.name || card.id,
    apiKey: card.apiKey || "",
    hasKey: !!card.apiKey,
    cardId: card.id,
    source: "card",
    note: card.note || "",
    noteAuto: card.noteAuto !== false,
  };
}

// 给 UI/落盘的卡片状态（无 apiKey 明文）。
export function cardsPublicState(store) {
  const cards = listCards(store).map(publicCard);
  const def = defaultCard(store);
  const target = resolveCardTarget(store);
  return {
    cards,
    defaultCardId: def?.id || null,
    cardDefault: target.available
      ? {
          available: true,
          id: def.id,
          cardId: def.id,
          name: def.name || def.id,
          api: target.api,
          baseUrl: target.baseUrl,
          model: target.model,
          models: Array.isArray(def.models) ? [...def.models] : [target.model],
          hasKey: !!def.apiKey,
          note: def.note || "",
          noteAuto: def.noteAuto !== false,
          validatedAt: Number.isFinite(def.validatedAt) ? def.validatedAt : null,
          validateState: def.validateState || "valid",
          isDefault: true,
        }
      : { available: false, reason: target.reason || "unconfigured", message: target.message || UNCONFIGURED_MESSAGE },
  };
}

// ---------- 备注模板（D）：探针启动参数（r5/r6 起优先 engine.startup.args；旧帧回退 engine.args）→ 统一 note ----------
// 例：{arch} · TP{tp}/EP{ep}/DCP{dcp}/DP{dp} · {quant} · KV {kv} · {model} · {mem}MHz
// 参数只取白名单 flag（含 r6b 实际 argv 的短名别名 --tp/--ep/--dcp/--dp/--quant）；缺失段整段省略；无 args → 返回 ""（容错空，记录名回退 model）。
export const NOTE_ARG_WHITELIST = Object.freeze({
  tp: ["--tensor-parallel-size", "--tp"],
  ep: ["--expert-parallel-size", "--enable-expert-parallel-size", "--ep"],
  dcp: ["--decode-context-parallel-size", "--dcp"],
  dp: ["--data-parallel-size", "--dp"],
  quant: ["--quantization", "--quant"],
  kv: ["--kv-cache-dtype"],
  arch: ["--arch", "--model-arch"],
});

function readFlag(args, names) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (typeof a !== "string") continue;
    for (const name of names) {
      if (a === name) {
        const next = args[i + 1];
        return typeof next === "string" && !next.startsWith("--") ? next : "";
      }
      if (a.startsWith(name + "=")) return a.slice(name.length + 1);
    }
  }
  return "";
}

export function noteFromFrame(state, { model = "", engine_id, env = process.env } = {}) {
  const selected = selectProbeFrame(state, { env, engine_id: engine_id || undefined });
  const frame = selected && selected.frame;
  if (!frame || typeof frame !== "object") return "";
  const eng = frame.engine && typeof frame.engine === "object" ? frame.engine : {};
  // PANEL-v38（UI-W2FIX/I1）：r5/r6 起探针帧把启动参数放在 engine.startup.args（帧 engine 无 args）；
  // 优先 startup.args，回退旧帧 engine.args；两者皆空 → ""（容错，记录名回退 model）。
  const startupArgs = eng.startup && typeof eng.startup === "object" && Array.isArray(eng.startup.args) ? eng.startup.args : null;
  const args = (startupArgs || (Array.isArray(eng.args) ? eng.args : [])).map(String);
  if (!args.length) return "";
  const v = (key) => readFlag(args, NOTE_ARG_WHITELIST[key]).trim();
  const tp = v("tp"), ep = v("ep"), dcp = v("dcp"), dp = v("dp");
  const quant = v("quant"), kv = v("kv"), arch = v("arch") || cleanText(eng.arch || eng.model_arch || "", 64);
  const mod = cleanText(model || eng.model || (Array.isArray(frame.model_access?.models) ? frame.model_access.models[0] : "") || "", 200);
  const mems = Array.isArray(frame.gpus)
    ? frame.gpus.map((g) => Number(g?.mem_mhz)).filter((n) => Number.isFinite(n) && n > 0)
    : [];
  const mem = mems.length ? Math.round(Math.max(...mems)) : null;
  const parts = [];
  if (arch) parts.push(arch);
  const parallel = [tp && "TP" + tp, ep && "EP" + ep, dcp && "DCP" + dcp, dp && "DP" + dp].filter(Boolean);
  if (parallel.length) parts.push(parallel.join("/"));
  if (quant) parts.push(quant);
  if (kv) parts.push("KV " + kv);
  if (mod) parts.push(mod);
  if (mem != null) parts.push(mem + "MHz");
  return parts.join(" · ");
}

// 测试记录/对照名统一：`时间 · note · 题包/并发`；note 空回退 model。
export function benchmarkRecordName({ time, note = "", model = "", suite = "", concurrency = "" } = {}) {
  let stamp = "";
  if (typeof time === "string") stamp = time.trim();
  else if (typeof time === "number" && Number.isFinite(time)) {
    const d = new Date(time);
    if (!Number.isNaN(d.getTime())) {
      const p = (n) => String(n).padStart(2, "0");
      stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }
  } else if (time instanceof Date && !Number.isNaN(time.getTime())) {
    const p = (n) => String(n).padStart(2, "0");
    stamp = `${time.getFullYear()}-${p(time.getMonth() + 1)}-${p(time.getDate())} ${p(time.getHours())}:${p(time.getMinutes())}`;
  }
  const title = cleanText(note, 260) || cleanText(model, 120);
  const extra = [cleanText(suite, 60), concurrency === "" || concurrency == null ? "" : String(concurrency).trim()]
    .filter(Boolean)
    .join("/");
  return [stamp, title, extra].filter(Boolean).join(" · ");
}
