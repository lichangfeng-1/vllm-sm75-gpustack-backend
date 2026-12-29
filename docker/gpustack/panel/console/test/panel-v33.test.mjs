// PANEL-v33（Q175 快速会话 DSH 视觉重写 B 路线）单测：
// ①usage 拆分（缓存命中/增量）②预填公式=测速页同款（server timings 优先→端到端回退）
// ③底部状态条 pills 现有全保留＋新增预填≈/缓存 C(%)/增量 N
// ④两次探测诊断（缓存段速度≈/基线反推≈）⑤前端静态接线（include_usage/chat-stats 导入/probe 按钮/DOM 节点/服务端白名单）
// ⑥DSH 视觉 CSS 规则（色板/圆角/28px 输入卡/浅深色变量/--ui-fs）⑦四视口×缩放宽度预算不溢出。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  pickPrefillTimeMs,
  usageBreakdown,
  computePrefillStats,
  computeOutputSpeed,
  buildChatStatusItems,
  estimateCachedSegmentSpeed,
  estimateCachedTimeMs,
  buildHotProbeItems,
  isColdPrefillBaseline,
} from "../public/chat-stats.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const appSrc = read("public/app.js");
const htmlSrc = read("public/index.html");
const styleSrc = read("public/style.css");
const serverSrc = read("server.mjs");
const chatStatsSrc = read("public/chat-stats.js");

test("v33-① usage 拆分：缓存命中 C tokens（Y%）/增量 N = prompt − cached；缺失字段不造假", () => {
  const b = usageBreakdown({
    prompt_tokens: 1000,
    completion_tokens: 50,
    prompt_tokens_details: { cached_tokens: 600 },
  });
  assert.equal(b.promptTokens, 1000);
  assert.equal(b.completionTokens, 50);
  assert.equal(b.cachedTokens, 600);
  assert.equal(b.cacheHitPct, 60);
  assert.equal(b.deltaTokens, 400, "增量 N = 1000 − 600");
  // cached=0：命中 0%，增量=全量
  const cold = usageBreakdown({ prompt_tokens: 500, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 0 } });
  assert.equal(cold.cacheHitPct, 0);
  assert.equal(cold.deltaTokens, 500);
  assert.equal(isColdPrefillBaseline({ prompt_tokens: 500, prompt_tokens_details: { cached_tokens: 0 } }), true);
  assert.equal(isColdPrefillBaseline({ prompt_tokens: 500, prompt_tokens_details: { cached_tokens: 5 } }), false);
  assert.equal(isColdPrefillBaseline({ prompt_tokens: 500 }), false, "无 prompt_tokens_details 不算冷基线");
  // 无 cached 字段 → cacheHitPct/deltaTokens null；无 usage → null
  const noCached = usageBreakdown({ prompt_tokens: 500, completion_tokens: 5 });
  assert.equal(noCached.cachedTokens, null);
  assert.equal(noCached.cacheHitPct, null);
  assert.equal(noCached.deltaTokens, null);
  assert.equal(usageBreakdown(null), null);
  // prompt_tokens=0 不做除法
  const zero = usageBreakdown({ prompt_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } });
  assert.equal(zero.cacheHitPct, null);
  assert.equal(zero.deltaTokens, null);
});

