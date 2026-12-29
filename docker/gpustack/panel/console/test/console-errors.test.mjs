// T2.5 控制台报错清零（B8 控制台 0 错）：
// E1 dashboard.html 缺 #updated（set('updated',…) 抛 TypeError → 状态卡「数据已过期」）
// E2 open-in-app client.js 被旧 native-shell 加 /harness-ui 前缀 → /harness-ui/harness-ui/… 404
// E3 speedtest /api/models 收到相对 api_url → 后端 httpx 无协议 502
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { harnessPath } from "../harness-config.mjs";
import { repairOpenInAppRoutes, repairOpenInAppClient } from "../native-shell.mjs";
import { rewriteModelCatalogPayload } from "../original-tests.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const panelDir = path.join(consoleDir, "..");
const dashboardPath = path.join(panelDir, "vllm/entrypoints/serve/instrumentator/dashboard.html");
const dashboard = fs.readFileSync(dashboardPath, "utf8");
const serverSrc = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
const nativeShellSrc = fs.readFileSync(path.join(consoleDir, "native-shell.mjs"), "utf8");
const originalTestsSrc = fs.readFileSync(path.join(consoleDir, "original-tests.mjs"), "utf8");

test("E1 dashboard.html：set/$ 用到的 id 全部在 HTML 存在（含 #updated）", () => {
  const htmlIds = new Set([...dashboard.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const used = new Set([
    ...[...dashboard.matchAll(/\bset\('([A-Za-z0-9_-]+)'/g)].map((m) => m[1]),
    ...[...dashboard.matchAll(/\$\('([A-Za-z0-9_-]+)'\)/g)].map((m) => m[1]),
    // 动态 id：set(stem+'DistSummary') 与分位数循环 [p50,p90,p99]（第 83 行）
    "promptDistSummary",
    "genDistSummary",
    "p50",
    "p90",
    "p99",
  ]);
  const missing = [...used].filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, [], "set/$ 引用的 id 必须都在 HTML 存在");
  assert.ok(htmlIds.has("updated"), "header 须有 #updated 承载「更新于 HH:MM:SS」/「采集失败：…」");
  assert.ok(dashboard.includes("set('updated','更新于 '"), "成功路径仍写 updated");
  assert.ok(dashboard.includes("set('updated','采集失败：'"), "catch 路径仍写 updated");
});

// 与容器内真实 client.js 逐字一致的常量段（仅把旧补丁前缀还原为原始形式）。
const openInAppFresh = [
  "const OPEN_IN_APP_APPS_PATH=`/open-in-app/apps`;const OPEN_IN_APP_APPS_ROUTE=OPEN_IN_APP_APPS_PATH.slice(1);",
  "const OPEN_IN_APP_ICON_PREFIX_PATH=`/open-in-app/icon`;const OPEN_IN_APP_ICON_PREFIX_ROUTE=OPEN_IN_APP_ICON_PREFIX_PATH.slice(1);",
  "const OPEN_IN_APP_OPEN_PATH=`/open-in-app/open`;const OPEN_IN_APP_OPEN_ROUTE=OPEN_IN_APP_OPEN_PATH.slice(1);",
].join("");
// 容器 sm75-panel:v3 内实际副本（旧 native-shell 补丁后）的形态。
const openInAppLegacy = openInAppFresh.replaceAll("`/open-in-app/", "`/harness-ui/open-in-app/");

test("E2 真实常量夹具：旧补丁形态与容器副本一致，修复后还原为 document-relative", () => {
  assert.ok(openInAppLegacy.includes("const OPEN_IN_APP_APPS_PATH=`/harness-ui/open-in-app/apps`;"));
  assert.ok(openInAppLegacy.includes("const OPEN_IN_APP_ICON_PREFIX_PATH=`/harness-ui/open-in-app/icon`;"));
  assert.ok(openInAppLegacy.includes("const OPEN_IN_APP_OPEN_PATH=`/harness-ui/open-in-app/open`;"));
  // 未打补丁的新源码不改写（不再产生 /harness-ui 前缀）
  assert.equal(repairOpenInAppRoutes(openInAppFresh), openInAppFresh);
  assert.ok(!repairOpenInAppRoutes(openInAppFresh).includes("/harness-ui/open-in-app/"));
  // 旧补丁副本还原为原始常量（逐字节）
  assert.equal(repairOpenInAppRoutes(openInAppLegacy), openInAppFresh);
  // 源码层面：旧 replaceAll 目标已移除，applyUnifiedShell 改为调用修复
  assert.ok(!nativeShellSrc.includes("replaceAll(route,'`/harness-ui/open-in-app/')"), "不得再给常量加 /harness-ui 前缀");
  assert.ok(nativeShellSrc.includes("repairOpenInAppClient(base)"), "applyUnifiedShell 应调用幂等修复");
});

test("E2 路径解析：/harness-ui/ 文档下相对路由单前缀命中 DSH /open-in-app/apps", () => {
  const docUrl = "http://192.0.2.10:1615/harness-ui/";
  const resolveApps = (source) => {
    const match = source.match(/OPEN_IN_APP_APPS_PATH=`([^`]+)`/);
    assert.ok(match, "夹具应含 OPEN_IN_APP_APPS_PATH");
    // client.js: OPEN_IN_APP_APPS_ROUTE = OPEN_IN_APP_APPS_PATH.slice(1) → fetch(相对路径)
    return new URL(match[1].slice(1), docUrl).pathname;
  };
  // 正常形态：浏览器解析为 /harness-ui/open-in-app/apps，bridge 剥一层 → DSH /open-in-app/apps
  assert.equal(resolveApps(openInAppFresh), "/harness-ui/open-in-app/apps");
  assert.equal(harnessPath(resolveApps(openInAppFresh)), "/open-in-app/apps");
  // 负控（旧补丁）：得到双前缀，bridge 剥一层后仍剩 /harness-ui/open-in-app/apps → DSH 404
  assert.equal(resolveApps(openInAppLegacy), "/harness-ui/harness-ui/open-in-app/apps");
  assert.notEqual(harnessPath(resolveApps(openInAppLegacy)), "/open-in-app/apps");
  // 修复旧副本后与正常形态一致
  assert.equal(harnessPath(resolveApps(repairOpenInAppRoutes(openInAppLegacy))), "/open-in-app/apps");
});

test("E2 文件级修复：旧镜像副本幂等修复，缺件返回 false，server 启动时调用", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-openinapp-"));
  try {
    const file = path.join(tmp, "@deepseek-ai/dsh-client-ui-open-in-app/lib/client.js");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, openInAppLegacy);
    assert.equal(repairOpenInAppClient(tmp), true, "首次修复应写入");
    assert.equal(fs.readFileSync(file, "utf8"), openInAppFresh, "写回内容已无 /harness-ui 前缀");
    assert.equal(repairOpenInAppClient(tmp), false, "二次调用幂等（不写）");
    assert.equal(repairOpenInAppClient(path.join(tmp, "missing")), false, "缺件不抛");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert.ok(serverSrc.includes('repairOpenInAppClient("/opt/harness/node_modules")'), "server 启动时修复旧镜像副本");
});

test("E3 speedtest /api/models：相对代理 api_url 改写为引擎绝对地址并带引擎 Key", () => {
  const opts = { prefix: "/bench-app/speedtest", engineUrl: "http://192.0.2.10:40000/", apiKey: "engine-key-for-test" };
  const chat = rewriteModelCatalogPayload(
    { api_url: "/bench-app/speedtest/model/v1/chat/completions", api_key: "", timeout_ms: 5000 },
    opts,
  );
  assert.deepEqual(chat, {
    api_url: "http://192.0.2.10:40000/v1/chat/completions",
    api_key: "engine-key-for-test",
    timeout_ms: 5000,
  });
  assert.ok(chat.api_url.endsWith("/v1/chat/completions"), "后端 resolve_model_catalog_endpoint 可据此推导 /v1/models");
  const models = rewriteModelCatalogPayload({ api_url: "/bench-app/speedtest/model/v1/models" }, opts);
  assert.equal(models.api_url, "http://192.0.2.10:40000/v1/models");
  // 负控：绝对 URL（用户手填）不改写；别的类型/路径/畸形体不改写；无引擎地址不改写
  assert.equal(rewriteModelCatalogPayload({ api_url: "http://192.0.2.10:40000/v1/chat/completions" }, opts), null);
  assert.equal(rewriteModelCatalogPayload({ api_url: "/bench-app/sql/model/v1/chat/completions" }, opts), null);
  assert.equal(rewriteModelCatalogPayload({ api_url: "/bench-app/speedtest/model/other" }, opts), null);
  assert.equal(rewriteModelCatalogPayload(null, opts), null);
  assert.equal(rewriteModelCatalogPayload({ api_url: "/bench-app/speedtest/model/v1/chat/completions" }, { ...opts, engineUrl: "" }), null);
});

test("E3 接线：仅 speedtest POST /api/models 改写请求体，其它请求原样透传", () => {
  assert.ok(
    originalTestsSrc.includes("type==='speedtest'&&req.method==='POST'&&suffix.split('?')[0]==='/api/models'&&this.engine"),
    "改写仅作用于 speedtest POST /api/models（且已配置引擎）",
  );
  assert.ok(
    originalTestsSrc.includes("rewriteModelCatalogPayload(payload,{prefix,engineUrl:this.engineUrl,apiKey:this.keyFn()})"),
    "改写使用引擎地址＋引擎 Key",
  );
  assert.ok(originalTestsSrc.includes("if(forward)up.end(forward);else req.pipe(up);"), "改写请求直送，其余仍 pipe 透传");
});
