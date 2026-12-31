// T2.6 external（GPUStack 托管）形态隐藏「本机模型 API（对外客户端接入）」：
// 前端隐藏区块/按钮/弹窗且不调用 /console-api/api-access；后端 /api/api-access* 明确拒绝；
// unifiedProfile 不再强改 external profile 的 port/args；standalone 单容器形态保持不变。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const serverSrc = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
const appSrc = fs.readFileSync(path.join(consoleDir, "public/app.js"), "utf8");
const html = fs.readFileSync(path.join(consoleDir, "public/index.html"), "utf8");
const apiAccessUiSrc = fs.readFileSync(path.join(consoleDir, "public/api-access-ui.js"), "utf8");
const standaloneSrc = fs.readFileSync(path.join(consoleDir, "standalone.mjs"), "utf8");

test("T2.6 server：/api/api-access* 在 external 下 409 拒绝且文案明确（GET/POST/reveal 同拒）", () => {
  const start = serverSrc.indexOf('if (["/api/api-access", "/api/api-access/reveal"].includes(u.pathname)) {');
  assert.ok(start > 0, "server.mjs 应有 api-access 路由块");
  const end = serverSrc.indexOf('if (u.pathname === "/api/chat-models")', start);
  assert.ok(end > start, "应能定位 api-access 路由块结尾");
  const block = serverSrc.slice(start, end);
  const guardAt = block.indexOf("if (externalEngine)");
  assert.ok(guardAt >= 0, "路由块开头应有 external 守卫");
  assert.ok(
    block.includes('"GPUStack 托管形态请使用 GPUStack 的模型 API（面板不提供对外客户端接入）"'),
    "拒绝文案须含「GPUStack 托管形态请使用 GPUStack 的模型 API」",
  );
  assert.ok(block.includes(",409);"), "external 下返回 409 JSON");
  // 守卫必须先于读取 Key / reveal / POST 写 Key，确保三种请求都拒绝。
  assert.ok(guardAt < block.indexOf("configuredEngineKey()"), "守卫须先于 configuredEngineKey() 读取");
  assert.ok(guardAt < block.indexOf("u.pathname.endsWith('/reveal')"), "守卫须先于 reveal 分支");
  assert.ok(guardAt < block.indexOf('if (req.method === "POST")'), "守卫须先于 POST 写 Key 分支");
  // standalone 功能保留（未被误删）。
  assert.ok(block.includes("const saved = configuredEngineKey();"), "standalone 仍读取已保存 Key");
  assert.ok(block.includes("return json(res,{...details,key:b.source === 'saved' ? saved : active || saved});"), "standalone reveal 保留");
  assert.ok(block.includes("fs.writeFileSync(accessFile,JSON.stringify({key:b.key}),{mode:0o600});"), "standalone POST 保存 Key 保留");
});

test("T2.6 server：external 启动不创建/改写 api-access.json；engineKey 不依赖该文件", () => {
  const gateAt = serverSrc.indexOf("if (!externalEngineUrl) {");
  assert.ok(gateAt > 0, "accessFile 初始化应受 externalEngineUrl 门控");
  const gateEnd = serverSrc.indexOf("// GPUStack owns the engine process", gateAt);
  assert.ok(gateEnd > gateAt, "应能定位门控块结尾");
  const gate = serverSrc.slice(gateAt, gateEnd);
  assert.ok(gate.includes("if (!fs.existsSync(accessFile))"), "门控内仍是原 standalone 初始化");
  assert.ok(gate.includes("fs.writeFileSync(\n      accessFile,"), "门控内保留 standalone 首次写入");
  assert.ok(gate.includes("if (process.env.VLLM_API_KEY)"), "VLLM_API_KEY 同步也在门控内（external 不写文件）");
  assert.ok(
    serverSrc.includes('const externalEngineUrl = String(process.env.SM75_ENGINE_URL || "").trim().replace(/\\/+$/, "");'),
    "external 判据取 SM75_ENGINE_URL",
  );
  assert.ok(serverSrc.includes("const url = externalEngineUrl;"), "externalEngine 复用同一判据");
  // engineKey 在 external 下先命中 externalEngine.key / standalone.engine.apiKey（= external.key || key），
  // configuredEngineKey() 只是最后兜底，external 不会走到 api-access.json 读取。
  const engineKeyLine = "const engineKey = () => externalEngine?.key || standalone?.engine?.apiKey || configuredEngineKey();";
  assert.ok(serverSrc.includes(engineKeyLine), "engineKey 顺序应为 external.key → standalone.engine.apiKey → 文件兜底");
  assert.ok(standaloneSrc.includes("apiKey: this.external.key || key,"), "external 下 standalone.engine.apiKey = external.key || 面板 key");
  // 同族提醒：standalone 单容器（无 SM75_ENGINE_URL）仍走原有创建/读取逻辑。
  assert.ok(serverSrc.includes('const configuredEngineKey = () => {'), "standalone 的 configuredEngineKey 保留");
});