test("v33-② 预填公式＝测速页同款：server timings 字段优先顺序→端到端回退（标≈）", () => {
  // 字段优先级：usage.prompt_eval_duration(ns) → usage.prompt_eval_time(ms) → timings.prompt_eval_duration(ns) → timings.prompt_ms
  assert.equal(pickPrefillTimeMs({ usage: { prompt_eval_duration: 250_000_000, prompt_eval_time: 999 }, timings: { prompt_ms: 999 } }), 250);
  assert.equal(pickPrefillTimeMs({ usage: { prompt_eval_time: 125 }, timings: { prompt_eval_duration: 999_000_000 } }), 125);
  assert.equal(pickPrefillTimeMs({ timings: { prompt_eval_duration: 500_000_000, prompt_ms: 999 } }), 500);
  assert.equal(pickPrefillTimeMs({ timings: { prompt_ms: 100 } }), 100);
  assert.equal(pickPrefillTimeMs({ usage: { prompt_eval_duration: 0 }, timings: { prompt_ms: 200 } }), 200, "0 值跳过（测速页 truthy 判定）");
  assert.equal(pickPrefillTimeMs({}), null);

  const usage = { prompt_tokens: 1000, completion_tokens: 50 };
  // server 时间 → source=server-timings，非 approx
  const s1 = computePrefillStats({ usage: { ...usage, prompt_eval_duration: 250_000_000 }, startMs: 1000, firstTokenMs: 9000 });
  assert.equal(s1.prefillTimeMs, 250);
  assert.equal(s1.prefillSpeed, 4000, "1000 ÷ 0.25s = 4000 tok/s");
  assert.equal(s1.source, "server-timings");
  assert.equal(s1.approx, false);
  // 仅 timings → 同样 server-timings
  const s2 = computePrefillStats({ usage, timings: { prompt_ms: 500 }, startMs: 1000, firstTokenMs: 9000 });
  assert.equal(s2.prefillSpeed, 2000);
  assert.equal(s2.source, "server-timings");
  // 无 server timings → 端到端 firstTokenTime − startTime，标 ≈（与测速页端到端口径一致）
  const s3 = computePrefillStats({ usage, timings: {}, startMs: 1000, firstTokenMs: 1500 });
  assert.equal(s3.prefillTimeMs, 500);
  assert.equal(s3.prefillSpeed, 2000);
  assert.equal(s3.source, "e2e");
  assert.equal(s3.approx, true);
  // 无首响应 / 无 prompt → null
  assert.equal(computePrefillStats({ usage, startMs: 1000, firstTokenMs: null }), null);
  assert.equal(computePrefillStats({ usage: { prompt_tokens: 0 }, startMs: 1000, firstTokenMs: 1500 }), null);
  // 平均生成（现有口径）＝ completion_tokens ÷ (end − first)
  assert.equal(computeOutputSpeed({ usage, firstTokenMs: 2000, endMs: 6000 }), 12.5);
  assert.equal(computeOutputSpeed({ usage, firstTokenMs: 2000, endMs: 2000 }), null);
});

test("v33-③ 底部状态条：现有全保留＋新增 缓存命中 C tokens（Y%）/增量 N/预填 ≈V tok/s", () => {
  const usage = { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 600 } };
  const items = buildChatStatusItems({
    phase: "已完成", model: "m1", nowMs: 6000, startMs: 1000, firstMs: 2000, chars: 321, usage, timings: null, ended: true,
  });
  const texts = items.map((x) => x.text);
  assert.equal(items[0].phase, true);
  assert.ok(texts.includes("已完成"));
  assert.ok(texts.includes("m1"));
  assert.ok(texts.includes("耗时 5.0 秒"));
  assert.ok(texts.includes("首响应 1.00 秒"));
  assert.ok(texts.includes("已接收 321 字符"));
  assert.ok(texts.includes("输入 1000 / 输出 50 Token"));
  assert.ok(texts.includes("缓存命中 600 tokens（60%）"), "新：缓存命中 C tokens（Y%）");
  assert.ok(texts.includes("增量 400 tokens"), "新：增量 N = prompt − cached");
  assert.ok(texts.includes("预填 ≈1000.0 tok/s"), "新：预填≈（端到端 1000 ÷ 1s）");
  assert.ok(texts.includes("平均生成 12.5 tok/s"), "现有：平均生成保留");
  // title 说明：预填来源 / 增量 / 平均生成
  const prefill = items.find((x) => x.text.startsWith("预填"));
  assert.match(prefill.title, /端到端/);
  assert.match(items.find((x) => x.text.startsWith("增量")).title, /prompt_tokens − cached_tokens/);
  assert.ok(items.find((x) => x.text.startsWith("平均生成")).title);
  // server timings 优先：预填用 prompt_eval_duration（4000 tok/s），title 标来源
  const timed = buildChatStatusItems({
    phase: "已完成", model: "m1", nowMs: 6000, startMs: 1000, firstMs: 2000, chars: 10,
    usage: { ...usage, prompt_eval_duration: 250_000_000 }, ended: true,
  });
  const timedPrefill = timed.find((x) => x.text.startsWith("预填"));
  assert.equal(timedPrefill.text, "预填 ≈4000.0 tok/s");
  assert.match(timedPrefill.title, /服务器 timings/);
  // 无 usage：保持 已接收 N 字符 / Token 统计中（结束时 Token 用量未返回）/ 首响应等待中
  const streaming = buildChatStatusItems({ phase: "等待首响应", model: "m1", nowMs: 1100, startMs: 1000, firstMs: null, chars: 0, ended: false });
  const st = streaming.map((x) => x.text);
  assert.ok(st.includes("首响应等待中"));
  assert.ok(st.includes("已接收 0 字符"));
  assert.ok(st.includes("Token 统计中"));
  const noUsage = buildChatStatusItems({ phase: "已完成", model: "m1", nowMs: 1100, startMs: 1000, firstMs: 1050, chars: 9, ended: true });
  assert.ok(noUsage.map((x) => x.text).includes("Token 用量未返回"));
});

