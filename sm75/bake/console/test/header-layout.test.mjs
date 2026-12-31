// PANEL-UI-FIX 顶栏自适应两排静态断言（零卡、无浏览器、无外部依赖）：
// 窄屏 #appHeader 可换行、#title 省略号不压引擎选择器；宽屏（含 ≥1600）允许按需换行避免溢出；
// fitHeader 观察器/aux 进侧栏逻辑保留；index.html 顶栏节点顺序固定。
// Q98/A42：P 态控件成组可理解、liveSummary 指标口径（P/D 均带 tok/s、KV 带 %）与留白。
// Q110/A55+C356：自动缩放一律 1×（1920/2560/3840 同基线，高分辨率显示更多内容）、手动档位 10–28px＋可切回自动、关键布局随 --ui-fs 缩放。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const publicDir = path.join(consoleDir, "public");
const styleSrc = fs.readFileSync(path.join(publicDir, "style.css"), "utf8");
const appSrc = fs.readFileSync(path.join(publicDir, "app.js"), "utf8");
const htmlSrc = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
const summarySrc = fs.readFileSync(path.join(publicDir, "live-summary.js"), "utf8");
const bootstrapSrc = fs.readFileSync(path.join(publicDir, "appearance-bootstrap.js"), "utf8");
const brandSrc = fs.readFileSync(path.join(consoleDir, "plugins", "sm75-brand", "lib", "client.js"), "utf8");

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Q112：app.js 纯函数单测（Node 无 DOM；仅需 document.getElementById 桩，避免模块顶层自动 mountConsole）。
if (!globalThis.document) globalThis.document = { getElementById: () => null };
const engineModule = await import("../public/app.js");

function blocks(css, selector) {
  const re = new RegExp(esc(selector) + "\\s*\\{([^}]*)\\}", "g");
  const out = [];
  let match;
  while ((match = re.exec(css))) out.push(match[1]);
  return out;
}

function oneBlock(css, selector, predicate, label) {
  const found = blocks(css, selector).find(predicate);
  assert.ok(found, label || `style.css 缺少规则 ${selector}`);
  return found;
}

function mediaBlock(css, header) {
  const start = css.indexOf(header);
  assert.ok(start >= 0, `style.css 缺少 ${header}`);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  assert.fail(`${header} 未闭合`);
}

function runBootstrap({ width = 1920, storage = {} } = {}) {
  const map = new Map(Object.entries(storage));
  const style = new Map();
  const handlers = {};
  const root = {
    dataset: {},
    style: {
      getPropertyValue: (key) => style.get(key) || "",
      setProperty: (key, value) => { style.set(key, String(value)); },
    },
  };
  const sandbox = {
    innerWidth: width,
    localStorage: {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => { map.set(key, String(value)); },
      removeItem: (key) => { map.delete(key); },
    },
    addEventListener: (name, fn) => { (handlers[name] ||= []).push(fn); },
    dispatch: (name, event = {}) => { for (const fn of handlers[name] || []) fn(event); },
    document: { documentElement: root },
  };
  vm.runInNewContext(bootstrapSrc, sandbox);
  return { sandbox, root, map, style };
}

test("顶栏基础规则：#appHeader 可换行＋高度自适应（不再固定 64px/nowrap）", () => {
  const header = oneBlock(
    styleSrc,
    "#appHeader:not([hidden])",
    (b) => b.includes("min-height:calc(64px * var(--ui-fs, 1))"),
    "style.css 缺少 #appHeader:not([hidden]) 基础规则（非媒体查询）",
  );
  for (const decl of [
    "flex-wrap:wrap",
    "height:auto",
    "min-height:calc(64px * var(--ui-fs, 1))",
    "max-height:none",
    "flex:0 0 auto",
    "gap:calc(8px * var(--ui-fs, 1))",
    "padding:calc(8px * var(--ui-fs, 1)) calc(16px * var(--ui-fs, 1))",
    "row-gap:calc(6px * var(--ui-fs, 1))",
    "white-space:normal",
  ]) {
    assert.ok(header.includes(decl), `#appHeader 基础规则应含 ${decl}`);
  }
  assert.ok(!header.includes("flex-wrap:nowrap"), "基础规则不得再固定 nowrap");
  assert.ok(!header.includes("max-height:64px"), "基础规则不得再固定 max-height:64px");
  assert.ok(!header.includes("flex:0 0 64px"), "基础规则不得再用固定 64px 弹性基准");
});

test("#appHeader #title：可收缩＋省略号（不溢出压引擎选择器），文案仅页面名（Q87/A31 去重）", () => {
  const title = oneBlock(styleSrc, "#appHeader #title", (b) => b.includes("font-weight:500"));
  // 标题改 flex:0 0 auto（不再被压缩；超长仍由 max-width+ellipsis 截断），不再撑满把引擎选择器推右。
  for (const decl of [
    "flex:0 0 auto",
    "min-width:0",
    "overflow:hidden",
    "text-overflow:ellipsis",
    "white-space:nowrap",
  ]) {
    assert.ok(title.includes(decl), `#appHeader #title 应含 ${decl}`);
  }
  assert.ok(!title.includes("flex:1 1 220px"), "Q176：标题不得再用 flex:1 1 220px 把引擎选择器推右");
  assert.ok(!title.includes("min-width:64px"), "旧的 min-width:64px 会阻止标题收缩");
  // Q87/A31 文案去重：h1#title 只显示页面名，不再拼「 · 引擎名」；引擎完整 id 由顶栏徽标显示。
  assert.ok(
    appSrc.includes('$("title").textContent = routeTitles[id];'),
    "h1#title 文案应仅为 routeTitles[id]（不拼引擎名）",
  );
  assert.ok(
    !appSrc.includes('routeTitles[id] + (engineId ? " · " + engineId : "")'),
    "h1#title 不得再拼接 · engineId（与徽标重复）",
  );
  assert.ok(appSrc.includes('$("title").title = $("title").textContent'), "h1 悬浮 title 提示保留");
  assert.ok(appSrc.includes('$("title").hidden = id === "harness"'), "工作台页隐藏 h1#title 的既有行为保留");
  assert.ok(htmlSrc.includes('<h1 id="title">'), "index.html 保留 h1#title");
  assert.ok(!/document\.title\s*=/.test(appSrc), "document.title 不改");
});

test("Q112/A57+C362 引擎选择器/徽标：徽标单行截断（完整信息进 title），不压标题", () => {
  // v37 改既有断言理由（K5/I4）：≥1600 媒体块新增 `.engine-picker{flex-wrap:wrap}` 同词命中，须限定基础块（含 min-width:0/flex:1 1 auto）。
  // 改预期理由：picker 改 flex:1 1 auto 吸收顶栏剩余宽度，提示才可单行省略且 ⋯ 固定右端。
  const picker = oneBlock(styleSrc, ".engine-picker", (b) => b.includes("flex-wrap:wrap") && b.includes("min-width:0"));
  for (const decl of ["flex:1 1 0", "min-width:0", "max-width:100%", "flex-wrap:wrap"]) {
    assert.ok(picker.includes(decl), `.engine-picker 应含 ${decl}`);
  }
  // v37（K5/I4）：选择器包装不再收缩（flex:0 0 auto），避免 fs=2 下 select 溢出 label 撞 badge。
  const label = oneBlock(styleSrc, ".engine-select-wrap", (b) => b.includes("white-space:nowrap"));
  for (const decl of ["min-width:0", "max-width:100%", "flex:0 0 auto"]) {
    assert.ok(label.includes(decl), `.engine-select-wrap 应含 ${decl}`);
  }
  const select = oneBlock(styleSrc, "#engineSelect", (b) => b.includes("height:calc(32px * var(--ui-fs, 1))"));
  for (const decl of ["min-width:0", "flex:0 1 auto", "text-overflow:ellipsis"]) {
    assert.ok(select.includes(decl), `#engineSelect 应含 ${decl}`);
  }
  // W1 M1/D4（Q87 显示完整优先；改既有断言理由：BROWSER-V34 MINOR 1920×28 截断 sw282>cw254 → 放宽为允许折行、不 ellipsis）。
  const badge = oneBlock(styleSrc, ".engine-badge", (b) => b.includes("border-radius:999px"));
  for (const decl of ["display:inline-block", "flex:0 0 auto", "min-width:0", "max-width:calc(420px", "white-space:normal", "overflow-wrap:anywhere"]) {
    assert.ok(badge.includes(decl), `.engine-badge 应含 ${decl}`);
  }
  for (const banned of ["text-overflow:ellipsis", "overflow:hidden", "white-space:nowrap"]) {
    assert.ok(!badge.includes(banned), `.engine-badge 不得再含截断规则 ${banned}`);
  }
  const badgeDot = oneBlock(styleSrc, ".engine-badge::before", (b) => b.includes("border-radius:50%"));
  assert.ok(badgeDot.includes("display:inline-block") && badgeDot.includes("margin-right:5px"), "圆点随 inline-block 徽标对齐");
  // 既有 stale/multi 徽标样式与 ≤1200 断点不回归
  assert.ok(styleSrc.includes('.engine-badge[data-state="stale"]'), "保留 stale 徽标样式");
  assert.ok(styleSrc.includes('.engine-badge[data-multi="1"]'), "保留多引擎高亮");
  const narrow = mediaBlock(styleSrc, "@media (max-width:1200px)");
  assert.ok(narrow.includes("#engineSelect") && narrow.includes("max-width:130px"), "≤1200 选择器上限保留");
  assert.ok(narrow.includes(".engine-badge") && narrow.includes("max-width:calc(300px"), "≤1200 徽标宽度上限保留（显示完整优先，超长按需折行）");
});

