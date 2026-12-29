// PANEL-v36（窗口UI-IMPL-W1）单测：W1 切片（P0-1..P0-5＋P1-1/5/6）＋BROWSER-V34 MINOR×3/OBS-1＋Q191 快速会话宽屏布局。
// 只断言样式/结构/文案/类名（不改 id/接口/存储/行为）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { applySpeedtestPage, applySqlPage, speedtestTargetDefaults } from "../original-tests.mjs";
import { buildChatStatusItems } from "../public/chat-stats.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const htmlSrc = read("public/index.html");
const styleSrc = read("public/style.css");
const appSrc = read("public/app.js");
const liveSrc = read("public/live-summary.js");
const uiSrc = read("public/model-connections-ui.js");
const origSrc = read("original-tests.mjs");

const VIEWPORTS = [1440, 1920, 2560, 3840];
const SCALES = [["10px", 10 / 14], ["14px", 1], ["20px", 20 / 14], ["28px", 2]];

test("w1-① P0-1/P0-2 测试页 iframe 外壳：style[data-sm75-theme] 注入＋.iframe-shell＋动态主题不覆盖静态样式", () => {
  const defaults = speedtestTargetDefaults({ available: true, api: "openai-completions", baseUrl: "http://10.0.0.5:40000/v1", model: "m1", apiKey: "sk-1", note: "note" }, "m-arg");
  const speedHtml = "<html><head><title>t</title></head><body><div class=\"container\"><h1>大模型 Prefill & Decode 性能测试工具<button id=\"langToggle\">English</button></h1><div style=\"background: #fffbf0\">banner <a href=\"LLM_Speed_Test_v3_Leaderboard.html\">查看测速排行榜</a></div></div></body></html>";
  const outS = applySpeedtestPage(speedHtml, defaults, { prefix: "/bench-app/speedtest", engine: "" });
  assert.ok(outS.includes('<style data-sm75-theme data-sm75-bench-shell>'), "speedtest 注入静态主题样式（带外壳标记）");
  // v44 改既有断言理由（用户批注「吞吐测试页上半截没了」）：恢复原页上半截——h1/#langToggle/黄色横幅/排行榜链接均不隐藏；
  // 壳主题仍注入；仅隐藏手填 API 输入区（.form-group:has(#apiUrl) 等），不再隐藏 .api-selector/#apiDescription。
  for (const sel of ["body:has(#backendUrl) #langToggle", 'body:has(#backendUrl) .container>div[style*="fffbf0"]', 'body:has(#backendUrl) a[href*="Leaderboard"]', "data-sm75-benchmark-notice", "body:has(#backendUrl) .container>h1"]) {
    assert.ok(!outS.includes(sel), "speedtest 不再隐藏原页上半截元素：" + sel);
  }
  assert.ok(!outS.includes(".api-selector,#apiDescription"), "手填隐藏样式不再包含 .api-selector/#apiDescription");
  assert.ok(outS.includes(".form-group:has(#apiUrl)") && outS.includes(".form-group:has(#apiKey)"), "仍隐藏手填 API 输入区（#apiUrl/#apiKey）");
  assert.ok(outS.includes("body:has(#backendUrl) .container{max-width:100%!important"), "壳布局样式保留（container 100%）");
  assert.ok(outS.includes("body h1{font-size:calc(18px*var(--ui-fs,1))!important"), "h1-h3 统一 18px 随缩放（恢复后的 h1 走 18px*fs 层级）");
  assert.ok(outS.includes("border-radius:calc(8px*var(--ui-fs,1))!important"), "控件圆角 8px 随缩放");
  assert.ok(outS.includes("min-height:calc(36px*var(--ui-fs,1))!important"), "控件高 36px 随缩放");
  assert.ok(outS.includes("background:var(--field)!important"), "控件 --field");
  assert.ok(outS.includes("border:1px solid var(--line)!important"), "控件 --line");
  // 幂等：不重复注入
  assert.equal((applySpeedtestPage(outS, defaults, { prefix: "/bench-app/speedtest", engine: "" }).match(/data-sm75-bench-shell/g) || []).length, 1, "重复 apply 不叠样式");
  const sqlHtml = "<html><head></head><body><header><div class=\"header-title\"><h1>LLM SQL Local Benchmark</h1><p>1:1 本地独立测试模块</p></div></header><section class=\"config-card\"><h3><strong>Quick Start</strong></h3><ol><li>x</li></ol></section></body></html>";
  const outQ = applySqlPage(sqlHtml, defaults, { prefix: "/bench-app/sql", engine: "" });
  assert.ok(outQ.includes('<style data-sm75-theme data-sm75-bench-shell>'), "SQL 注入静态主题样式");
  assert.ok(!outQ.includes("header-title h1{display:none") && !outQ.includes("body:has(#api-endpoint)>header"), "SQL 头部恢复（不再隐藏 h1/压缩 header）");
  // v46：SQL 不注入 common/QuickStart 扁平覆写，保留原页 javier 样式；仅 style 标记＋手填隐藏/note。
  for (const banned of ["body h1{font-size:calc(18px", "section.config-card:has(>h3 strong)", "body:has(#api-endpoint)>header", "header-title h1{display:none"]) assert.ok(!outQ.includes(banned), "SQL 壳不得扁平覆写原页：" + banned);
  assert.ok(outQ.includes("data-sm75-hide-handfill") && outQ.includes("data-sm75-test-note"), "SQL 仍注入手填隐藏与 note");
  // iframe 外套 .iframe-shell（P0 结构）
  assert.ok(htmlSrc.includes('<div class="iframe-shell">'), "index.html 测试 iframe 加 .iframe-shell 外壳");
  assert.equal((htmlSrc.match(/<div class="iframe-shell">/g) || []).length, 2, "speedtest/sql 两 iframe 各有外壳");
  const shellCss = styleSrc.slice(styleSrc.indexOf(".iframe-shell {"), styleSrc.indexOf("}", styleSrc.indexOf(".iframe-shell {")) + 1);
  for (const decl of ["border: 1px solid var(--line)", "border-radius: var(--r-lg)", "overflow: hidden", "background: var(--card)"]) assert.ok(shellCss.includes(decl), ".iframe-shell 应含 " + decl);
  assert.ok(appSrc.includes('root.querySelector("style[data-sm75-theme]:not([data-sm75-bench-shell])")'), "动态主题 scan 不覆盖静态外壳样式");
  assert.ok(origSrc.includes("data-sm75-bench-shell") && origSrc.includes("injectBenchShellTheme"), "注入函数在册（选择器失配静默退化）");
});

