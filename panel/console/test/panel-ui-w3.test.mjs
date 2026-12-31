// PANEL-v41（窗口UI-W3）：测速标头恢复（Q201）、BenchLocal 报告靠左铺满（Q202）、快速会话左对齐/输入卡一体（Q203+Q206）、
// 输入框自动增高+可拖高（Q204）、思考强度完整档位与请求映射（Q205）、逐消息调试信息与持久化（Q207）。
// 零卡、无浏览器、无外部依赖。改既有断言（header-layout V2／panel-ui-w1 ①⑥／panel-ui-w2 ⑦／panel-v33 ⑦）已写理由见对应测试说明。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { applySpeedtestPage, speedtestTargetDefaults } from "../original-tests.mjs";
import {
  THINKING_LEVELS, THINKING_LEVEL_LABELS, thinkingBudgets,
  harnessThinking, chatThinkingCapabilities, chatConfig,
} from "../chat-config.mjs";
import { buildMessageMetaSummary, buildMessageMetaFooter } from "../public/chat-stats.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const styleSrc = read("public/style.css");
const appSrc = read("public/app.js");
const htmlSrc = read("public/index.html");
const blUiSrc = read("public/benchlocal-native-ui.js");
const serverSrc = read("server.mjs");

if (!globalThis.document) globalThis.document = { getElementById: () => null };
const appModule = await import("../public/app.js");
const { thinkingOptionList } = appModule;

test("w3-① Q201/测速标头与上半截恢复：h1/#langToggle/黄色横幅/排行榜均可见、h1 走 18px*fs", () => {
  const defaults = speedtestTargetDefaults({ available: true, api: "openai-completions", baseUrl: "http://10.0.0.5:40000/v1", model: "m1", apiKey: "sk-1", note: "n" }, "m-arg");
  const html = "<html><head><title>t</title></head><body><div class=\"container\"><h1>大模型 Prefill &amp; Decode 性能测试工具<button id=\"langToggle\">English</button></h1><div style=\"background: #fffbf0\">banner <a href=\"LLM_Speed_Test_v3_Leaderboard.html\">排行榜</a></div></div><input id=\"backendUrl\" value=\"\"></body></html>";
  const out = applySpeedtestPage(html, defaults, { prefix: "/bench-app/speedtest", engine: "" });
  assert.ok(!out.includes("body:has(#backendUrl) #langToggle") && !out.includes('div[style*="fffbf0"]') && !out.includes('a[href*="Leaderboard"]') && !out.includes("data-sm75-benchmark-notice"), "原页上半截不再隐藏");
  assert.ok(!out.includes("body:has(#backendUrl) .container>h1"), "h1 标头不再被 display:none 隐藏");
  assert.ok(out.includes("body h1{font-size:calc(18px*var(--ui-fs,1))!important;line-height:1.4!important}"), "h1 走共享 18px*fs 层级");
});

test("w3-② Q202 BenchLocal 报告靠左铺满：去 1096px 锁宽、矩阵 table 宽 100%、窄屏滚动/粘性列 CSS 保留", () => {
  assert.ok(styleSrc.includes(".bl-result-width{width:100%;max-width:none;box-sizing:border-box}"), ".bl-result-width 100% 铺满");
  assert.ok(!styleSrc.includes("calc(1096px * var(--ui-fs))"), "1096px 锁宽规则移除");
  assert.ok(blUiSrc.includes("const resultWidth='100%';") && !blUiSrc.includes("cellWidth*20)+'px'"), "矩阵 table 宽 100%（colgroup 仍给 px 最小列宽）");
  for (const keep of [".bl-matrix-scroll{width:100%;overflow-x:auto", ".bl-matrix .bl-project{position:sticky", ".bl-matrix .bl-score{position:sticky"]) {
    assert.ok(styleSrc.includes(keep), "窄屏滚动/粘性列保留：" + keep);
  }
  assert.ok(styleSrc.includes(".bl-overview{display:grid;grid-template-columns:minmax(260px,calc(380px * var(--ui-fs))) minmax(0,1fr)"), "雷达+得分表铺满网格保留");
});