test("宽屏规则：≥1600 允许换行（不再强制 nowrap 溢出）＋既有间距/侧栏断点保留（Q112 顶栏精简）", () => {
  const wide = mediaBlock(styleSrc, "@media (min-width:1600px)");
  assert.ok(wide.includes("#appHeader:not([hidden])") && wide.includes("flex-wrap:wrap"), "≥1600 顶栏允许按需换行避免横向溢出（Q98）");
  const headerWide = wide.slice(wide.indexOf("#appHeader:not([hidden])"), wide.indexOf("#appHeader .engine-picker"));
  assert.ok(!headerWide.includes("nowrap"), "≥1600 不再强制顶栏单排 nowrap");
  assert.ok(wide.includes("gap:calc(10px * var(--ui-fs, 1))"), "≥1600 间距 10px 保留（随缩放）");
  // v37 改既有断言理由（K5/I4）：BROWSER-V36 MINOR 1920×28 engineSelect↔engineBadge 交叠 47px² → ≥1600 允许 picker 换行（row-gap 随缩放），不再强制单排。
  assert.ok(wide.includes(".engine-picker") && wide.includes("flex-wrap:wrap"), "≥1600 引擎选择器允许换行（v37 修 1920×28 交叠）");
  assert.ok(wide.includes("row-gap:calc(4px * var(--ui-fs, 1))"), "≥1600 picker 换行行距随 --ui-fs");
  assert.ok(!wide.includes("flex-wrap:nowrap"), "≥1600 媒体块不得再有 flex-wrap:nowrap");
  const mid = styleSrc.slice(styleSrc.indexOf("@media (max-width:1450px) and (min-width:1000px)"));
  assert.ok(mid.includes("--sm75-sidebar-width:164px"), "≤1450 侧栏宽度断点保留");
  // Q112/A57：运行配置选择器收进溢出菜单，不再占用顶栏宽度预算；旧顶栏 #active 宽度断点移除。
  assert.ok(!styleSrc.includes("#appHeader #active"), "顶栏不再直接布局 #active（已收进 #headerOverflowPanel）");
  assert.ok(styleSrc.includes("#appHeader .header-overflow-panel #active"), "溢出菜单内运行配置选择器样式在册");
  // 基础规则不得把宽屏 nowrap 删掉：第一处 #appHeader:not([hidden]) 应为 wrap
  assert.ok(
    blocks(styleSrc, "#appHeader:not([hidden])")[0].includes("flex-wrap:wrap"),
    "首条 #appHeader 规则应为 wrap（宽屏由媒体查询收紧为 nowrap）",
  );
});

test("Q112/A57 fitHeader 适配：顶栏不再把控件搬入侧栏；溢出菜单交互/KPI strip 独立条在册", () => {
  for (const needle of [
    "const fitHeader = () => {",
    "new ResizeObserver(queueHeaderLayout)",
    "headerSizeObserver.observe(header)",
    'headerSizeObserver.observe($("liveSummary"))',
    'headerSizeObserver.observe($("enginePicker"))',
    "new MutationObserver(queueHeaderLayout)",
    'header.dataset.auxInSidebar !== "false"',
    'header.dataset.auxInSidebar = "false"',
    "const headerOverflow = $(\"headerOverflow\")",
    "const setHeaderOverflow = (open) => {",
    'headerOverflow.setAttribute("aria-expanded", String(open))',
    'if (event.key === "Escape"',
  ]) {
    assert.ok(appSrc.includes(needle), `app.js 应保留/适配 ${needle}`);
  }
  assert.ok(!appSrc.includes('document.getElementById("sidebarActiveProfile").append'), "不再把顶栏辅助控件搬进侧栏");
  assert.ok(!appSrc.includes("headerAux"), "旧 headerAux 搬迁逻辑已移除");
  // liveSummary 独立成条：可收缩、横向兜底滚动、不裁切；未登录隐藏。
  const strip = oneBlock(styleSrc, "#liveSummary", (b) => b.includes("flex: 0 0 auto") && b.includes("border-bottom"));
  for (const decl of ["min-width: 0", "max-width: 100%", "overflow-x: auto", "background: var(--card)"]) {
    assert.ok(strip.includes(decl), `#liveSummary 独立条应含 ${decl}`);
  }
  assert.ok(styleSrc.includes('main:not([data-auth="authenticated"]) > #liveSummary'), "未登录页隐藏 KPI strip");
  assert.ok(!styleSrc.includes("#appHeader #liveSummary"), "旧 #appHeader #liveSummary 规则已移除");
  // 顶栏容器不裁剪（子项省略号自身裁剪）
  const header = oneBlock(styleSrc, "#appHeader:not([hidden])", (b) => b.includes("min-height:calc(64px * var(--ui-fs, 1))"));
  assert.ok(header.includes("overflow:visible"), "顶栏容器保留 overflow:visible");
  assert.ok(header.includes("position:relative"), "顶栏为溢出面板提供定位上下文");
});