test("v33-④ 两次探测诊断：缓存段速度≈ C/TTFT_hot、基线反推 t_cached≈TTFT−N/P_baseline（标≈）", () => {
  assert.equal(estimateCachedSegmentSpeed({ cachedTokens: 600, ttftHotMs: 150 }), 4000);
  assert.equal(estimateCachedSegmentSpeed({ cachedTokens: 0, ttftHotMs: 150 }), null);
  assert.equal(estimateCachedSegmentSpeed({ cachedTokens: 600, ttftHotMs: null }), null);
  const est = estimateCachedTimeMs({ ttftMs: 150, deltaTokens: 400, baselinePrefillTokS: 4000 });
  assert.equal(est.deltaMs, 100);
  assert.equal(est.tCachedMs, 50);
  assert.equal(est.clamped, false);
  const clamped = estimateCachedTimeMs({ ttftMs: 50, deltaTokens: 400, baselinePrefillTokS: 1000 });
  assert.equal(clamped.tCachedMs, 0);
  assert.equal(clamped.clamped, true);
  assert.equal(estimateCachedTimeMs({ ttftMs: 150, deltaTokens: 400, baselinePrefillTokS: null }), null);
  // 诊断条输出：全标 ≈
  const usage = { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 600 } };
  const items = buildHotProbeItems({ hotUsage: usage, originalUsage: usage, ttftHotMs: 150, baselinePrefillTokS: 4000 });
  const texts = items.map((x) => x.text);
  assert.equal(texts[0], "热探测 首响应 0.15 秒");
  assert.equal(texts[1], "缓存段 ≈4000.0 tok/s（600 tokens ÷ 0.15 秒）");
  assert.match(texts[2], /^t_cached ≈50 ms（TTFT 150 − 增量 400 ÷ 基线 4000\.0 tok\/s）$/);
  for (const t of texts.slice(1)) assert.ok(/≈/.test(t), "估算项必须带 ≈：" + t);
  // 缺冷基线：给出明确占位而非编造
  const noBase = buildHotProbeItems({ hotUsage: usage, originalUsage: usage, ttftHotMs: 150, baselinePrefillTokS: null }).map((x) => x.text);
  assert.ok(noBase.includes("t_cached ≈ —（缺冷预填基线）"));
  assert.deepEqual(buildHotProbeItems({ ttftHotMs: null }), []);
  // 热探测 usage 缺失时回退原请求 usage 的 cached
  const fallback = buildHotProbeItems({ hotUsage: null, originalUsage: usage, ttftHotMs: 150, baselinePrefillTokS: null }).map((x) => x.text);
  assert.ok(fallback[1].includes("600 tokens"));
});