test("w3-③ Q203+Q206 快速会话布局（改既有断言理由：输入框仿 DSH 重排——输入在上、底部行工具/模型/发送、统计行移框下；保留左对齐同宽与去孤行）", () => {
  const formStart = htmlSrc.indexOf('<form id="chatForm">');
  const formEnd = htmlSrc.indexOf("</form>", formStart);
  assert.ok(formStart > 0 && formEnd > formStart, "index.html 含 #chatForm");
  const form = htmlSrc.slice(formStart, formEnd);
  for (const id of ['class="chat-controls"', 'class="chat-mode-group"', 'class="chat-attach-group"', 'id="model"', 'id="chatThinking"', 'id="chatParameters"', 'id="pickChatImages"', 'id="clearChat"', 'id="prompt"', 'class="composer-actions"', 'id="promptResizeHandle"']) {
    assert.ok(form.includes(id), "输入卡内包含 " + id);
  }
  // 输入框在上，底部行（chat-controls）内左附件/生成参数＋右模型/思考/发送；统计行（chat-dock/chatStats/chatCharCount/chatProbe）移到框下。
  assert.ok(form.indexOf('id="prompt"') < form.indexOf('class="chat-controls"'), "输入框在工具栏之上（仿 DSH 输入卡）");
  assert.ok(form.indexOf('class="chat-controls"') < form.indexOf('id="model"') && form.indexOf('id="model"') < form.indexOf('class="composer-actions"') && form.indexOf('class="composer-actions"') < form.indexOf('id="sendChat"'), "底部行顺序：左组→模型/思考→发送");
  assert.ok(htmlSrc.indexOf('</form>', formStart) < htmlSrc.indexOf('<div class="chat-dock">', formStart), "统计行在输入卡（form）外下方");
  for (const id of ['class="chat-dock"', 'id="chatStats"', 'id="chatCharCount"', 'class="composer-hint"', 'id="chatProbe"']) assert.ok(htmlSrc.slice(formEnd).includes(id), "框下统计行包含 " + id);
  assert.ok(form.indexOf('class="composer-actions"') < htmlSrc.indexOf('class="chat-dock"'), "操作按钮仍位于状态条上方");
  // 表单内除 #sendChat 外不得有 submit 型按钮（其余全部 type=button）
  const buttons = [...form.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
  for (const b of buttons) {
    if (b.includes('id="sendChat"')) continue;
    assert.ok(b.includes('type="button"'), "表单内按钮须 type=button 防误提交：" + b.slice(0, 60));
  }
  // 不回退 v33 既有节点断言
  assert.ok(htmlSrc.includes('<div class="chat-dock">') && htmlSrc.includes('class="chat-diag"'), "chat-dock/chatDiag 保留");
  // CSS：左对齐同宽
  assert.ok(styleSrc.includes("--chat-gutter: calc(20px * var(--ui-fs, 1));"), "--chat-gutter 在册");
  assert.ok(styleSrc.includes("padding: calc(16px * var(--ui-fs, 1)) var(--chat-gutter);"), "#messages 左对齐满宽（同 gutter）");
  assert.ok(styleSrc.includes("padding: 0 var(--chat-gutter) calc(12px * var(--ui-fs, 1));"), ".chat-bottom 同 gutter");
  assert.ok(!styleSrc.includes("calc((100% - var(--chat-column)) / 2)") && !styleSrc.includes("calc(var(--chat-column) + calc(48px * var(--ui-fs, 1)))"), "居中列宽与 +48px 层级退役");
  assert.ok(!appSrc.includes('$("chatStats").textContent = "就绪"'), "不再写孤立「就绪」行");
  assert.ok(!styleSrc.includes("#chat .chat-dock:has(#chatStats:empty):has(#chatProbe[hidden])") && styleSrc.includes("#chat #chatStats:empty { display: none; }"), "框下统计行常驻（字数/Enter 提示），仅空 chatStats 节点隐藏（无「就绪」孤行）");
  assert.ok(styleSrc.includes("#chat .chat-controls {\n  display: flex;\n  flex-wrap: wrap;") , "工具栏样式保留");
});

test("w3-④ Q204 输入框高度可调（改既有断言理由：原生 resize:vertical 与 autoGrow/RO 互相回弹致反向/手柄不明显 → 改 resize:none + 明显把手；v49 再改：把手置顶/向上拖增高 maxH=min(40vh,360*fs)）", () => {
  const promptRule = styleSrc.slice(styleSrc.indexOf("#chat #prompt {"), styleSrc.indexOf("}", styleSrc.indexOf("#chat #prompt {")) + 1);
  assert.ok(promptRule.includes("resize: none;"), "禁用原生 resize（改用自定把手）");
  assert.ok(promptRule.includes("min-height: calc(52px * var(--ui-fs, 1));") && promptRule.includes("max-height: 40vh;") && promptRule.includes("overflow-y: auto;"), "min 2 行 / max 40vh / 超出滚动");
  for (const needle of [
    "function autoGrowPrompt()",
    "function resetPromptHeight()",
    "function setPromptHeight(height)",
    "promptManualH",
    'el.style.height = "auto";',
    "Math.round(window.innerHeight * 0.4)",
    'addEventListener("input", autoGrowPrompt)',
    'addEventListener("change", autoGrowPrompt)',
    'promptResizeHandle.addEventListener("pointerdown"',
    "promptDragging.startH - (e.clientY - promptDragging.startY)", // v49：向上拖（clientY 减小）→ 增高
    "resetPromptHeight();",
  ]) {
    assert.ok(appSrc.includes(needle), "app.js 含 " + needle);
  }
  assert.ok(!appSrc.includes('new ResizeObserver(() => {\n      const el = $("prompt");'), "不再用 ResizeObserver 猜手动高度（消除反向回弹）");
  assert.ok(styleSrc.includes("#chat .composer-resize-handle {") && styleSrc.includes("cursor: ns-resize;") && styleSrc.includes("#chat .composer-resize-grip {"), "明显拖高把手样式在册");
  assert.ok(htmlSrc.includes('id="promptResizeHandle"') && htmlSrc.includes('role="separator"') && htmlSrc.includes('class="composer-resize-grip"'), "把手节点在册");
  assert.ok(appSrc.includes('$("prompt").onkeydown = (e) => {\n    if (e.key === "Enter" && !e.shiftKey && !e.isComposing)'), "Enter 发送/Shift+Enter 换行保留");
  assert.ok(appSrc.includes('$("prompt").value = ""; clearSelectedMedia(); paintPromptCount(); resetPromptHeight();'), "发送后复位高度");
});

test("w3-⑤ Q205 思考强度完整档位：DSH 词表/预算全档、qwen4 与通用 parser 两套能力、请求映射三式", () => {
  assert.deepEqual(THINKING_LEVELS, ["off", "minimal", "low", "medium", "high", "xhigh", "max"], "DSH 完整词表（升序）");
  for (const [lv, label] of Object.entries({ off: "关闭", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最大" })) {
    assert.equal(THINKING_LEVEL_LABELS[lv], label, "中文标签 " + lv);
  }
  for (const lv of ["minimal", "low", "medium", "high", "xhigh", "max"]) assert.ok(Number.isFinite(thinkingBudgets[lv]) && thinkingBudgets[lv] > 0, "预算 " + lv);
  // qwen4 完整 7 档映射（模板接受 xhigh/medium/low＋high→xhigh 别名；minimal→low、max→xhigh 归并；off→不传 effort）
  const qwen4 = { args: ["/nonexistent/model", "--reasoning-parser", "qwen4"] };
  assert.equal(chatConfig(qwen4).thinking, true);
  const capQ = chatThinkingCapabilities(qwen4);
  assert.deepEqual(capQ.thinkingLevels, ["off", "minimal", "low", "medium", "high", "xhigh", "max"], "qwen4 能力七档");
  assert.equal(capQ.thinkingMode, "reasoning-effort");
  assert.deepEqual(capQ.effortMap, { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "xhigh" });
  assert.deepEqual(harnessThinking(qwen4).reasoningEfforts, { off: null, minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "xhigh" });
  // 通用带推理解析器模型：token-budget 模式全 7 档（不写死 qwen4 3 档）
  const other = { args: ["/nonexistent/model", "--reasoning-parser", "deepseek_r1"] };
  const capO = chatThinkingCapabilities(other);
  assert.deepEqual(capO.thinkingLevels, ["off", "minimal", "low", "medium", "high", "xhigh", "max"], "其他模型 7 档全开");
  assert.equal(capO.thinkingMode, "token-budget");
  assert.equal(capO.effortMap.max, "max");
  assert.equal(Object.keys(harnessThinking(other).reasoningEfforts).length, 7);
  // 无推理解析器：空能力
  const none = chatThinkingCapabilities({ args: ["/nonexistent/model"] });
  assert.deepEqual(none.thinkingLevels, []);
  assert.equal(none.thinkingMode, "");
  assert.deepEqual(harnessThinking({ args: ["/nonexistent/model"] }), {});
  // 前端选项生成（中文标签＋模型默认）
  const optsQ = thinkingOptionList(capQ);
  assert.deepEqual(optsQ.map((o) => o.value), ["default", "off", "minimal", "low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(optsQ.map((o) => o.label), ["模型默认", "关闭", "极低", "低", "中", "高", "极高", "最大"]);
  const optsO = thinkingOptionList(capO);
  assert.equal(optsO.length, 8);
  assert.deepEqual(optsO.slice(1).map((o) => o.label), ["关闭", "极低", "低", "中", "高", "极高", "最大"]);
  assert.deepEqual(thinkingOptionList(none), [{ value: "default", label: "模型默认" }]);
  // 静态接线：路由合并能力＋请求三式映射＋动态选项
  assert.ok(serverSrc.includes("{ ...chatConfig(p), ...chatThinkingCapabilities(p), ...chatMediaInfo(p) }"), "server chat-config 返回能力声明");
  for (const needle of [
    "thinkingOptionList(chatDefaults)",
    "thinkingSelect.replaceChildren(...thinkingOptions.map((o) => new Option(o.label, o.value)))",
    'kwargs.reasoning_effort = (chatDefaults.effortMap && chatDefaults.effortMap[effort]) || effort;',
    "result.thinking_token_budget = budget;",
    "result.chat_template_kwargs = kwargs;",
    "current model".length ? "当前模型不支持所选思考档位" : "",
    "可用思考档位：",
    "chatDefaults.thinkingMode",
  ]) {
    if (needle) assert.ok(appSrc.includes(needle), "app.js 含 " + needle);
  }
  assert.ok(!htmlSrc.includes('<option value="low">低</option>'), "index.html 不再写死思考档位选项（由能力动态生成）");
  assert.ok(htmlSrc.includes('<select id="chatThinking"').valueOf(), "chatThinking 节点保留");
});

test("w3-⑥ Q207 逐消息调试信息：摘要行/底部 footer 格式（缺失「—」不伪造）＋meta 随会话持久化＋请求体剥离 meta", () => {
  assert.equal(buildMessageMetaSummary({ promptTokens: 470, completionTokens: 56, reasoningChars: 812 }), "输入 470 / 输出 56 Token · 思考 812 字符");
  assert.equal(buildMessageMetaFooter({ promptTokens: 470, completionTokens: 56, reasoningChars: 812, elapsedMs: 1500 }), "输入 470 / 输出 56 Token · 思考 812 字符 · 耗时 1.5 秒");
  assert.equal(buildMessageMetaSummary({ promptTokens: null, completionTokens: undefined, reasoningChars: null }), "输入 — / 输出 — Token · 思考 — 字符", "缺失字段显示「—」不伪造");
  assert.equal(buildMessageMetaFooter({}), "输入 — / 输出 — Token · 思考 — 字符", "无耗时字段不追加耗时");
  assert.equal(buildMessageMetaSummary({ promptTokens: 1, completionTokens: 2, reasoningChars: 0 }), "输入 1 / 输出 2 Token · 思考 0 字符", "思考 0 字符为合法值");
  // app.js 接线
  for (const needle of [
    "function message(role, content, meta)",
    "buildMessageMetaFooter(meta)",
    "for (const m of chat) message(m.role, m.content, m.meta);",
    'assistantEntry = { role: "assistant", content: result };',
    "if (assistantEntry) assistantEntry.meta = finalMeta;",
    'metaEl.className = "message-meta";',
    'thinkMeta.textContent = " · " + buildMessageMetaSummary(m);',
    '"meta" in m ? (({ meta: _meta, ...rest }) => rest)(m) : m',
    'aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>\';',
  ]) {
    assert.ok(appSrc.includes(needle), "app.js 含 " + needle);
  }
  // 摘要行追加 thinking-meta 占位（在 thinking-label 之后、caret 之前）
  const thinkSumLine = appSrc.slice(appSrc.indexOf("thinkSum.innerHTML ="), appSrc.indexOf("const thinkLabel = thinkSum.querySelector"));
  assert.ok(thinkSumLine.includes('<span class="thinking-meta" hidden></span>'), "思考摘要行含 .thinking-meta 追加位");
  assert.ok(styleSrc.includes("#chat .message.assistant .message-meta {") && styleSrc.includes("#chat .message.assistant details.thinking summary .thinking-meta {"), "message-meta / thinking-meta 样式在册");
  // 旧消息兼容：message() 在无 meta 时不追加 footer（守卫在 meta && typeof meta === "object"）
  assert.ok(appSrc.includes('if (role === "assistant" && meta && typeof meta === "object")'), "旧消息无 meta 不显示 footer（加载兼容）");
  // #chatStats 保留
  assert.ok(appSrc.includes("buildChatStatusItems({") && htmlSrc.includes('id="chatStats"'), "#chatStats 底部状态条保留");
});