test("Q112/A57 index.html 顶栏节点顺序与分层：标题/引擎/更多控制 → 溢出菜单（运行配置/P 态/日志/退出/任务），KPI strip 在 header 之后", () => {
  const headerStart = htmlSrc.indexOf('<header id="appHeader"');
  const headerEnd = htmlSrc.indexOf("</header>", headerStart);
  assert.ok(headerStart >= 0 && headerEnd > headerStart, "index.html 应有 header#appHeader");
  const header = htmlSrc.slice(headerStart, headerEnd);
  const order = [
    'id="title"',
    'id="enginePicker"',
    'id="engineSelect"',
    'id="engineBadge"',
    'id="workspaceToolbar"',
    'id="state"',
    'id="headerOverflow"',
    'id="headerOverflowPanel"',
    'id="active"',
    'id="sm75PGroup"',
    'id="sm75P8"',
    'id="sm75PActive"',
    'id="sm75PIdleSeconds"',
    'id="sm75PIdleApply"',
    'id="monitorLogs"',
    'id="signout"',
    'id="taskToggle"',
  ].map((needle) => header.indexOf(needle));
  for (let i = 0; i < order.length; i++) assert.ok(order[i] >= 0, `顶栏缺少节点 ${order[i]}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, "顶栏节点顺序保持（页面头 → 溢出面板）");
  assert.ok(header.includes('id="headerOverflow"') && header.includes('aria-label="更多控制"'), "⋯ 更多控制按钮带 aria-label");
  assert.ok(header.includes('aria-controls="headerOverflowPanel"') && header.includes('id="headerOverflowPanel"'), "溢出按钮与面板关联");
  // liveSummary 已移出 appHeader，位于 header 之后、monitor section 之前
  const liveAt = htmlSrc.indexOf('id="liveSummary"');
  assert.ok(liveAt > headerEnd, "liveSummary 位于 #appHeader 之后（独立 KPI strip）");
  assert.ok(liveAt < htmlSrc.indexOf('<section id="monitor"'), "liveSummary 位于监控 section 之前");
  assert.equal(htmlSrc.split('id="liveSummary"').length - 1, 1, "liveSummary 全页仅 1 个");
  // 所有顶栏/溢出控件 ID 全页唯一
  for (const id of ["title", "enginePicker", "engineSelect", "engineBadge", "workspaceToolbar", "state", "headerOverflow", "headerOverflowPanel", "active", "sm75PGroup", "sm75P8", "sm75PActive", "sm75PIdleSeconds", "sm75PIdleApply", "monitorLogs", "signout", "taskToggle", "taskCount", "liveSummary"]) {
    assert.equal(htmlSrc.split(`id="${id}"`).length - 1, 1, `id="${id}" 应全页唯一`);
  }
});

test("Q112/A57 无游离 > 文本：index.html 解析后文本节点不含 >（旧 index.html:59 裸 > 已删）", () => {
  // 去掉标签后仅剩文本内容；若出现裸 ">" 视为游离文本节点回归。
  const textOnly = htmlSrc.replace(/<[^>]*>/g, "\n");
  assert.ok(!textOnly.includes(">"), "index.html 解析后文本节点不得含游离 >");
  assert.ok(!/>\s*>\s*</.test(htmlSrc), "不得出现 >< 之间的空文本 > 节点");
  assert.ok(!htmlSrc.includes('</button>\n        ><button id="signout"'), "旧 monitorLogs 后裸 > 已删除");
});

test("Q98/A42+Q112/A57 P 态控件成组可理解：收进溢出菜单，图标配可见文字（不裸 emoji）＋tooltip/aria/ID 保留", () => {
  const headerStart = htmlSrc.indexOf('<header id="appHeader"');
  const header = htmlSrc.slice(headerStart, htmlSrc.indexOf("</header>", headerStart));
  const panelStart = header.indexOf('id="headerOverflowPanel"');
  assert.ok(panelStart >= 0, "index.html 应有 #headerOverflowPanel 溢出面板");
  const panel = header.slice(panelStart);
  const groupStart = panel.indexOf('id="sm75PGroup"');
  assert.ok(groupStart >= 0, "溢出面板内应有 #sm75PGroup 分组容器");
  const groupEnd = panel.indexOf('<div class="header-overflow-actions">', groupStart);
  assert.ok(groupEnd > groupStart, "P 态分组应在操作按钮区之前结束");
  const group = panel.slice(groupStart, groupEnd);
  assert.ok(group.includes('class="header-pstate"'), "P 态控件保留 header-pstate 成组样式");
  assert.ok(group.includes('role="group"') && group.includes('aria-label="P 态与空闲超时控制"'), "分组语义与 aria-label 在册");
  for (const id of ["sm75P8", "sm75PActive", "sm75PIdleSeconds", "sm75PIdleApply"]) {
    assert.ok(group.includes(`id="${id}"`), `分组应包含 ${id}`);
  }
  for (const needle of [
    'title="立即进入 P8"', 'aria-label="立即进入 P8"',
    'title="恢复驱动自动（16）"', 'aria-label="恢复驱动自动"',
    'title="空闲多少秒后自动进入 P8"', 'aria-label="空闲多少秒后自动进入 P8"',
    'title="应用空闲秒数"', 'aria-label="应用空闲秒数"',
    ">⚡ 立即 P8<", ">⟳ 驱动自动<", ">应用<", "空闲", ">秒<", "P态",
  ]) {
    assert.ok(group.includes(needle), `P 态分组应保留/包含 ${needle}`);
  }
  for (const banned of [">⚡<", ">⟳<", ">▤<", ">⏻<"]) {
    assert.ok(!htmlSrc.includes(banned), `不得保留裸 emoji 按钮 ${banned}`);
  }
  assert.ok(!group.includes('style="width:5.5rem"'), "空闲秒数宽度改由 CSS var(--ui-fs) 控制，不再内联固定 rem");
  // CSS：成组容器 + 空闲输入随缩放
  const groupCss = oneBlock(styleSrc, "#appHeader .header-pstate", (b) => b.includes("display:inline-flex"));
  for (const decl of ["border:1px solid var(--line)", "background:var(--card)", "min-height:calc(36px * var(--ui-fs, 1))", "gap:calc(4px * var(--ui-fs, 1))"]) {
    assert.ok(groupCss.includes(decl), `.header-pstate 应含 ${decl}`);
  }
  const idleCss = oneBlock(styleSrc, "#appHeader #sm75PIdleSeconds", (b) => b.includes("text-align:right"));
  for (const decl of ["width:calc(5.5rem * var(--ui-fs, 1))", "font-size:calc(14px * var(--ui-fs, 1))", "min-height:0"]) {
    assert.ok(idleCss.includes(decl), `#sm75PIdleSeconds 应含 ${decl}`);
  }
  // app.js：组容器显隐与既有四个 ID 同步（不改变绑定/显隐语义）
  assert.ok(appSrc.includes('$("sm75PGroup").hidden = p8Visible'), "app.js 应同步 #sm75PGroup 显隐");
  for (const [varName, id] of [["p8Btn", "sm75P8"], ["pActiveBtn", "sm75PActive"], ["pIdleApplyBtn", "sm75PIdleApply"]]) {
    assert.ok(appSrc.includes(`const ${varName} = $("${id}");`), `P 态处理器保留：${id}`);
  }
  for (const op of ['op: "p8"', '{ op: "active" }', "op: \"set_idle_timeout\""]) {
    assert.ok(appSrc.includes(op), `P 态命令 ${op} 保留`);
  }
});