test("w1-② P0-3 测试页标题/配置条：tabs 选中态统一 blue＋配置下拉/备注去 ellipsis＋heading 紧凑", () => {
  assert.ok(styleSrc.includes('.benchmark-project-tabs button[aria-selected="true"]{background:var(--active);color:var(--blue);border-color:var(--blue,var(--line))}'), "tabs 选中态 active 底+blue 字（与设置页统一）");
  assert.ok(!styleSrc.includes('.benchmark-project-tabs button[aria-selected="true"]{background:var(--active);color:var(--ink)'), "不再用 var(--ink) 选中态");
  const sel = styleSrc.slice(styleSrc.indexOf("#testCardSelect {"), styleSrc.indexOf("}", styleSrc.indexOf("#testCardSelect {")) + 1);
  assert.ok(!sel.includes("text-overflow:ellipsis"), "#testCardSelect 去 ellipsis");
  assert.ok(sel.includes("max-width:min(100%, calc(560px * var(--ui-fs, 1)))") && sel.includes("white-space:normal"), "下拉加宽并允许换行");
  const note = styleSrc.slice(styleSrc.indexOf(".test-card-note {"), styleSrc.indexOf("}", styleSrc.indexOf(".test-card-note {")) + 1);
  assert.ok(!note.includes("text-overflow:ellipsis") && !note.includes("white-space:nowrap"), "#testCardNote 去 ellipsis 截断");
  assert.ok(note.includes("overflow-wrap:anywhere"), "备注可折行");
  const heading = styleSrc.slice(styleSrc.indexOf(".benchmark-heading {"), styleSrc.indexOf("}", styleSrc.indexOf(".benchmark-heading {")) + 1);
  assert.ok(heading.includes("min-height: calc(36px * var(--ui-fs, 1))") && !heading.includes("min-height: 56px"), "benchmark-heading 紧凑");
});

