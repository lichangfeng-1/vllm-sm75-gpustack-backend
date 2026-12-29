// PANEL-v27 修复包回归（Q134 面板侧兼容＋A38③/I3/I4＋小修①②③④＋compose/offline 默认口径）。
// 全部走源码级断言＋纯函数单测，零卡零网络。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { liveSummaryFromProbe, hardwareFromProbe } from "../probe-summary.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const panelDir = path.join(consoleDir, "..");
const read = (...p) => fs.readFileSync(path.join(panelDir, ...p), "utf8");

const serverSrc = read("console/server.mjs");
const appSrc = read("console/public/app.js");
const liveSrc = read("console/public/live-summary.js");
const styleSrc = read("console/public/style.css");
const brandingSrc = read("console/apply-branding.mjs");
const speedHtml = read("extensions/speedtest/LLM_Speed_Test_v3_Python_Backend.html");
const leaderHtml = read("extensions/speedtest/LLM_Speed_Test_v3_Leaderboard.html");
const speedPy = read("extensions/speedtest/llm_test_backend.py");
const composeYml = read("docker-compose.stack.yml");
const envExample = read(".env.stack.example");

// Q134-①②：探针帧新字段透传＋gpu_ids 行过滤（PROBE-r3 契约，面板侧先行兼容）
const baseFrame = (extra = {}) => ({
  ts: Date.now() / 1000,
  engine: { up: true, prefill_tps: 100, decode_tps: 10, kv_cache_pct: 5, prefix_cache_hit_pct: null },
  gpus: [
    { index: 0, temp: 60, power_w: 20, util: 50, mem_used_mib: 8000, mem_total_mib: 16000 },
    { index: 4, temp: 70, power_w: 25, util: 60, mem_used_mib: 9000, mem_total_mib: 16000 },
  ],
  p2p: [],
  topology: {},
  ...extra,
});

test("Q134-① 帧直报 ssd_kv/cacheSeconds 时原样透传", () => {
  const f = baseFrame({
    ssd_kv: { active: true, used_bytes: 3 * 2 ** 30, quota_bytes: 16 * 2 ** 30 },
    cacheSeconds: 45,
  });
  const r = liveSummaryFromProbe(f, { stale: false });
  assert.deepEqual(r.ssd_kv, f.ssd_kv);
  assert.equal(r.cacheSeconds, 45);
});

test("Q134-① snake_case cache_seconds 同义透传；非 fresh 不透传", () => {
  const f = baseFrame({ ssd_kv: { used_bytes: 1 }, cache_seconds: 30 });
  assert.equal(liveSummaryFromProbe(f, { stale: false }).cacheSeconds, 30);
  const stale = liveSummaryFromProbe(f, { stale: true });
  assert.equal(stale.ssd_kv, null);
  assert.equal(stale.cacheSeconds, null);
});

test("Q134-① 旧帧（无新字段）→ ssd_kv/cacheSeconds 均 null（不造假，隐藏/兜底由调用方处理）", () => {
  const r = liveSummaryFromProbe(baseFrame(), { stale: false });
  assert.equal(r.ssd_kv, null);
  assert.equal(r.cacheSeconds, null);
});

test("Q134-②（新口径）帧带 gpu_ids 时全量出卡不过滤，输出 gpuRowIds/gpu_row_ids 标记", () => {
  const f = baseFrame({ gpu_ids: [0] });
  const r = liveSummaryFromProbe(f, { stale: false });
  assert.deepEqual(r.gpus.map((g) => g.index), [0, 4], "全量显示不过滤");
  assert.deepEqual(r.gpuRowIds, [0], "本行标记透传");
  const hw = hardwareFromProbe(f, { stale: false });
  assert.deepEqual(hw.gpus.map((g) => g.index), [0, 4]);
  assert.deepEqual(hw.gpu_row_ids, [0]);
});

test("Q134-②（新口径）旧帧无 gpu_ids → 全量显示无标记（null），行为与 v26 一致", () => {
  const r = liveSummaryFromProbe(baseFrame(), { stale: false });
  assert.deepEqual(r.gpus.map((g) => g.index), [0, 4]);
  assert.equal(r.gpuRowIds, null);
  assert.equal(hardwareFromProbe(baseFrame(), { stale: false }).gpu_row_ids, null);
});