test("Q98/A42 liveSummary 指标口径：P/D 均带 tok/s、KV 带 % 列、与后续控件留白（1440/1200 不再隐藏 KV）", () => {
  assert.ok(!summarySrc.includes("--unit-width:0px"), "prefill 不再隐藏单位列");
  assert.ok(!summarySrc.includes(".item[data-metric=prefill] .unit{display:none}"), "prefill 单位不再 display:none");
  const prefill = summarySrc.match(/\.item\[data-metric=prefill\]\{([^}]*)\}/);
  const decode = summarySrc.match(/\.item\[data-metric=decode\]\{([^}]*)\}/);
  assert.ok(prefill && decode, "prefill/decode 规则应在册");
  assert.ok(prefill[1].includes("--unit-width:2.5em") && prefill[1].includes("--number-width:calc(3ch + 1em)"), "prefill 单位列/数值列与 decode 一致");
  assert.ok(decode[1].includes("--unit-width:2.5em") && decode[1].includes("--number-width:calc(3ch + 1em)"), "decode 单位列/数值列保持");
  assert.ok(summarySrc.includes("--number-width:4ch;--unit-width:1em"), "KV 数值/单位列固定，% 不被裁切");
  assert.ok(/\[\s*"kv",\s*"KV",\s*"%"/.test(summarySrc), "KV 单位 % 在册");
  // W1 P1-1（U-07；改既有断言理由：P/D 改中文标签「预填/解码」，消除与 GPU 卡 P0（P-State）同字母歧义）。
  assert.ok(/\[\s*"prefill",\s*"预填",\s*"tok\/s"/.test(summarySrc), "预填（原 P）单位 tok/s 在册");
  assert.ok(/\[\s*"decode",\s*"解码",\s*"tok\/s"/.test(summarySrc), "解码（原 D）单位 tok/s 在册");
  assert.ok(summarySrc.includes("gap:calc(8px * var(--ui-fs,1))") && summarySrc.includes("padding-right:calc(2px * var(--ui-fs,1))"), "bar 间距/右侧留白随缩放（不贴字）");
  assert.ok(!summarySrc.includes("@media (max-width:1450px){.item[data-metric=kv]"), "KV/命中在 1440/1200 视口不再隐藏");
  assert.ok(
    summarySrc.includes("@media (max-width:1050px){.item[data-metric=kv],.item[data-metric=cacheHit],.item[data-metric=prefill],.item[data-metric=decode]{display:none}}"),
    "≤1050 隐藏次要指标保持防溢出",
  );
});

test("Q110/A55+C356 自动缩放一律 1×：1920/2560/3840/3839 均为 1×，不随窗口放大", () => {
  for (const [width, expect] of [[1200, "1"], [1440, "1"], [1920, "1"], [2560, "1"], [3840, "1"], [3839, "1"]]) {
    const { root } = runBootstrap({ width });
    assert.equal(root.style.getPropertyValue("--ui-fs"), expect, `width=${width} 自动缩放`);
    assert.equal(root.dataset.sm75ScaleMode, "auto", "默认模式为自动");
  }
  const auto = runBootstrap({ width: 1920 });
  assert.equal(auto.sandbox.__SM75_FONT_SCALE__.autoScale(2560), 1, "autoScale(2560)=1");
  assert.equal(auto.sandbox.__SM75_FONT_SCALE__.autoScale(3840), 1, "autoScale(3840)=1");
  auto.sandbox.innerWidth = 3840;
  auto.sandbox.dispatch("resize");
  assert.equal(auto.root.style.getPropertyValue("--ui-fs"), "1", "窗口变化后自动仍为 1×");
  assert.ok(htmlSrc.includes("自动＝1×（高分辨率显示更多内容）"), "设置页说明文案：自动＝1×（高分辨率显示更多内容）");
  assert.ok(!htmlSrc.includes("1.75×") && !htmlSrc.includes("1.25×"), "设置页不再宣传放大倍率");
  assert.ok(!appSrc.includes("Math.min(1.75"), "app.js 自动兜底不再放大");
  assert.ok(brandSrc.includes("const autoScale=width=>1;"), "品牌插件自动档同样 1×（DSH iframe）");
});

test("Q99/A43 手动档位与切回自动：sm75-ui-scale 优先、旧键 12–17 兼容、14 视为自动、auto 覆盖旧键", () => {
  const manual = runBootstrap({ width: 3840, storage: { "sm75-ui-scale": "1.5" } });
  assert.equal(manual.root.style.getPropertyValue("--ui-fs"), "1.5", "显式手动覆盖 4K 自动");
  assert.equal(manual.root.dataset.sm75ScaleMode, "manual");
  manual.sandbox.innerWidth = 1200;
  manual.sandbox.dispatch("resize");
  assert.equal(manual.root.style.getPropertyValue("--ui-fs"), "1.5", "手动档位不随窗口变化");
  const legacy = runBootstrap({ width: 3840, storage: { "sm75-font-size": "16" } });
  assert.ok(Math.abs(parseFloat(legacy.root.style.getPropertyValue("--ui-fs")) - 16 / 14) < 1e-9, "旧版 12–17px 偏好保持");
  assert.equal(legacy.root.dataset.sm75ScaleMode, "manual");
  const legacyDefault = runBootstrap({ width: 3840, storage: { "sm75-font-size": "14" } });
  assert.equal(legacyDefault.root.style.getPropertyValue("--ui-fs"), "1", "旧版默认 14px 迁移为自动（1×）");
  assert.equal(legacyDefault.root.dataset.sm75ScaleMode, "auto");
  const explicitAuto = runBootstrap({ width: 3840, storage: { "sm75-ui-scale": "auto", "sm75-font-size": "16" } });
  assert.equal(explicitAuto.root.style.getPropertyValue("--ui-fs"), "1", "显式 auto 可切回自动（1×）并忽略旧键");
  const manualOne = runBootstrap({ width: 3840, storage: { "sm75-ui-scale": "1" } });
  assert.equal(manualOne.root.style.getPropertyValue("--ui-fs"), "1", "手动 1.0× 可显式锁定");
  assert.equal(manualOne.root.dataset.sm75ScaleMode, "manual");
});

test("Q99/A43 关键布局随 --ui-fs 缩放（顶栏/按钮/控件/卡片/表格/侧栏/主区）且 1920 基线数值不变", () => {
  const header = oneBlock(styleSrc, "#appHeader:not([hidden])", (b) => b.includes("min-height:calc(64px * var(--ui-fs, 1))"));
  for (const decl of ["gap:calc(8px * var(--ui-fs, 1))", "row-gap:calc(6px * var(--ui-fs, 1))", "padding:calc(8px * var(--ui-fs, 1)) calc(16px * var(--ui-fs, 1))", "flex-wrap:wrap"]) {
    assert.ok(header.includes(decl), `#appHeader 应含 ${decl}`);
  }
  assert.ok(styleSrc.includes("#appHeader > button, #appHeader .header-pstate button {display:inline-flex;") && styleSrc.includes("min-height:calc(32px * var(--ui-fs, 1))"), "顶栏按钮高度随缩放");
  assert.ok(styleSrc.includes("min-height: calc(38px * var(--ui-fs, 1));"), "通用控件最小高度随缩放");
  assert.ok(styleSrc.includes("padding: calc(16px * var(--ui-fs, 1));"), ".card 内边距随缩放");
  assert.ok(styleSrc.includes("padding: calc(8px * var(--ui-fs, 1)) calc(10px * var(--ui-fs, 1));"), "设置表格单元随缩放");
  assert.ok(styleSrc.includes(":root{--sm75-sidebar-w:clamp(calc(170px * var(--ui-fs, 1)),11vw,calc(240px * var(--ui-fs, 1)));}"), "侧栏宽度随缩放（1920 下仍 11vw≈211px 同基线）");
  assert.ok(styleSrc.includes("max-width:calc(100vw - var(--sm75-sidebar-w))!important;"), "4K 主区最大宽度＝视口-侧栏（无固定 px 上限）");
  assert.ok(!/max-width:[^;}]*min\(calc\(2200px/.test(styleSrc), "不再存在 2200px 固定主区上限（Q111/A56）");
  assert.ok(styleSrc.includes("padding:clamp(calc(16px * var(--ui-fs, 1)),1.5vw,calc(32px * var(--ui-fs, 1))) clamp(calc(16px * var(--ui-fs, 1)),2vw,calc(40px * var(--ui-fs, 1)))!important;"), "主区内边距随缩放");
  assert.ok(blocks(styleSrc, ":root").some((b) => b.includes("--ui-fs: 1")), ":root 默认 --ui-fs: 1 保留（1920 基线）");
});

test("Q111/A56 宽屏内容填满：主区无固定 px 上限＋≥2200px 设置/卡片/模型多列，1K 基线不变（Q112 同步 GPU 网格修正）", () => {
  const mainRule = styleSrc.match(/main\{margin-left:var\(--sm75-sidebar-w\)!important[^}]*\}/);
  assert.ok(mainRule, "v11 主区响应式规则在册");
  assert.ok(!mainRule[0].includes("2200px"), "主区规则不得含 2200px 固定上限");
  assert.ok(mainRule[0].includes("width:calc(100% - var(--sm75-sidebar-w))!important"), "主区宽＝100% - 侧栏");
  assert.ok(mainRule[0].includes("max-width:calc(100vw - var(--sm75-sidebar-w))!important"), "主区上限＝100vw - 侧栏（自动 1× 填满视口）");
  assert.ok(!/main\{[^}]*max-width:min\(calc\(2200px/.test(styleSrc), "不存在 2200px 固定上限变体");
  const wide = mediaBlock(styleSrc, "@media (min-width: 2200px)");
  for (const needle of [
    "#settings > [data-settings-panel] { display:grid; grid-template-columns:repeat(2,minmax(0,1fr));",
    "#settings .api-access-panel { grid-template-columns:repeat(2,minmax(0,1fr));",
    "#settings .chat-sampling-grid { grid-template-columns:repeat(4,minmax(0,1fr));",
    "#modelConnectionsMount .model-connection-list",
    ".profile-cards, #modelList",
    ".gpu-grid { grid-template-columns:repeat(4, minmax(0, 1fr))!important; }",
    ".cards { grid-template-columns:repeat(auto-fill",
    ".parameter-grid { grid-template-columns:repeat(6, minmax(0, 1fr))!important;",
    "max-width:min(100%, calc(1100px * var(--ui-fs, 1)))",
  ]) {
    assert.ok(wide.includes(needle), `宽屏段应含 ${needle}`);
  }
  // Q112 补注 v1.1/v1.3：Q111 的 260px auto-fit GPU 规则（2560 下 8 列 271px 过窄折行）已移除；
  // 2200–3399 4 列×2，≥3400 8 列（卡宽 ≥376px）且统计项 3 列。
  assert.ok(!styleSrc.includes("minmax(min(100%, calc(260px * var(--ui-fs, 1))), 1fr))!important"), "旧的 260px GPU 宽屏规则已移除");
  const huge = mediaBlock(styleSrc, "@media (min-width: 3400px)");
  assert.ok(huge.includes(".gpu-grid { grid-template-columns:repeat(8, minmax(0, 1fr))!important; }"), "≥3400 宽屏 GPU 8 列");
  assert.ok(huge.includes(".gpu-stats { grid-template-columns:repeat(3, minmax(0, 1fr)); }"), "≥3400 GPU 统计项 3 列（避免 8 列窄卡 RX/TX 溢出）");
  const chatWide = mediaBlock(styleSrc, "@media (min-width: 3600px)");
  assert.ok(chatWide.includes("#settings .chat-sampling-grid { grid-template-columns:repeat(7, minmax(0, 1fr)); }"), "≥3600 采样参数 7 列（避免 4 列 861px 过宽输入）");
  assert.ok(wide.includes("#modelConnectionsMount .model-connection-list { display:grid; grid-template-columns:repeat(auto-fill"), "模型连接列表改 auto-fill 避免单卡被拉满整行");
  assert.ok(wide.includes("#modelConnectionsMount .model-default-card { max-width:min(100%, calc(1100px * var(--ui-fs, 1))); }"), "宽屏默认配置卡限宽避免 3.4K 长行");
  assert.ok(styleSrc.includes("@media (min-width: 1600px) and (max-width: 2199px) {\n  .benchlocal-controls { grid-template-columns:repeat(4, minmax(0, 1fr))!important; }"), "1920 BenchLocal 主控件 4 列（4+3）避免 6+1 孤立行");
  const wideStart = styleSrc.indexOf("@media (min-width: 2200px)");
  assert.ok(wideStart > styleSrc.indexOf("main{margin-left:var(--sm75-sidebar-w)!important"), "宽屏段在主区规则之后");
  assert.ok(styleSrc.indexOf("@media (min-width: 1900px)") < wideStart, "既有 1900 断点保留");
  assert.ok(styleSrc.includes("@media (min-width: 1600px) {\n  .parameter-grid {\n    grid-template-columns: repeat(4, minmax(0, 1fr));"), "1K/1600 四列参数网格基线保留");
});

test("Q99/A43 手动档位扩展 10–28px＋设置入口＋切回自动＋原生桥接协调", () => {
  assert.ok(htmlSrc.includes('data-settings-tab="display"'), "设置页新增界面缩放页签");
  assert.ok(htmlSrc.includes('id="uiScaleSettings" data-settings-panel="display"'), "界面缩放面板在册");
  for (const px of ["10", "14", "17", "22", "24", "28"]) assert.ok(htmlSrc.includes(`<option value="${px}">`), `手动档位应含 ${px}px`);
  assert.ok(htmlSrc.includes('<option value="auto">'), "自动档位在册");
  assert.ok(appSrc.includes('const allowed = new Set(["connections", "sampling", "deployment", "security", "display"]);'), "设置页签允许 display");
  assert.ok(appSrc.includes('localStorage.setItem("sm75-ui-scale"'), "app.js 写入 sm75-ui-scale");
  assert.ok(appSrc.includes("__SM75_WORKBENCH__?.setFontSize?.(14)"), "切回自动同步原生字号 14");
  assert.ok(appSrc.includes("__SM75_FONT_SCALE__.apply()"), "app.js 复用 bootstrap 应用缩放");
  assert.ok(bootstrapSrc.includes("__SM75_FONT_SCALE__"), "bootstrap 暴露缩放解析");
  assert.ok(bootstrapSrc.includes("addEventListener?.('resize'"), "自动模式随窗口变化");
  assert.ok(brandSrc.includes("setFontSize:px=>"), "品牌插件暴露 setFontSize 供切回自动");
  assert.ok(brandSrc.includes("size<10||size>22"), "原生字号桥接扩档到 10–22px");
  assert.ok(brandSrc.includes("size===14"), "原生默认 14px 视为自动");
  assert.ok(brandSrc.includes("applyScale()"), "品牌插件按本地自动/手动偏好应用 --ui-fs");
});

// ===== Q112/A57（2026-12-27）：顶栏信息架构重做：去重/去 >/分层/溢出菜单/KPI strip/监控工具栏/GPU 自适应 =====

test("Q112/A57 引擎展示单源：engine_id===model 只显一个名字（下拉/徽标），完整信息进 title", () => {
  const { engineOptionLabel, engineSelectLabel, enginePrimaryName, engineBadgeView } = engineModule;
  const RT = "RT-Qwen4-35B-A3B-FP8-rebuild-vision-v1-p2p-v2-tp8";
  const same = { engine_id: RT, model: RT, runtime: "vllm-sm75", updatedAt: 1700000000, stale: false };
  const label = engineOptionLabel(same);
  assert.equal(label.split(RT).length - 1, 1, "下拉项中同名引擎只出现 1 次");
  assert.ok(label.endsWith(" · 在线"), "下拉项带在线状态");
  assert.ok(!label.includes("模型未知"), "有 model 时不出现模型未知占位");
  assert.equal(engineOptionLabel({ engine_id: RT, model: RT, stale: true }), `${RT} · 离线/过期`, "离线/过期标签保留");
  assert.equal(engineOptionLabel({ engine_id: "eng-a", model: "" }), "eng-a · 在线", "model 缺省只显 engine_id");
  const diff = engineOptionLabel({ engine_id: "eng-a", model: "Qwen4-FP8", stale: false });
  assert.equal(diff, "eng-a · Qwen4-FP8 · 在线", "engine_id 与 model 不同时各显一次（不重复同串字段）");
  assert.equal((diff.match(/eng-a/g) || []).length, 1, "不同字段各出现 1 次");
  // 单引擎：下拉显示「唯一引擎」避免与徽标长名同屏重复（A57① 全页显著文本 ≤1）；多引擎沿用去重名称列表。
  assert.equal(engineSelectLabel(same, { multi: false }), "唯一引擎", "单引擎下拉不重复长 id");
  assert.equal(engineSelectLabel({ engine_id: "", model: "" }, { multi: false }), "无引擎");
  assert.equal(engineSelectLabel({ engine_id: "eng-a", model: "Qwen4-FP8", stale: false }, { multi: true }), "eng-a · Qwen4-FP8 · 在线", "多引擎下拉保留可区分的去重名称");
  assert.equal(enginePrimaryName(same), RT, "同名时短名＝engine_id");
  assert.equal(enginePrimaryName({ engine_id: "eng-a", model: "Qwen4-FP8" }), "Qwen4-FP8", "不同名时短名取 model");
  const view = engineBadgeView(same, { multi: false, time: "20:15:53" });
  assert.equal(view.state, "online");
  assert.equal(view.multi, "0");
  assert.equal(view.text, `${RT} · 在线 · 20:15:53`);
  assert.equal(view.text.split(RT).length - 1, 1, "徽标文本中引擎名只出现 1 次（旧版重复两遍）");
  assert.ok(view.title.includes(`当前引擎：${RT}`) && view.title.includes("模型：" + RT) && view.title.includes("运行环境：vllm-sm75") && view.title.includes("更新时间：20:15:53"), "完整 id/model/runtime/时间进 title");
  const staleView = engineBadgeView({ ...same, stale: true }, { multi: true, time: "20:16:00" });
  assert.equal(staleView.state, "stale");
  assert.equal(staleView.multi, "1");
  assert.ok(staleView.title.includes("选中引擎已过期"), "过期提示保留");
  assert.ok(staleView.text.includes("离线/过期"));
  // paintEngineSelector 实际走纯函数（源码不再拼接双份 engine_id · model）
  assert.ok(appSrc.includes("const view = engineBadgeView(meta, { multi: rows.length > 1 });"), "paintEngineSelector 走 engineBadgeView 单源");
  assert.ok(!appSrc.includes('`${meta.engine_id} · ${meta.model || "模型未知"} · ${status} · ${formatEngineTime(meta.updatedAt)}`'), "旧的双重拼接徽标文案已移除");
  assert.ok(appSrc.includes("const option = new Option(engineSelectLabel(e, { multi: rows.length > 1 }), e.engine_id);"), "下拉选项走 engineSelectLabel 去重");
});

test("Q112/A57＋v45 hardwareStamp 只显「每 0.5 秒更新 · 时间」（不再拼 · 引擎 engine_id），完整引擎进 title", () => {
  const stampCall = appSrc.slice(appSrc.indexOf('$("hardwareStamp").textContent'), appSrc.indexOf('$("hardwareStamp").textContent') + 420);
  assert.ok(stampCall.includes('"每 0.5 秒更新 · "'), "v45：状态戳改「每 0.5 秒更新 · 时间」");
  assert.ok(!stampCall.includes('" · 引擎 " + data.engine_id'), "状态戳不再拼接 · 引擎 <长 id>");
  assert.ok(!stampCall.includes("· 本机直读"), "状态戳不再追加 · 本机直读");
  // v27 改预期（PANEL-v27/Q134-②）：title 仍「引擎 <id>」/「本机直读」起头，仅追加 GPU 归属口径注（row/host），
  // 且拼接在括号表达式内——可见文本口径不变，故原「= data.engine_id ? ...」整句字面改为括号形式。
  assert.ok(stampCall.includes('$("hardwareStamp").title = (data.engine_id ? "引擎 " + data.engine_id : "本机直读")'), "引擎信息仍在 title（v27 起带括号拼接 GPU 归属注）");
  // 页内显著文本去重：hardwareStamp 模板之外不再新增引擎名显示（p2pEvidence 属展开明细，保留诊断信息）
  assert.ok(!htmlSrc.includes("hardwareStamp") || !htmlSrc.slice(htmlSrc.indexOf('id="hardwareStamp"'), htmlSrc.indexOf('id="hardwareStamp"') + 60).includes("引擎"), "hardwareStamp 初始节点不带引擎名");
});

test("Q112/A57 溢出菜单保留全部功能入口与处理器（运行配置/P 态/日志/退出/后台任务）", () => {
  const headerStart = htmlSrc.indexOf('<header id="appHeader"');
  const header = htmlSrc.slice(headerStart, htmlSrc.indexOf("</header>", headerStart));
  const panel = header.slice(header.indexOf('id="headerOverflowPanel"'));
  for (const needle of [
    'for="active"', 'id="active"', 'aria-label="当前运行配置"',
    'id="sm75PGroup"', 'id="sm75P8"', 'id="sm75PActive"', 'id="sm75PIdleSeconds"', 'id="sm75PIdleApply"',
    'id="monitorLogs"', 'data-action="logs"', "▤ 模型日志",
    'id="signout"', "⏻ 退出登录",
    'id="taskToggle"', "☷ 后台任务", 'id="taskCount"',
  ]) assert.ok(panel.includes(needle), `溢出面板应含 ${needle}`);
  for (const needle of [
    'headerOverflow.onclick = (event) => {',
    'setHeaderOverflow(headerOverflowPanel.hidden)',
    'if (event.key === "Escape" && headerOverflowPanel && !headerOverflowPanel.hidden) setHeaderOverflow(false);',
    'for (const id of ["monitorLogs", "signout", "taskToggle"])',
    '$("signout").onclick = run(async () => {',
    '$("taskToggle").onclick = () => {',
    'for (const b of document.querySelectorAll("[data-action]"))',
    '$("monitorLogs").hidden = id !== "monitor";',
    '$("monitorControls").hidden = id !== "monitor";',
    '$("sm75PGroup").hidden = p8Visible',
  ]) assert.ok(appSrc.includes(needle), `app.js 应保留 ${needle}`);
  // 其它页面顶栏仍保留 workspaceToolbar 槽位（工作台不回归）
  assert.ok(header.includes('id="workspaceToolbar"'), "顶栏保留 workspaceToolbar 槽位");
  assert.ok(appSrc.includes('$("workspaceToolbar").hidden = true;'), "非工作台页隐藏 workspaceToolbar 逻辑保留");
});

test("Q112/A57 监控工具栏独立一行：克隆控件可换行不裁切＋右侧更新时间（monitor-updated）", () => {
  assert.ok(htmlSrc.indexOf('id="monitorControls"') > htmlSrc.indexOf("</header>"), "monitorControls 位于 #monitor 页面内，不与全局顶栏混层");
  const base = oneBlock(styleSrc, "#monitorControls", (b) => b.includes("display: flex") && b.includes("border-bottom"));
  for (const decl of ["flex-wrap: wrap", "justify-content: space-between", "border-bottom: 1px solid var(--line)", "padding: 8px 0 10px"]) {
    assert.ok(base.includes(decl), `#monitorControls 基础规则应含 ${decl}`);
  }
  const controls = oneBlock(styleSrc, "#monitorControls .controls", (b) => b.includes("display: flex") && b.includes("flex-wrap: wrap"));
  assert.ok(controls.includes("justify-content: flex-start"), "左侧控件组左对齐");
  const mpControls = oneBlock(styleSrc, ".monitor-page #monitorControls .controls", (b) => b.includes("gap: 8px"));
  assert.ok(mpControls.includes("flex-wrap: wrap") && !mpControls.includes("flex-wrap: nowrap"), "监控页控件组不再 nowrap 防裁切");
  const updated = oneBlock(styleSrc, "#monitorControls .monitor-updated", (b) => b.includes("margin-left: auto"));
  for (const decl of ["white-space: nowrap", "font-variant-numeric: tabular-nums", "margin-left: auto"]) {
    assert.ok(updated.includes(decl), `.monitor-updated 应含 ${decl}`);
  }
  for (const needle of [
    'const updatedSource = doc.getElementById("updated");',
    'updatedProxy.id = "monitor-updated";',
    'updatedProxy.className = "monitor-updated";',
    'bar.append(updatedProxy);',
    'if (updatedSource) updatedProxy.textContent = updatedSource.textContent || "";',
    'if (updatedSource)\n      monitorControlObserver.observe(updatedSource,',
  ]) assert.ok(appSrc.includes(needle), `app.js 监控工具栏更新时间同步：${needle}`);
  // 克隆/同步既定逻辑保留
  for (const needle of ['bar.replaceChildren();', 'const source = doc?.querySelector("header .controls");', 'const controls = source.cloneNode(true);', 'for (const id of ["window", "pause", "specToggle"])']) {
    assert.ok(appSrc.includes(needle), `监控工具栏克隆/同步保留：${needle}`);
  }
});

test("Q112/A57 KPI strip：liveSummary 独立成条，分组/等宽数字/0 值弱化/单位一致", () => {
  assert.ok(summarySrc.includes("const groupDefs = ["), "KPI 分组定义在册");
  for (const group of ['["thermal", "温度功耗与 GPU 负载"', '["throughput", "吞吐（Prefill / Decode）"', '["cache", "KV 缓存与前缀命中"']) {
    assert.ok(summarySrc.includes(group), `KPI 分组应含 ${group}`);
  }
  assert.ok(summarySrc.includes('group.dataset.group = key;') && summarySrc.includes('(groupOf.get(key) || bar).append(cell);'), "指标按分组容器挂载");
  assert.ok(summarySrc.includes(".group + .group{border-left:1px solid var(--line"), "分组之间分隔线");
  assert.ok(summarySrc.includes("font-variant-numeric:tabular-nums"), "等宽数字 tabular-nums");
  assert.ok(summarySrc.includes(".reading b[data-zero=\"1\"]{color:var(--muted"), "0 值弱化样式");
  assert.ok(summarySrc.includes('if (Number.isFinite(raw) && Math.abs(raw) < 1e-9) value.dataset.zero = "1";'), "render 为 0 值打 data-zero 标记（raw=host 派生值或 data[key]）");
  assert.ok(summarySrc.includes("else delete value.dataset.zero;"), "非 0 值清除弱化标记");
  assert.ok(summarySrc.includes(".item[data-metric=prefill]{--label-width:2.2em;--number-width:calc(3ch + 1em);--unit-width:2.5em}"), "预填 2 字标签列 + 单位列保留");
  assert.ok(summarySrc.includes(".item[data-metric=decode]{--label-width:2.2em;--number-width:calc(3ch + 1em);--unit-width:2.5em}"), "解码 2 字标签列 + 单位列保留");
  assert.ok(/\[\s*"kv",\s*"KV",\s*"%"/.test(summarySrc), "KV 单位 % 在册");
});

test("Q112/A57+补注 v1.1 GPU 卡自适应列＋标签不折行＋≥90% 阈值图例＋等宽数字", () => {
  const grid = oneBlock(styleSrc, ".gpu-grid", (b) => b.includes("display: grid") && b.includes("repeat(auto-fit"));
  assert.ok(grid.includes("repeat(auto-fit, minmax(min(100%, calc(360px * var(--ui-fs, 1))), 1fr))"), "GPU 网格 repeat(auto-fit,minmax(...)) 最小列宽 360px");
  const midGrid = mediaBlock(styleSrc, "@media (min-width: 1400px) and (max-width: 1999px)");
  assert.ok(midGrid.includes(".gpu-grid {\n    grid-template-columns: repeat(4, minmax(0, 1fr));"), "1440–1920 GPU 4 列");
  assert.ok(midGrid.includes(".gpu-stats {\n    grid-template-columns: repeat(2, minmax(0, 1fr));"), "4 列窄卡统计项 2 列防折行");
  assert.ok(!styleSrc.includes("@media (max-width: 1050px) {\n  .gpu-grid {\n    grid-template-columns: 1fr;"), "窄屏不再强制退化为 1 列（1149→2 列）");
  const wide = mediaBlock(styleSrc, "@media (min-width: 2200px)");
  assert.ok(wide.includes(".gpu-grid { grid-template-columns:repeat(4, minmax(0, 1fr))!important; }"), "≥2200 GPU 4 列×2（2560 不再 8 列过窄）");
  const huge = mediaBlock(styleSrc, "@media (min-width: 3400px)");
  assert.ok(huge.includes(".gpu-grid { grid-template-columns:repeat(8, minmax(0, 1fr))!important; }"), "≥3400（3796/3840）GPU 8 列一行");
  assert.ok(huge.includes(".gpu-stats { grid-template-columns:repeat(3, minmax(0, 1fr)); }"), "≥3400 8 列窄卡统计项 3 列（防 RX/TX 溢出）");
  const meters = oneBlock(styleSrc, ".gpu-meters", (b) => b.includes("display: grid"));
  assert.ok(meters.includes("repeat(auto-fit, minmax(min(100%, calc(150px * var(--ui-fs, 1))), 1fr))"), "卡内双指标窄卡自动单列防折行");
  const meterLabel = oneBlock(styleSrc, ".gpu-meter-label", (b) => b.includes("justify-content: space-between"));
  assert.ok(meterLabel.includes("white-space: nowrap"), "卡内标签行不折行");
  assert.ok(oneBlock(styleSrc, ".gpu-meter-label > span", (b) => b.includes("color: var(--muted)")).includes("white-space: nowrap"), "标签文字不折行");
  assert.ok(oneBlock(styleSrc, ".gpu-meter-label strong", (b) => b.includes("font-weight: 600")).includes("white-space: nowrap"), "数值文字不折行");
  const card = oneBlock(styleSrc, ".gpu-card", (b) => b.includes("border-radius"));
  assert.ok(card.includes("font-variant-numeric: tabular-nums"), "GPU 卡等宽数字");
  // 阈值图例：≥90% 高亮 + 四档色点
  const legendAt = htmlSrc.indexOf('id="gpuThresholdLegend"');
  assert.ok(legendAt > 0, "index.html 应有阈值图例 #gpuThresholdLegend");
  const legend = htmlSrc.slice(legendAt, htmlSrc.indexOf("</span>", htmlSrc.indexOf('id="hardwareStamp"')) + 7);
  for (const needle of ["gpu-legend-dot gpu-level-low", "gpu-legend-dot gpu-level-medium", "gpu-legend-dot gpu-level-elevated", "gpu-legend-dot gpu-level-high", "≥90% 高亮", "&lt;50%", "50–74%", "75–89%"]) {
    assert.ok(legend.includes(needle), `阈值图例应含 ${needle}`);
  }
  assert.ok(oneBlock(styleSrc, ".gpu-legend-dot", (b) => b.includes("background: var(--gpu-status")).includes("border-radius: 50%"), "图例色点样式在册");
  assert.ok(styleSrc.includes(".gpu-threshold-legend {"), "图例样式在册");
});

test("Q112 补注 v1.2 扩展/插件页不回归：#harness/插件 iframe 尺寸规则与 workspaceToolbar 槽位保留，A39 默认值未改", () => {
  // 插件页 / 工作台 iframe 仍由既有 flex 规则撑满剩余高度（新增 KPI strip 只压缩可用高度，不重叠/不压切）
  for (const needle of [
    "#harness:not([hidden]) {",
    "display: flex;",
    "flex-direction: column;",
    "min-height: 0;",
    "main[data-page=\"plugins\"] > #harness:not([hidden]):has(> #root > iframe[data-sm75-native]) {overflow:hidden;}",
    "main[data-page=\"plugins\"] #root > iframe[data-sm75-native] {flex:1 1 0;min-width:0;min-height:0;width:100%;height:100%;align-self:stretch;display:block;}",
    "#appHeader #workspaceToolbar {flex:1 1 auto;min-width:0;max-width:none;margin:0;}",
    "#root",
    "#nativePluginSettingsSurface",
  ]) {
    assert.ok(styleSrc.includes(needle) || htmlSrc.includes(needle), `扩展/插件页布局或节点保留：${needle}`);
  }
  for (const id of ['id="harness"', 'id="root"', 'id="nativePluginSettingsSurface"', 'id="harnessUsage"', 'id="harnessPlugins"', 'id="workspaceSidebar"']) {
    assert.ok(htmlSrc.includes(id), `index.html 保留 ${id}`);
  }
  assert.ok(appSrc.includes('$("nativePluginSettingsSurface").hidden = id !== "plugins";'), "插件设置 surface 显隐保留");
  assert.ok(appSrc.includes('nativeRoutes = new Set(["harness", "usage", "plugins"])'), "原生路由集合保留");
  // A39 三开关默认值由 dsh-defaults/dsh-seed 测试守护（本窗不改 dsh-seed）；此处只断言前端未引入对扩展清单的硬编码改动。
  assert.ok(!htmlSrc.includes("voice-input") && !htmlSrc.includes("newFilePreview"), "前端 index.html 不硬编码扩展清单/默认值");
});

test("Q112 补注 v1.3 V1–V4：GPU 宽屏断点/模型测试结果区放宽/按钮不拉伸/界面缩放宽屏单行", () => {
  const wide = mediaBlock(styleSrc, "@media (min-width: 2200px)");
  const huge = mediaBlock(styleSrc, "@media (min-width: 3400px)");
  // V1：2200–3399 4 列×2；≥3400 8 列 + 统计项 3 列；任意宽 2200–3840 卡内标签/数值 nowrap。
  assert.ok(wide.includes(".gpu-grid { grid-template-columns:repeat(4, minmax(0, 1fr))!important; }"), "V1 2200–3399 四列×2");
  assert.ok(huge.includes(".gpu-grid { grid-template-columns:repeat(8, minmax(0, 1fr))!important; }"), "V1 ≥3400 八列");
  assert.ok(huge.includes(".gpu-stats { grid-template-columns:repeat(3, minmax(0, 1fr)); }"), "V1 ≥3400 统计项三列");
  assert.ok(!styleSrc.includes("calc(260px * var(--ui-fs, 1))"), "V1 旧 260px 最小卡宽已移除");
  for (const sel of [".gpu-meter-label", ".gpu-meter-label > span", ".gpu-meter-label strong"]) {
    const block = oneBlock(styleSrc, sel, (b) => b.includes("white-space: nowrap"));
    assert.ok(block.includes("white-space: nowrap"), `V1 ${sel} 不折行`);
  }
  assert.ok(oneBlock(styleSrc, ".gpu-stats dt", (b) => b.includes("white-space: nowrap")).includes("white-space: nowrap"), "V1 统计标签不折行");
  assert.ok(oneBlock(styleSrc, ".gpu-stats dd", (b) => b.includes("white-space: nowrap")).includes("white-space: nowrap"), "V1 统计数值不折行");
  assert.ok(oneBlock(styleSrc, ".gpu-grid", (b) => b.includes("repeat(auto-fit")).includes("calc(360px * var(--ui-fs, 1))"), "V1 基础 auto-fit 最小 360px");
  // V2：结果区宽屏放开。
  // v41 改既有断言理由（Q202 用户批注「这个要靠左，方便截图」）：BenchLocal 报告区去掉 1096px 锁宽，所有宽度靠左铺满。
  assert.ok(styleSrc.includes(".bl-result-width{width:100%;max-width:none;box-sizing:border-box}"), "Q202：BenchLocal 报告区 100% 靠左铺满（去 1096px 锁宽）");
  assert.ok(!styleSrc.includes("width:min(100%,var(--bl-result-width,calc(1096px * var(--ui-fs))))"), "1096px 锁宽规则已移除");
  assert.ok(wide.includes(".bl-result-width { width:100%!important; max-width:none; }"), "V2 宽屏结果区 100%");
  assert.ok(wide.includes("#blMatrix { width:100%!important; }"), "V2 宽屏矩阵铺满（覆盖 JS 内联 width）");
  assert.ok(wide.includes(".bl-overview { grid-template-columns:minmax(320px, calc(440px * var(--ui-fs, 1))) minmax(0, 1fr); }"), "V2 宽屏概览铺满");
  assert.ok(wide.includes(".bl-matrix .bl-project, .bl-matrix .bl-score { position:static; }"), "V2 宽屏矩阵无需 sticky（无横向滚动）");
  assert.ok(wide.includes(".bl-matrix-scroll { scroll-padding-left:0; }"), "V2 宽屏 scroll-padding 复位");
  // V3：2 列设置面板内独立按钮不拉伸。
  assert.ok(wide.includes("#settings > [data-settings-panel] > button { justify-self:start; width:auto; }"), "V3 设置面板按钮自然宽度");
  // V4：界面缩放面板宽屏三列（标签/档位/生效提示同一行）。
  assert.ok(wide.includes("#settings > #uiScaleSettings { grid-template-columns:minmax(0, auto) minmax(0, calc(360px * var(--ui-fs, 1))) minmax(0, 1fr);"), "V4 界面缩放三列单行");
  assert.ok(wide.includes("#settings > #uiScaleSettings > p:not(#uiScaleHint) { grid-column:1 / -1; }"), "V4 说明段仍通栏");
  assert.ok(wide.includes("#settings > #uiScaleSettings > #uiScaleHint { grid-column:3;"), "V4 生效提示入第三列");
  // V6：跨页顶栏高度一致（同一 #appHeader 规则，无按页覆写高度）。
  assert.ok(!styleSrc.includes(".monitor-page #appHeader"), "V6 监控页不再单独覆写顶栏高度/间距");
  assert.ok(!styleSrc.includes(".monitor-page header #appHeader"), "V6 无按页顶栏高度特例");
});

test("Q189 D1 遗留「目录与默认启动」整段已移出正本 DOM（v36 W1；数据/API 兼容保留）", () => {
  // W1 P0-4/D1（改既有断言理由：Q189 清理清单 D1——遗留段已从 index.html 正本删除，直连兼容读取加存在性守卫）。
  assert.ok(!htmlSrc.includes('id="legacyStartupSettings"'), "index.html 已移除 #legacyStartupSettings 遗留段 DOM");
  for (const removed of ['id="settingModels"', 'id="settingCache"', 'id="defaultProfile"', 'id="autoStart"', 'id="saveSettings"', "<h2>目录与默认启动</h2>"]) {
    assert.ok(!htmlSrc.includes(removed), `遗留段字段/标题已移出正本：${removed}`);
  }
  assert.ok(!styleSrc.includes("#legacyStartupSettings"), "遗留段 CSS 规则同步移除");
  assert.ok(appSrc.includes('if ($("settingModels")) $("settingModels").value = s.modelRoot;') && appSrc.includes('if ($("defaultProfile")) {'), "直连兼容读取以存在性守卫（不抛错）");
  assert.ok(appSrc.includes('if ($("saveSettings")) $("saveSettings").onclick'), "遗留保存处理器加存在性守卫");
  assert.ok(appSrc.includes('document.documentElement.dataset.externalEngine = "1";'), "applyEngineMode 仍标记 html[data-external-engine=1]");
  // 不触碰后端/存储契约
  const storeSrc = fs.readFileSync(path.join(consoleDir, "store.mjs"), "utf8");
  const serverSrc = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
  assert.ok(storeSrc.includes("saveSettings"), "store.mjs saveSettings 保留");
  assert.ok(serverSrc.includes('u.pathname === "/api/settings"'), "server.mjs 设置路由保留（/api/settings 及桥接兼容）");
  assert.ok(serverSrc.includes("store.settings()"), "server.mjs settings 读取兼容保留");
});

test("Q114/A59 external 其余遗留 UI 清理：部署保存/只读提示、runtimeHint、溢出运行配置块、投机未配置过滤、死页签移除", () => {
  // ① 部署硬件 external 只读：保存按钮隐藏＋提示替换；sampling 不变。
  assert.ok(appSrc.includes('const EXTERNAL_DEPLOYMENT_HINT = "硬件检测为只读；无需保存";'), "external 部署只读提示文案");
  // W1 P0-4（U-26；改既有断言理由：保存按钮改固定占位，仅可保存 tab 启用，其余 disabled+title 说明）。
  assert.ok(appSrc.includes('const canSave = !deploymentReadOnly && typeof $(targetId)?.onclick === "function";') && appSrc.includes("saveButton.disabled = !canSave;") && appSrc.includes('saveButton.title = canSave'), "保存按钮固定占位：可保存 tab 启用，其余 disabled+说明");
  assert.ok(appSrc.includes("const deploymentReadOnly = externalEngineMode && settingsTab === \"deployment\";"), "只读判定仅 external+deployment");
  assert.ok(appSrc.includes("function syncSettingsSaveState()") && appSrc.includes("syncSettingsSaveState();"), "selectSettingsTab/activateSettingsTab 同步保存状态");
  assert.ok(appSrc.includes('sampling: "保存后用于后续请求；当前会话正在生成的内容不受影响。"'), "sampling 提示不变");
  // ② runtimeEnvironmentHint external 隐藏（JS 条件 + CSS 兜底）
  assert.ok(appSrc.includes('$("runtimeEnvironmentHint").hidden = !imported || externalEngineMode;'), "loadSettings external 隐藏 runtimeEnvironmentHint");
  assert.ok(styleSrc.includes('html[data-external-engine="1"] #runtimeEnvironmentHint { display:none !important; }'), "external CSS 兜底隐藏 runtimeEnvironmentHint");
  // ③ 溢出菜单「运行配置」块 external 隐藏；#active DOM/绑定保留
  assert.ok(styleSrc.includes('html[data-external-engine="1"] .header-overflow-profile { display:none !important; }'), "external 隐藏 .header-overflow-profile");
  assert.ok(htmlSrc.includes('<div class="header-overflow-section header-overflow-profile">'), "非 external 运行配置块 DOM 保留");
  assert.ok(htmlSrc.includes('id="active"') && appSrc.includes('$("active").onchange = run(async () => {'), "#active DOM/onchange 保留");
  // ④ 投机未配置过滤：纯函数 + 克隆后隐藏按钮与其前「投机」label；dashboard 正本不改
  const { isIdleSpecToggle } = engineModule;
  assert.equal(isIdleSpecToggle("未配置", true), true, "disabled+未配置 → 隐藏");
  assert.equal(isIdleSpecToggle("—", true), true, "disabled+— → 隐藏");
  assert.equal(isIdleSpecToggle(" 未配置 ", true), true, "trim 容忍");
  assert.equal(isIdleSpecToggle("未配置", false), false, "enabled 不隐藏");
  assert.equal(isIdleSpecToggle("开", false), false, "已配置（开）正常显示");
  assert.equal(isIdleSpecToggle("关", false), false, "已配置（关）正常显示");
  assert.equal(isIdleSpecToggle("切换中…", true), false, "切换中不隐藏");
  assert.ok(appSrc.includes("const specIdle = isIdleSpecToggle(specProxy.textContent, specProxy.disabled);"), "sync 使用 isIdleSpecToggle");
  assert.ok(appSrc.includes("specProxy.hidden = specIdle;") && appSrc.includes('if (label && label.textContent.trim() === "投机") label.hidden = specIdle;'), "隐藏按钮与前一「投机」label");
  assert.ok(appSrc.includes('const specProxy = controls.querySelector("#monitor-specToggle");'), "只作用于克隆代理（不改 dashboard 正本）");
  // ⑤ 死页签移除
  const tabs = [...htmlSrc.matchAll(/data-settings-tab="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ["connections", "sampling", "deployment", "security", "display"], "设置页签仅保留 5 个可见页签");
  assert.ok(!htmlSrc.includes("外观显示") && !htmlSrc.includes("助手工具"), "死页签按钮已移除");
  assert.ok(!appSrc.includes("nativeSettingsTabs"), "nativeSettingsTabs 死分支已移除");
  assert.ok(!appSrc.includes("外观与助手类设置请在工作台页面内配置"), "native 设置死提示已移除");
  assert.ok(!/appearance:\s*"主题和字号/.test(appSrc) && !/assistant:\s*"默认助手/.test(appSrc), "死页签提示文案已移除");
  assert.ok(!appSrc.includes("nativeSettingsSurface"), "nativeSettingsSurface 死引用已移除");
  // ⑥ 保留项不被误删
  for (const keep of ['id="modelConnectionsSettings"', 'id="engineOnboardingSettings"', 'id="modelSamplingSettings"', 'id="securitySettings"', 'id="uiScaleSettings"', 'id="p2pCapability"', 'id="monitorLogs"']) {
    assert.ok(htmlSrc.includes(keep), `保留项 ${keep}`);
  }
});

test("v37/K4 提频常量与退避：live-summary.js REFRESH_MS=1000/REQUEST_TIMEOUT_MS=2500/BACKOFF 1→2→4→8（app.js refreshTimer 保持 5000 分频）", () => {
  assert.ok(summarySrc.includes("export const REFRESH_MS = 1000;"), "REFRESH_MS = 1000");
  assert.ok(summarySrc.includes("export const REQUEST_TIMEOUT_MS = 2500;"), "REQUEST_TIMEOUT_MS = 2500");
  assert.ok(summarySrc.includes("export const BACKOFF_MS = [1000, 2000, 4000, 8000];"), "退避 1→2→4→8s");
  assert.ok(summarySrc.includes("setTimeout(tick, delay)"), "单飞行调度用退避延迟");
  assert.ok(summarySrc.includes("每 1 秒更新（后台页签暂停）"), "title 文案 1 秒口径");
  assert.ok(appSrc.includes("}, 5000);"), "app.js refreshTimer 保持 5000（分频 1s/5s）");
});