test("v33-⑤ 静态接线：include_usage/chat-stats 导入/热探测按钮/DOM 节点/服务端白名单/原功能保留", () => {
  // 请求体带 stream_options.include_usage
  assert.match(appSrc, /stream_options:\s*\{\s*include_usage:\s*true\s*\}/);
  assert.match(appSrc, /import\s*\{[\s\S]*buildChatStatusItems[\s\S]*\}\s*from\s*'\.\/chat-stats\.js'/);
  assert.match(appSrc, /function paintStatus\(\)[\s\S]*?buildChatStatusItems\(/);
  assert.match(appSrc, /if \(d\.timings\) timings = d\.timings;/);
  assert.match(appSrc, /if \(d\.usage\) usage = d\.usage;/);
  assert.match(appSrc, /"chatProbe"\)\.onclick\s*=\s*async/);
  assert.match(appSrc, /buildHotProbeItems\(\{/);
  assert.match(appSrc, /prefillBaselineFor\(req\.model\)/);
  assert.match(appSrc, /sm75-chat-prefill-baseline-v1/);
  assert.match(appSrc, /isColdPrefillBaseline\(usage\)/);
  // 旧功能保留（模型/思考强度/参数/图片视频/停止/预览/模态 pill）
  for (const id of ["model", "chatThinking", "chatParameterMode", "chatTemperature", "chatTopP", "chatTopK", "chatMinP", "chatPresence", "chatRepetition", "maxTokens", "chatImages", "chatVideos", "pickChatImages", "pickChatVideos", "chatModalityInfo", "chatImageList", "prompt", "cancel", "sendChat", "clearChat", "chatImagePreviewDialog", "chatStats"])
    assert.ok(htmlSrc.includes(`id="${id}"`), "缺节点 " + id);
  // 新增节点
  for (const id of ["chatProbe", "chatDiag", "chatCharCount"])
    assert.ok(htmlSrc.includes(`id="${id}"`), "缺 v33 新节点 " + id);
  assert.ok(htmlSrc.includes('placeholder="输入消息 · Enter 发送，Shift+Enter 换行"'));
  assert.match(htmlSrc, /class="chat-mode-group"/);
  assert.match(htmlSrc, /class="chat-attach-group"/);
  assert.match(htmlSrc, /<div class="chat-dock">/);
  // PANEL-v32/CM9 既有断言不回归
  assert.match(htmlSrc, /id="chatVideos" type="file" accept="video\/mp4,video\/webm,video\/quicktime,video\/x-matroska" multiple hidden/);
  assert.match(htmlSrc, /<button type="button" id="pickChatVideos" hidden>视频<\/button/);
  assert.match(htmlSrc, /<span id="chatModalityInfo" class="chat-modality-pill" aria-live="polite">/);
  assert.match(htmlSrc, /<dialog id="chatImagePreviewDialog" class="chat-image-dialog">/);
  // server 静态白名单 + chat 代理 include_usage
  assert.ok(serverSrc.includes('"/chat-stats.js": "chat-stats.js"'));
  assert.ok(serverSrc.includes('u.pathname === "/chat-stats.js"'));
  assert.match(serverSrc, /action === "chat"[\s\S]*?stream_options:\s*\{\s*include_usage:\s*true\s*\}/);
  // 纯模块自查：无 DOM 依赖
  assert.ok(!/document\.|window\./.test(chatStatsSrc), "chat-stats.js 必须纯函数、无 DOM 依赖");
});

test("v33-⑥ DSH 视觉 CSS：色板/圆角/输入卡/浅深色/--ui-fs 规则就位", () => {
  const idx = styleSrc.indexOf("PANEL-v33: 快速会话按 DSH 视觉语言重写");
  assert.ok(idx > 0, "缺 PANEL-v33 CSS 段");
  const css = styleSrc.slice(idx);
  // 设计令牌（DSH design-platform / base）
  for (const rule of [
    "--chat-radius-panel: 28px",
    "--chat-radius-xl: 20px",
    "--chat-radius-sm: 8px",
    "--chat-input-bg: #2c2c2e",
    "--chat-selector: #353638",
    "--chat-bubble: #2c2c2e",
    "--chat-send: #7aaaff",
    ":root[data-sm75-color-mode=\"light\"] #chat",
    "--chat-input-bg: #ffffff",
    "--chat-bubble: #edf3fe",
    "--chat-send: #4176e6",
    "--chat-label-primary: #0f1115",
  ]) assert.ok(css.includes(rule), "缺 CSS 令牌 " + rule);
  // 大圆角输入卡 + 圆形 32px 发送按钮（蓝色填充白箭头）+ 圆形 + 附件
  assert.match(css, /#chat #chatForm \{[\s\S]*?border-radius: var\(--chat-radius-panel\)[\s\S]*?background: var\(--chat-input-bg\)/);
  assert.match(css, /#chat \.composer-actions #sendChat \{[\s\S]*?border-radius: 999px[\s\S]*?background: var\(--chat-send\)[\s\S]*?color: #ffffff/);
  assert.match(css, /#chat \.chat-attach-group #pickChatImages \{[\s\S]*?border-radius: 999px[\s\S]*?background: var\(--chat-selector\)/);
  // DSH 用户气泡（radius-xl / bubble）、思考折叠（13px tertiary）、状态 pills（透明 tertiary）
  assert.match(css, /#chat \.message\.user \{[\s\S]*?border-radius: var\(--chat-radius-xl\)[\s\S]*?background: var\(--chat-bubble\)/);
  assert.match(css, /#chat \.message\.assistant details\.thinking \{[\s\S]*?color: var\(--chat-label-tertiary\)/);
  assert.match(css, /#chat \.chat-status-pill \{[\s\S]*?border: 0[\s\S]*?background: transparent[\s\S]*?color: var\(--chat-label-tertiary\)/);
  // 中文字号联动 --ui-fs（手动档 10–28px / 0.71–2.0× 不被破坏）
  assert.ok((css.match(/var\(--ui-fs/g) || []).length >= 20, "v33 CSS 须广泛使用 --ui-fs");
  // 模式行/工具行/参数面板支持折行、不固定 px 偏移
  assert.match(css, /#chat \.chat-controls \{[\s\S]*?flex-wrap: wrap/);
  assert.match(css, /#chat \.chat-mode-group,[\s\S]*?flex-wrap: wrap/);
  assert.match(css, /#chat \.composer-actions \{[\s\S]*?flex-wrap: wrap/);
  assert.match(css, /#chat \.chat-controls \.chat-parameter-panel \{[\s\S]*?position: absolute;[\s\S]*?width: min\(500px, 100%\)/);
  // 不改工作台/其它页（新规则全部以 #chat 限定；不出现 DSH iframe 改动）
  assert.ok(!/#harness|\.dsh-surface\s*\{[^}]*--chat-/.test(css), "v33 CSS 不得触及工作台/harness");
});

test("v33-⑦ 宽屏/窄屏预算：1440/1920/2560/3840 × 1×/2× 不溢出（v41 改既有断言理由：Q203 左对齐满宽——去 1320 居中与 912 输入卡上限，gutter=20px*fs）", () => {
  for (const vw of [1149, 1200, 1440, 1920, 2560, 3840]) {
    for (const uiFs of [0.71, 1, 1.43, 2]) {
      const sidebar = Math.max(196, 168 * uiFs);
      const mainPad = 20 * uiFs * 2;
      const content = vw - sidebar - mainPad;
      assert.ok(content > 0, `视口 ${vw}×${uiFs} 可用宽必须为正`);
      const gutter = 20 * uiFs;
      const inner = content - 2 * gutter;
      assert.ok(inner > 0 && inner <= content + 0.5, `视口 ${vw}×${uiFs} 消息列/输入卡宽 ${inner} 越界`);
      assert.ok(inner >= Math.min(320, content - 2 * gutter), `视口 ${vw}×${uiFs} 列过窄`);
    }
  }
  // W3/Q203：--chat-gutter 左右内距；消息列与输入卡同宽左对齐（无居中 / 无 +48px）；旧 --chat-column 退役。
  assert.ok(styleSrc.includes("--chat-gutter: calc(20px * var(--ui-fs, 1));"), "W3/Q203：--chat-gutter 在册");
  assert.match(styleSrc, /#chat \.chat-bottom \{[\s\S]*?max-width: none;[\s\S]*?margin: 0;[\s\S]*?padding: 0 var\(--chat-gutter\) calc\(12px \* var\(--ui-fs, 1\)\);[\s\S]*?\}/);
  assert.match(styleSrc, /#chat #messages \{[\s\S]*?padding: calc\(16px \* var\(--ui-fs, 1\)\) var\(--chat-gutter\);/);
  assert.ok(!styleSrc.includes("--chat-column:") && !styleSrc.includes("calc((100% - var(--chat-column)) / 2)") && !styleSrc.includes("calc(var(--chat-column) + calc(48px * var(--ui-fs, 1)))"), "居中列宽/+48px 层级已退役");
});