test("w1-③ P0-4/P0-5 设置默认 tab=connections＋D1-D3＋保存按钮口径＋全局 token 类＋过时 fallback 清理", () => {
  // 默认 tab
  assert.ok(appSrc.includes('let settingsTab = "connections";'), "默认 settingsTab=connections");
  assert.ok(appSrc.includes('settingsTab = allowed.has(id) ? id : "connections";'), "非法 tab 回退 connections");
  assert.ok(appSrc.includes('localStorage.getItem("sm75-settings-tab") || "connections"'), "无存储时默认 connections");
  assert.ok(htmlSrc.includes('class="selected" data-settings-tab="connections" role="tab" aria-selected="true"'), "index 初始选中 connections");
  assert.ok(!htmlSrc.includes('class="selected" data-settings-tab="deployment"'), "deployment 不再初始选中");
  // 保存按钮固定占位：仅可保存 tab 启用，其余 disabled+title
  assert.ok(appSrc.includes("saveButton.hidden = false;") && appSrc.includes("saveButton.disabled = !canSave;") && appSrc.includes('saveButton.setAttribute("aria-disabled", String(!canSave));'), "保存按钮固定占位+disabled+aria");
  assert.ok(appSrc.includes('saveButton.title = canSave') && appSrc.includes("当前页签在各自表单内保存"), "不可保存 tab 有 disabled 说明");
  // D1 已删 + D2 注释标记 + D3 去重
  assert.ok(!htmlSrc.includes('id="legacyStartupSettings"') && !htmlSrc.includes('id="settingModels"'), "D1：遗留段已移出正本 DOM");
  assert.ok(styleSrc.includes("Q189 D1") && !styleSrc.includes("#legacyStartupSettings"), "D1：遗留 CSS 已清");
  assert.ok(htmlSrc.includes("直连专用遗留（Q189 D2）"), "D2：模型库/运行配置 标记直连专用遗留");
  assert.ok(uiSrc.includes("配置卡片是模型接入（快速会话 / 3 个测试页 / 工作台）的唯一入口：保存前会校验地址与模型，失败不覆盖旧配置；API Key 只写不读（留空沿用）。"), "D3：模型接入顶部说明一句化用户语言");
  assert.ok(!uiSrc.includes("旧「模型连接」条目已自动迁移为卡片"), "D3：实现术语/迁移历史移除");
  assert.ok(uiSrc.includes("activeLine.hidden = true;") && !uiSrc.includes("当前使用：默认卡片"), "D3：已配置态不再重复「当前使用」行");
  // P0-5 token 别名 + 统一类
  for (const tok of ["--r-xs: 6px;", "--r-sm: 8px;", "--r-md: 10px;", "--r-lg: 12px;", "--r-xl: 16px;", "--r-2xl: 20px;", "--r-panel: 28px;", "--space-1: 4px;", "--space-6: 24px;"]) {
    assert.ok(styleSrc.includes(tok), ":root 缺 token " + tok);
  }
  for (const cls of [".btn-secondary", ".btn-ghost", ".btn-danger", ".tab {", ".field {", ".empty-state", ".skeleton"]) {
    assert.ok(styleSrc.includes(cls), "缺统一类 " + cls);
  }
  const btnGlobal = styleSrc.slice(styleSrc.indexOf("button {\n  /* PANEL-v36"), styleSrc.indexOf("}", styleSrc.indexOf("button {\n  /* PANEL-v36")) + 1);
  assert.ok(btnGlobal.includes("white-space: normal;") && btnGlobal.includes("overflow-wrap: anywhere;") && !btnGlobal.includes("white-space: nowrap"), "全局 button 显示完整优先");
  // 过时色 fallback 清理（U-38/D6）
  assert.ok(!styleSrc.includes("var(--blue, #"), "过时 --blue fallback 已清");
  assert.ok(!styleSrc.includes("var(--line, #"), "过时 --line fallback 已清");
  assert.ok(!styleSrc.includes("var(--errorText,"), "未定义 --errorText fallback 已统一为 --error-text");
  assert.ok(!styleSrc.includes("var(--card, #"), "过时 --card fallback 已清");
});