test("Q134 兼容：null 帧仍安全（新字段不炸旧路径）", () => {
  const r = liveSummaryFromProbe(null, { stale: true });
  assert.equal(r.ssd_kv, null);
  assert.equal(r.gpuRowIds, null);
  const hw = hardwareFromProbe(null, { stale: true });
  assert.deepEqual(hw.gpus, []);
  assert.equal(hw.gpu_row_ids, null);
});

test("Q134-① server 侧 metrics 兜底：帧缺字段才取 /metrics，只认真值（cumulative 标注＋ssd>0 才显示）", () => {
  assert.ok(serverSrc.includes("async function probeMetricsFallback("), "probeMetricsFallback 定义在案");
  assert.ok(serverSrc.includes('"sm75_ssd_kv_used_bytes"'), "ssd gauge 名");
  assert.ok(serverSrc.includes('"vllm:prefix_cache_queries_total"'), "queries 计数器名");
  assert.ok(serverSrc.includes('cacheHitScope = "metrics-cumulative"'), "累计口径标注");
  assert.ok(serverSrc.includes("fallback.ssd_used > 0"), "ssd=0 不显示（不造假）");
  assert.ok(serverSrc.includes("fallback.queries > 0"), "无查询不给命中率");
  assert.ok(serverSrc.includes("probeMetricsCache.get(engine_id)"), "TTL 缓存防轮询放大");
  assert.ok(
    serverSrc.includes("if (base.fresh && (base.ssd_kv === null || base.cacheHit === null))"),
    "仅帧缺字段时兜底",
  );
});

test("Q134 前端标注：cacheHit 累计口径＋「本行使用」GPU 标记（新口径，不过滤）", () => {
  assert.ok(liveSrc.includes("metrics-cumulative"), "KPI title 标累计口径");
  assert.ok(liveSrc.includes("本行使用 GPU"), "KPI title 本行卡注");
  assert.ok(!liveSrc.includes("按行过滤"), "不出现『过滤』旧口径文案");
  assert.ok(appSrc.includes("本行使用 GPU "), "硬件区 stamp title 注");
  assert.ok(appSrc.includes('card.dataset.row = inRow ? "1" : "0"'), "GPU 卡本行标记 data 属性");
  assert.ok(appSrc.includes('"gpu-row-badge"'), "本行徽标");
  assert.ok(styleSrc.includes('.gpu-card[data-row="1"]'), "本行卡高亮样式");
});

// A38③ PDF 导入扩展（vendor 实体在构建机 ctx；源树以 Dockerfile 断言为权威）
test("A38③ pdf-import 扩展 Dockerfile 断言在案", () => {
  const dockerfile = read("Dockerfile.sm75-panel");
  assert.ok(dockerfile.includes("libobasis26.8-extension-pdf-import"), "Dockerfile 引用 pdf-import 扩展");
  assert.ok(/PDF_IMPORT_OK/.test(dockerfile), "PDF 扩展安装断言在案");
});

test("I3 jsDelivr 本地化：两 HTML 无外链、vendor 文件在树、后端有白名单路由＋许可记录", () => {
  assert.ok(!speedHtml.includes("cdn.jsdelivr"), "backend 页无 jsdelivr");
  assert.ok(!leaderHtml.includes("cdn.jsdelivr"), "leaderboard 页无 jsdelivr");
  assert.ok(speedHtml.includes('src="vendor/chart.umd.min.js"'), "chart.js 本地引");
  assert.ok(speedHtml.includes('src="vendor/html2canvas.min.js"'), "html2canvas 本地引");
  assert.ok(leaderHtml.includes('src="vendor/chart.umd.min.js"'), "leaderboard 本地引");
  assert.ok(fs.existsSync(path.join(panelDir, "extensions/speedtest/vendor/chart.umd.min.js")), "chart.umd.min.js 在树");
  assert.ok(fs.existsSync(path.join(panelDir, "extensions/speedtest/vendor/html2canvas.min.js")), "html2canvas.min.js 在树");
  assert.ok(fs.existsSync(path.join(panelDir, "extensions/speedtest/vendor/README-vendor.md")), "vendor 版本/许可说明在树");
  assert.ok(speedPy.includes('@app.get("/vendor/{name}")'), "后端 vendor 路由");
  assert.ok(speedPy.includes('"chart.umd.min.js"') && speedPy.includes('"html2canvas.min.js"'), "白名单两文件");
});

