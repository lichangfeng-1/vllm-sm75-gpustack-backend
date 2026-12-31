// PANEL-v46：顶栏布局重排＋内边距；SQL 评测页视觉（保留 javier 原页样式＋暗色主题＋壳不扁平覆写）。
// 零卡、无浏览器、无外部依赖。改既有断言（header-layout/panel-v32/panel-v34/w1/v45 相关）已写理由见对应测试说明。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { applySqlPage, speedtestTargetDefaults } from "../original-tests.mjs";
import { hostSummaryMetrics } from "../public/live-summary.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const panelDir = path.join(consoleDir, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const styleSrc = read("public/style.css");
const appSrc = read("public/app.js");
const origSrc = read("original-tests.mjs");
const sqlHtml = read("../extensions/sql/sql_benchmark.html");
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

test("v46-① 顶栏布局：header 内边距 16px*fs＋title 不压缩＋picker 吸收剩余宽＋hint 单行省略＋⋯ 贴右＋≤1500 第二行", () => {
  const header = styleSrc.slice(styleSrc.indexOf("#appHeader:not([hidden]) {"), styleSrc.indexOf("}", styleSrc.indexOf("#appHeader:not([hidden]) {")) + 1);
  assert.ok(header.includes("padding:calc(8px * var(--ui-fs, 1)) calc(16px * var(--ui-fs, 1))"), "header 横向 padding 16px*fs（文字不顶框边沿）");
  assert.ok(styleSrc.includes("#appHeader #title {flex:0 0 auto;min-width:0;"), "title flex:0 0 auto（不压缩）");
  const picker = styleSrc.slice(styleSrc.indexOf(".engine-picker { display:flex"), styleSrc.indexOf("}", styleSrc.indexOf(".engine-picker { display:flex")) + 1);
  assert.ok(picker.includes("flex:1 1 0"), "picker flex:1 1 0 吸收剩余宽（wrap 不把 ⋯ 挤到下一行）");
  const hint = styleSrc.slice(styleSrc.indexOf(".engine-auto-hint {"), styleSrc.indexOf("}", styleSrc.indexOf(".engine-auto-hint {")) + 1);
  for (const d of ["flex:1 1 auto", "min-width:0", "max-width:none", "white-space:nowrap", "overflow:hidden", "text-overflow:ellipsis"]) assert.ok(hint.includes(d), "hint 省略规则缺 " + d);
  assert.ok(styleSrc.includes(".header-overflow-wrap { position:relative; display:inline-flex; align-items:center; flex:0 0 auto; margin-left:auto; }"), "⋯ 容器 margin-left:auto 永远贴右");
  const media = styleSrc.slice(styleSrc.indexOf("@media (max-width:1500px)"));
  assert.ok(media.includes("#appHeader .engine-auto-hint") && media.includes("flex-basis:100%"), "≤1500 提示独占第二行");
  assert.ok(styleSrc.includes("#appHeader:not([hidden]) { z-index: 20; }"), "层叠规则保留");
  assert.ok(appSrc.includes('manualEngineHint("已按在线探针引擎自动选择："') && !appSrc.includes("监控已按在线探针引擎自动选择"), "提示文案中性化（保留 title/aria-label 全文）");
  for (const needle of ["hint.textContent = value;", "hint.title = value;", 'hint.setAttribute("aria-label", value);']) assert.ok(appSrc.includes(needle), "hint 全文可读接线保留：" + needle);
});

test("v46-② SQL 壳不扁平覆写：benchShellSqlCss 仅 style 标记；app.js 标记 data-sm75-sql 并跳过主题覆写；手填隐藏/note 保留", () => {
  assert.ok(origSrc.includes("const benchShellSqlCss='<style data-sm75-theme data-sm75-bench-shell></style>';"), "SQL 壳仅保留 style 标记（不注入 common/QuickStart 覆写）");
  assert.ok(!origSrc.includes("section.config-card:has(>h3 strong)"), "SQL config-card 扁平覆盖已移除");
  assert.ok(appSrc.includes('child.documentElement.setAttribute("data-sm75-sql", "")') && appSrc.includes("child.documentElement.dataset.sm75ColorMode = mode;"), "app.js 标记 SQL 页并同步暗/浅");
  assert.ok(appSrc.includes('root.documentElement.hasAttribute("data-sm75-sql")') && appSrc.includes("const themeCss = isSqlDoc ? \"\" :"), "app.js scan 对 SQL 跳过主题覆写 CSS");
  const outQ = applySqlPage("<html><head></head><body><header><div class=\"header-title\"><h1>LLM SQL Local Benchmark</h1><p>sub</p></div></header><input id=\"api-endpoint\"></body></html>", speedtestTargetDefaults({ available: true, api: "openai-completions", baseUrl: "http://10.0.0.5:40000/v1", model: "m1", apiKey: "sk-1", note: "n" }, "m-arg"), { prefix: "/bench-app/sql", engine: "" });
  for (const banned of ["body h1{font-size:calc(18px", "header-title h1{display:none", "body:has(#api-endpoint)>header", "section.config-card:has(>h3 strong)"]) assert.ok(!outQ.includes(banned), "SQL 壳不得注入：" + banned);
  assert.ok(outQ.includes("data-sm75-hide-handfill") && outQ.includes("data-sm75-test-note"), "SQL 手填隐藏/note 保留");
});