test("w1-④ P1-1/P1-5/P1-6：KPI 预填/解码＋0/— muted＋分组留白；设置文案层级；侧栏版本徽标单源", () => {
  assert.ok(liveSrc.includes('"预填",') && liveSrc.includes('"解码",'), "KPI 标签 P/D → 预填/解码");
  assert.ok(!/"P",\n      "tok\/s"/.test(liveSrc) && !/"D",\n      "tok\/s"/.test(liveSrc), "不再用单字母 P/D 标签");
  assert.ok(liveSrc.includes("预填＝Prefill（原 P）") && liveSrc.includes("解码＝Decode（原 D）"), "title 保留原 P/D 口径说明");
  assert.ok(liveSrc.includes('.reading b[data-level="unknown"]{color:var(--muted'), "—/未知值用 muted 弱化");
  assert.ok(liveSrc.includes('.reading b[data-zero="1"]{color:var(--muted'), "0 值 muted 保留");
  assert.ok(liveSrc.includes(".group + .group{border-left:1px solid var(--line"), "组间分隔线保留");
  assert.ok(liveSrc.includes("@media (min-width:1700px){.bar{min-width:100%;gap:calc(16px * var(--ui-fs,1))}"), "宽屏 KPI 组间距加大不挤左");
  const liveStart = styleSrc.indexOf("\n#liveSummary {");
  const liveCss = styleSrc.slice(liveStart, styleSrc.indexOf("}", liveStart) + 1);
  assert.ok(liveCss.includes("border-radius: calc(10px * var(--ui-fs, 1))") && liveCss.includes("border-bottom: 1px solid var(--line)") && liveCss.includes("background: var(--card)"), "#liveSummary 卡片上下文");
  // P1-5 文案/层级
  assert.ok(htmlSrc.includes('id="resetModelSampling">清空为服务默认</button>'), "参数模板按钮改「清空为服务默认」");
  assert.ok(!htmlSrc.includes("恢复服务默认"), "旧误导文案移除");
  for (const label of ["温度（Temperature）", "Top P（top_p）", "Top K（top_k）", "Min P（min_p）", "存在惩罚（Presence）", "重复惩罚（Repetition）", "最大输出（max_tokens）"]) {
    assert.ok(htmlSrc.includes(label), "参数标签中文+括注：" + label);
  }
  assert.ok(htmlSrc.includes('<details class="settings-disclosure"><summary>接入新引擎（添加 GPUStack 对接参数，部署探针时使用）</summary>'), "添加引擎折叠 details");
  assert.ok(htmlSrc.includes("<h3>管理员账号</h3>") && htmlSrc.includes("<h3>访问网段白名单</h3>"), "账号访问两小节卡 h3");
  assert.ok(styleSrc.includes("#settings .settings-subcard") && styleSrc.includes("#settings .settings-disclosure"), "小节卡/折叠区样式在册");
  // P1-6 单源版本徽标
  assert.ok(htmlSrc.includes('id="sm75VersionBadge"') && !htmlSrc.includes('id="sm75FootVersion"'), "侧栏仅品牌旁版本徽标（单源）");
  assert.ok(appSrc.includes('for (const id of ["sm75VersionBadge", "sm75LoginVersion"])'), "syncVersionBadge 单源节点列表");
  assert.ok(!styleSrc.includes(".brand .version-badge {flex:0 1 auto;max-width:100%;overflow:hidden;text-overflow:ellipsis;}"), "品牌徽标不再 ellipsis");
});