test("T2.6 unifiedProfile：external 不改 port/args（仅补 cacheRoot），standalone 仍强制 8000", () => {
  const start = serverSrc.indexOf("function unifiedProfile(input) {");
  assert.ok(start > 0, "server.mjs 应有 unifiedProfile");
  const end = serverSrc.indexOf("\nconst weightSizeCache", start);
  assert.ok(end > start, "应能定位 unifiedProfile 函数结尾");
  const block = serverSrc.slice(start, end);
  assert.ok(block.includes("if (!isExternalProfile(p)) {"), "8000 改写应受 !isExternalProfile(p) 保护");
  assert.ok(block.indexOf("p.port = 8000;") > block.indexOf("if (!isExternalProfile(p)) {"), "p.port=8000 位于非 external 分支内");
  assert.ok(block.indexOf('["--port", "8000"]') > block.indexOf("if (!isExternalProfile(p)) {"), "--port 8000 位于非 external 分支内");
  assert.ok(block.indexOf("p.cacheRoot = store.settings().cacheRoot;") < block.indexOf("if (!isExternalProfile(p)) {"), "cacheRoot 对外部/本地都补齐（validateProfile 需要）");

  // 直接在隔离作用域执行源码中的 unifiedProfile，验证 externals 不改写、standalone 照旧。
  const factory = new Function("standalone", "store", "isExternalProfile", `${block}\nreturn unifiedProfile;`);
  const storeStub = { settings: () => ({ cacheRoot: "/tmp/sm75-cache" }) };
  const isExt = (p) => p?.id === "gpustack-external";
  const unified = factory(true, storeStub, isExt);
  const extInput = {
    id: "gpustack-external",
    port: 40000,
    args: ["/var/lib/gpustack/cache/model_scope/Qwen/Qwen4-35B-A3B-FP8", "--served-model-name", "Qwen4-35B-A3B-FP8"],
    power: { mode: "pstate" },
  };
  const ext = unified(extInput);
  assert.equal(ext.port, 40000, "external port 保持 40000（不再强改 8000）");
  assert.deepEqual(ext.args, extInput.args, "external args 不得追加 --host/--port 8000");
  assert.equal(ext.cacheRoot, "/tmp/sm75-cache", "external 仍补齐 cacheRoot 供 validateProfile 使用");
  assert.equal(extInput.port, 40000, "不修改入参");

  const localInput = { id: "local-profile", port: 9000, args: ["/models/m"] };
  const local = unified(localInput);
  assert.equal(local.port, 8000, "standalone 单容器仍强制 port=8000");
  assert.deepEqual(local.args, ["/models/m", "--host", "0.0.0.0", "--port", "8000"], "standalone 仍补 --host/--port 8000");
  assert.equal(local.cacheRoot, "/tmp/sm75-cache", "standalone 仍补 cacheRoot");
});

test("T2.6 前端：external 隐藏区块/按钮/弹窗，连接页不调用 api-access；standalone 入口与挂载保留", () => {
  const applyAt = appSrc.indexOf("function applyEngineMode() {");
  assert.ok(applyAt > 0, "app.js 应有 applyEngineMode");
  const pageAt = appSrc.indexOf("async function page(id,", applyAt);
  assert.ok(pageAt > applyAt, "应能定位 applyEngineMode 结尾");
  const applyBlock = appSrc.slice(applyAt, pageAt);
  assert.ok(applyBlock.includes('document.documentElement.dataset.externalEngine = "1";'), "保留 external 标记");
  assert.ok(applyBlock.includes('$("modelApiSettings").hidden = true;'), "external 隐藏 #modelApiSettings 区块");
  assert.ok(applyBlock.includes('$("apiAccessDialog").hidden = true;'), "external 隐藏 api-access 弹窗");
  assert.ok(applyBlock.includes('for (const button of document.querySelectorAll("[data-open-api-access]"))'), "遍历按钮入口");
  assert.ok(applyBlock.includes("button.hidden = true;"), "external 隐藏 [data-open-api-access] 按钮");

  // 设置页：connections tab 在 external 下不 load api-access，但模型连接照常加载。
  assert.ok(appSrc.includes("if (!externalEngineMode) await apiAccessSettings.load();"), "external 不调用 /console-api/api-access");
  assert.ok(appSrc.includes("await modelConnectionsSettings.load();"), "模型连接仍加载");
  assert.ok(
    appSrc.includes('panel.hidden = panel.dataset.settingsPanel !== settingsTab ||\n        (externalEngineMode && panel.id === "modelApiSettings");'),
    "切换设置 tab 时 external 保持 #modelApiSettings 隐藏",
  );
  // 按钮点击入口双重守卫：即使 hidden 被移除也不打开弹窗。
  const handlerAt = appSrc.indexOf("for (const button of document.querySelectorAll('[data-open-api-access]'))");
  assert.ok(handlerAt > 0, "按钮处理器存在");
  const handler = appSrc.slice(handlerAt, handlerAt + 260);
  assert.ok(handler.includes("if (externalEngineMode) return;"), "按钮 onclick 在 external 下直接返回");
  assert.ok(handler.includes("$('apiAccessDialog').showModal();"), "standalone 仍可打开弹窗");
  assert.ok(handler.includes("await apiAccessDialog.load();"), "standalone 仍加载配置");

  // standalone 依赖的 DOM 与 UI 挂载必须保留（外部形态仅运行时隐藏，不删件）。
  assert.ok(html.includes('id="modelApiSettings"'), "index.html 保留 #modelApiSettings（standalone 用）");
  assert.ok((html.match(/data-open-api-access/g) || []).length >= 2, "保留两处 [data-open-api-access] 入口");
  assert.ok(html.includes('id="apiAccessDialog"'), "保留 #apiAccessDialog");
  assert.ok(appSrc.includes("const apiAccessSettings = mountApiAccess($('apiAccessSettings'),{api});"), "保留设置区挂载");
  assert.ok(appSrc.includes("const apiAccessDialog = mountApiAccess($('apiAccessDialogBody'),{api});"), "保留弹窗挂载");
  assert.ok(apiAccessUiSrc.includes("await api('/console-api/api-access');"), "api-access-ui 仍调用后端（standalone 可用）");
  assert.ok(apiAccessUiSrc.includes("await api('/console-api/api-access/reveal',{source});"), "reveal 仍调用后端（standalone 可用）");
});