test("v46-③ SQL 视觉：javier 原页样式在册＋sm75-v46 打磨/暗色主题＋无新增外链＋manifest/SEED sha 同步", () => {
  for (const keep of ["clamp(2rem, 5vw, 2.8rem)", "--card-bg", "radial-gradient", ".stat-card", ".config-card", ".btn-primary", ".version-tag"]) assert.ok(sqlHtml.includes(keep), "SQL 原页 javier 样式保留：" + keep);
  assert.ok(sqlHtml.includes("sm75-v46（Q221）") && sqlHtml.includes('html[data-sm75-color-mode="dark"]'), "打磨/暗色主题 CSS 在册");
  const v46css = sqlHtml.slice(sqlHtml.indexOf("/* ===== sm75-v46（Q221）"), sqlHtml.indexOf("</style>", sqlHtml.indexOf("/* ===== sm75-v46（Q221）")));
  assert.ok(v46css.length > 500 && !/https?:\/\//.test(v46css) && !/@import/.test(v46css), "CSS 不新增外链");
  assert.ok(!sqlHtml.includes("jsdelivr") && sqlHtml.includes('import * as duckdb from "./vendor/duckdb-wasm/duckdb-browser.mjs";') && sqlHtml.includes('<script type="importmap">'), "离线 vendor/importmap 不回归");
  assert.ok(sqlHtml.includes("V1.2.6-sm75.2（20261224）") && sqlHtml.includes("sm75-finalanswer-v1"), "V1.2.6 与 sm75 补丁保留");
  const m = JSON.parse(fs.readFileSync(path.join(panelDir, "extensions/sql/manifest.json"), "utf8"));
  const sm = JSON.parse(fs.readFileSync(path.join(panelDir, "extensions/sql/SEED-MANIFEST.json"), "utf8"));
  assert.equal(m.files["sql_benchmark.html"], sha(Buffer.from(sqlHtml, "utf8")), "manifest.json sql sha 同步");
  assert.equal(sm.files["sql_benchmark.html"].sha256, sha(Buffer.from(sqlHtml, "utf8")), "SEED-MANIFEST sql sha 同步");
  assert.equal(sm.files["sql_benchmark.html"].bytes, Buffer.byteLength(sqlHtml), "SEED-MANIFEST bytes 同步");
});

test("v46-④ 顶部 KPI 主机资源组：payload host→CPU%/内存%/CPU温；null→—；tooltip 详细；≤1450/≤1050 次要隐藏", () => {
  const live = read("public/live-summary.js");
  assert.ok(live.includes('["host", "主机资源", ["hostCpu", "hostMem", "hostTemp"]]'), "host 分组定义在册（thermal 之后）");
  for (const needle of ['["hostCpu", "CPU", "%"', '["hostMem", "内存", "%"', '["hostTemp", "CPU温", "°C"']) assert.ok(live.includes(needle), "host 字段：" + needle);
  const full = hostSummaryMetrics({ cpu_usage_pct: 38.6, mem_total_kib: 1000, mem_used_kib: 620, cpu_temp_c: 46.5 });
  assert.equal(full.hostCpu, 38.6);
  assert.ok(Math.abs(full.hostMem - 62) < 1e-9, "内存占用%=used/total");
  assert.equal(full.hostTemp, 46.5);
  assert.equal(hostSummaryMetrics({ mem_total_kib: 1000, mem_used_kib: 1200 }).hostMem, 100, ">100% 钳制 100");
  for (const bad of [null, undefined, "x", {}, { cpu_usage_pct: null, mem_total_kib: 0, mem_used_kib: 10, cpu_temp_c: null }]) {
    const m = hostSummaryMetrics(bad);
    assert.equal(m.hostCpu, null); assert.equal(m.hostMem, null); assert.equal(m.hostTemp, null);
  }
  assert.ok(live.includes('!Number.isFinite(raw) ? "—"'), "null/缺失→— 不伪造");
  assert.ok(live.includes('key === "hostTemp" ? [60, 75, 85] : [50, 75, 90]'), "分级：CPU/内存 [50,75,90]；温度 [60,75,85]");
  for (const tip of ["主机资源（探针 host 帧）", "CPU：", "负载：1m ", "内存：已用 ", "Swap：已用 ", "主机名：", "磁盘："]) assert.ok(live.includes(tip), "host tooltip 含 " + tip);
  assert.ok(live.includes("data.host && typeof data.host === \"object\"") && live.includes("hostSummaryMetrics(host)"), "读取 data.host（探针透传）");
  assert.ok(live.includes("@media (max-width:1450px){.item[data-metric=hostTemp]{display:none}}"), "≤1450 隐藏温度");
  assert.ok(live.includes("@media (max-width:1050px){.item[data-metric=hostMem]{display:none}}"), "≤1050 再隐藏内存（保留 CPU）");
  assert.ok(live.includes(".item[data-metric=hostCpu]{--label-width:2.6em;--number-width:4ch;--unit-width:1em}"), "host 列宽随 --ui-fs");
});

test("v46-⑤ 顶栏视觉令牌对齐 #liveSummary：同 background/完整 1px border/圆角/柔光阴影/内边距与 margin-bottom 节奏", () => {
  const blockAt = (needle) => { const i = styleSrc.indexOf(needle); assert.ok(i >= 0, "缺规则 " + needle.slice(0, 40)); const start = styleSrc.lastIndexOf("\n", i) + 1; return styleSrc.slice(start, styleSrc.indexOf("}", i) + 1); };
  // 注意：#appHeader:not([hidden]) 基础规则 (1,1,0) 带 margin:0，W4 玻璃段改用同选择器写在后（margin 生效）；#liveSummary 基础规则在 @scope(body) 内按邻近度压过同特异性无作用域规则（W4FIX 同族），故玻璃底用 !important。
  const header = blockAt("#appHeader:not([hidden]) {\n  background: var(--glass-bg);");
  const live = blockAt("#liveSummary {\n  background: var(--glass-bg) !important;");
  assert.ok(header.includes("background: var(--glass-bg);"), "顶栏 background:var(--glass-bg)");
  assert.ok(live.includes("background: var(--glass-bg) !important;"), "KPI 条 background:var(--glass-bg) !important（压过 @scope 基础 var(--card)）");
  assert.ok(header.includes("border: 1px solid var(--glass-border) !important;"), "顶栏完整 1px glass-border 边（去仅 border-bottom）");
  assert.ok(!header.includes("border-bottom-color") && !header.includes("0 0 0 1px var(--glass-border)"), "去掉单边底边线＋ring 阴影旧写法");
  assert.ok(header.includes("border-radius: var(--glass-radius-card) !important;") && live.includes("border-radius: var(--glass-radius-card) !important;"), "同圆角 token");
  assert.ok(header.includes("box-shadow: var(--glass-shadow-soft);") && live.includes("box-shadow: var(--glass-shadow-soft);"), "同柔光阴影 token");
  assert.ok(header.includes("margin: 0 0 calc(8px * var(--ui-fs, 1));"), "margin-bottom 与 liveSummary 8px*fs 节奏对齐");
  const base = styleSrc.slice(styleSrc.indexOf("#appHeader:not([hidden]) {"), styleSrc.indexOf("}", styleSrc.indexOf("#appHeader:not([hidden]) {")) + 1);
  assert.ok(base.includes("padding:calc(8px * var(--ui-fs, 1)) calc(16px * var(--ui-fs, 1))"), "保留 横向 16px*fs 内边距（纵向 8px*fs）");
  assert.ok(styleSrc.includes("#appHeader:not([hidden]) { z-index: 20; }"), "z-index:20 保留");
  assert.ok(styleSrc.includes(".header-overflow-panel {") && styleSrc.includes("z-index:90;"), "溢出面板定位/层级保留");
});