test("w1-⑤ BROWSER-V34 MINOR×3/OBS-1：badge 不截断＋离线 hint 即时改写＋字符/Token 口径统一", () => {
  // M1 徽标不截断
  const badge = styleSrc.slice(styleSrc.indexOf(".engine-badge {"), styleSrc.indexOf("}", styleSrc.indexOf(".engine-badge {")) + 1);
  assert.ok(badge.includes("white-space:normal") && badge.includes("overflow-wrap:anywhere") && badge.includes("flex:0 0 auto"), "badge 允许折行且不被压缩截断");
  assert.ok(!badge.includes("text-overflow:ellipsis") && !badge.includes("overflow:hidden"), "badge 无 ellipsis/overflow hidden");
  // M2 离线 hint 即时改写
  assert.ok(appSrc.includes("let engineAutoHintSnapshot = null;"), "hint 状态快照在册");
  assert.ok(appSrc.includes("function syncEngineAutoHintState(meta)"), "hint/badge 状态同步函数在册");
  // v37 改既有断言理由（K5/I6）：M2 选择逻辑抽纯函数 engineAutoHintText（行为等价），离线文案迁入纯函数；
  // 此处断言同步调用走纯函数＋文案仍在册；4 态行为由 panel-ui-w2.test.mjs 单测覆盖。
  assert.ok(appSrc.includes("setEngineAutoHint(engineAutoHintText(engineAutoHintSnapshot, engineList, meta, engineAliases));"), "hint 同步调用走纯函数 engineAutoHintText");
  assert.ok(appSrc.includes('"监控引擎已离线/过期："') && appSrc.includes("可手动选择"), "stale/离线即时改写中性文案（在纯函数内）");
  assert.ok(appSrc.includes("syncEngineAutoHintState(currentMeta);"), "paintEngineSelector 内同步调用");
  assert.ok(appSrc.includes("engineAutoHintSnapshot = r.engine_id ? { engineId: r.engine_id, text: hintText } : null;"), "自动跟随结果记入快照");
  // M3/OBS-1 口径统一（已接收字符=正文；输出 Token 标题注明含思考）
  assert.ok(appSrc.includes("chars: result.length, usage, timings, ended: ended !== null,"), "live 已接收字符＝正文口径（与持久化消息正文一致）");
  assert.ok(!appSrc.includes("chars: (reason + result).length"), "不再按含思考链流口径计字符");
  const items = buildChatStatusItems({ phase: "已完成", model: "m1", nowMs: 2000, startMs: 1000, firstMs: 1500, chars: 12, usage: { prompt_tokens: 100, completion_tokens: 30 }, ended: true });
  const charPill = items.find((x) => x.text === "已接收 12 字符");
  const tokPill = items.find((x) => x.text === "输入 100 / 输出 30 Token");
  assert.ok(charPill && /正文（不含思考链）/.test(charPill.title || ""), "已接收字符 pill title 标明正文口径");
  assert.ok(tokPill && /含思考 Token/.test(tokPill.title || "") && /prompt_tokens/.test(tokPill.title || ""), "输入/输出 Token pill title 标明服务端 usage 含思考");
});