test("小修① 测速历史＝多条持久化（数组＋上限 20＋兼容＋查看/删除/清空 UI）——源码已具备，锁回归", () => {
  assert.ok(speedHtml.includes("const HISTORY_STORAGE_KEY = 'llmPerfTestHistory'"));
  assert.ok(speedHtml.includes("const MAX_HISTORY_RECORDS = 20"));
  assert.ok(speedHtml.includes("history.unshift(historyRecord)"));
  assert.ok(speedHtml.includes("function clearAllHistory"));
  assert.ok(speedHtml.includes("function deleteHistoryRecord"));
  assert.ok(speedHtml.includes('id="historyModal"'), "历史记录查看弹层");
  assert.ok(speedHtml.includes("Array.isArray(history) ? history : []"), "旧格式兼容（非数组→空）");
});

test("小修② 测试页测速区块懒加载证实：iframe 仅在启用＋部署就绪后挂 src，否则移除", () => {
  assert.ok(appSrc.includes('const ready = ext.enabled && ext.installed;'));
  assert.ok(appSrc.includes('if (ready && frame.getAttribute("src") !== src) frame.src = src;'));
  assert.ok(appSrc.includes("if (!ready) frame.removeAttribute(\"src\");"));
});

test("小修③ GSD 详情表断行修正注入在案（app.js 同源 DSH iframe）", () => {
  assert.ok(appSrc.includes('function ensureNativeTableStyle'), "注入函数");
  assert.ok(appSrc.includes('sm75-native-table-style'), "幂等 style 节点 id");
  assert.ok(appSrc.includes('[class*="_tableScroll"] th{white-space:nowrap}'), "表头不折行");
  assert.ok(appSrc.includes('data-sm75-native'), "挂到工作台 iframe 扫描");
});

test("小修④ 文案口径（apply-branding 锚定补丁：插件页「本地插件」＋账号菜单「通用设置」）", () => {
  assert.ok(brandingSrc.includes("bundlesTitle:`已安装插件`"), "插件区题中文锚");
  assert.ok(brandingSrc.includes("bundlesTitle:`本地插件`"), "补丁目标文案");
  assert.ok(brandingSrc.includes("settings:`设置`"), "账号菜单锚");
  assert.ok(brandingSrc.includes("settings:`通用设置`"), "账号菜单目标文案");
  assert.ok(brandingSrc.includes("Harness copy anchor changed"), "fail-closed 抛错");
});

test("I4 侧栏品牌行徽标不再裁切（1920 放得下同行，放不下整体折行）", () => {
  const brand = styleSrc.match(/#consoleSidebar \.brand \{[^}]*\}/)?.[0] || "";
  assert.ok(brand.includes("flex-wrap:wrap"), "brand 允许换行");
  assert.ok(brand.includes("row-gap"), "换行间距");
  assert.ok(styleSrc.includes("#consoleSidebar .brand .version-badge {flex:0 1 auto;max-width:100%"), "徽标可收缩不裁切");
});

test("compose/offline 默认面板镜像口径 v43（离线 v43-offline 未建注记在案）", () => {
  assert.ok(composeYml.includes("${SM75_PANEL_IMAGE:-sm75-panel:v43}"), "compose 默认 v43");
  assert.ok(envExample.includes("SM75_PANEL_IMAGE=sm75-panel:v43"), ".env 示例 v43");
  assert.ok(composeYml.includes("sm75-panel:v21") === false && composeYml.includes("sm75-panel:v" + "26") === false, "compose 不再残留 v21/v26 默认");
  const readme = read("README-stack.md");
  assert.ok(readme.includes("`sm75-panel:v43` |"), "README 表 v43");
  assert.ok(readme.includes("v43-offline") && readme.includes("尚未构建"), "离线注记如实（v43-offline 未建）");
});