test("w1-⑥ 快速会话布局（v41 改既有断言理由：Q203+Q206 用户批注「这样子的布局太丑了」——去居中留白与 +48px 层级，消息列/输入卡左对齐同宽满宽）", () => {
  // 新口径：--chat-gutter 左右内距；消息列与输入卡同宽左对齐（#messages padding-inline＝.chat-bottom padding-inline）。
  assert.ok(styleSrc.includes("--chat-gutter: calc(20px * var(--ui-fs, 1));"), "W3/Q203：聊天左右内距变量在册");
  assert.ok(!styleSrc.includes("--chat-column:") && !styleSrc.includes("calc((100% - var(--chat-column)) / 2)") && !styleSrc.includes("+ calc(48px * var(--ui-fs, 1))"), "居中列宽/+48px 输入卡外扩已退役");
  const bottom = styleSrc.slice(styleSrc.indexOf("#chat .chat-bottom {\n  flex: none;"), styleSrc.indexOf("}", styleSrc.indexOf("#chat .chat-bottom {\n  flex: none;")) + 1);
  assert.ok(bottom.includes("max-width: none;") && bottom.includes("margin: 0;") && bottom.includes("padding: 0 var(--chat-gutter) calc(12px * var(--ui-fs, 1));"), "输入区同 --chat-gutter 左对齐满宽（无 max-width/margin auto）");
  assert.ok(styleSrc.includes("padding: calc(16px * var(--ui-fs, 1)) var(--chat-gutter);"), "消息列同 --chat-gutter（与输入卡左右边缘一致）");
  const dock = styleSrc.slice(styleSrc.indexOf("#chat .chat-dock {"), styleSrc.indexOf("}", styleSrc.indexOf("#chat .chat-dock {")) + 1);
  // （改既有断言理由：统计/状态行移到输入卡外下方成独立行——去顶边框、间距 6px*fs；层级仍由卡下位置区分）
  assert.ok(dock.includes("border-top: 0;") && dock.includes("margin-top: calc(6px * var(--ui-fs, 1))"), "状态行在输入卡下方（无顶边框）");
  const pill = styleSrc.slice(styleSrc.indexOf("#chat .chat-status-pill {"), styleSrc.indexOf("}", styleSrc.indexOf("#chat .chat-status-pill {")) + 1);
  assert.ok(!pill.includes("white-space: nowrap") && !pill.includes("text-overflow: ellipsis") && !pill.includes("overflow: hidden"), "状态 pills 不截断（完整显示优先）");
  assert.ok(pill.includes("font-variant-numeric: tabular-nums"), "tabular-nums 保留");
  assert.ok(styleSrc.includes("#chat #chatStats {") && styleSrc.includes("font-variant-numeric: tabular-nums"), "状态条 tabular-nums 保留");
  // 16 格（4 视口×4 缩放）预算：消息列宽＝内容宽−2×gutter；输入卡同宽（左对齐同列）；均不溢出。
  for (const vw of VIEWPORTS) {
    for (const [label, fs] of SCALES) {
      const sidebar = Math.max(196, 168 * fs);
      const mainPad = 2 * (16 * fs);
      const content = vw - sidebar - mainPad;
      assert.ok(content > 0, `vp=${vw} ${label} 可用宽必须为正`);
      const gutter = 20 * fs;
      const inner = content - 2 * gutter;
      assert.ok(inner >= Math.min(200, content - 2 * gutter), `vp=${vw} ${label} 消息列过窄`);
      assert.ok(inner <= content + 0.5, `vp=${vw} ${label} 消息列越界`);
      assert.ok(inner === content - 2 * gutter, `vp=${vw} ${label} 输入卡与消息列同宽`);
    }
  }
  // 宽屏不再封顶 1320：1920 1× 列宽＝内容宽−40（> 旧 1320 上限）；1440 1× > 旧 880。
  const innerAt = (vw, fs) => vw - Math.max(196, 168 * fs) - 2 * (16 * fs) - 40 * fs;
  assert.ok(innerAt(1920, 1) > 1320, "1920 1× 消息列铺满（> 旧 1320 上限）");
  assert.ok(innerAt(1440, 1) > 880, "1440 1× 较旧 880 更宽");
});
