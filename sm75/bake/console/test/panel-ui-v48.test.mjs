// PANEL-v48：遗留修复——空输入/无附件时 #sendChat 禁用（v47 灰圆 1px 边线灰态）；有内容/附件启用主色圆；清空/发送后复位禁用。
// 零卡、无浏览器、无外部依赖。新增单独文件理由：与 v47（布局/把手/三态样式）职责分离，本窗仅补可用态逻辑。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const appSrc = read("public/app.js");
const styleSrc = read("public/style.css");

// 提取 syncSendState 源码做行为级测试（不依赖 DOM；$ / selectedImages / selectedVideos / chatModelReady 由参数注入）。
function extractSyncSendState() {
  const start = appSrc.indexOf("function syncSendState() {");
  assert.ok(start >= 0, "app.js 含 syncSendState()");
  const end = appSrc.indexOf("\n  }", start) + 4;
  const fnSrc = appSrc.slice(start, end);
  return new Function("$", "selectedImages", "selectedVideos", "chatModelReady", fnSrc + "\nsyncSendState();\nreturn $('sendChat').disabled;");
}
const runSync = (promptValue, { images = [], videos = [], ready = true } = {}) => {
  const el = { value: promptValue, disabled: null };
  const $ = (id) => (id === "sendChat" ? el : (id === "prompt" ? el : null));
  const fn = extractSyncSendState();
  const disabled = fn($, images, videos, ready);
  return disabled;
};

test("v48-① 空内容禁用逻辑：空白 prompt/无图片/无 ready 视频→disabled；有文字/有图/有 ready 视频→启用；processing/未就绪→禁用", () => {
  const fnSrc = appSrc.slice(appSrc.indexOf("function syncSendState() {"), appSrc.indexOf("\n  }", appSrc.indexOf("function syncSendState() {")) + 4);
  for (const needle of [
    '$("prompt").value.trim().length > 0',
    "selectedImages.length > 0",
    'selectedVideos.some(v => v && v.status === "ready")',
    "!hasContent",
    "$(\"sendChat\").disabled = busy || !chatModelReady || !hasContent;",
  ]) assert.ok(fnSrc.includes(needle), "syncSendState 含 " + needle);
  // 行为级：空输入（含纯空白）→ 禁用；输入文字 → 启用；清空 → 禁用
  assert.equal(runSync(""), true, "空 prompt 无附件 → disabled=true（灰态）");
  assert.equal(runSync("   \n\t "), true, "纯空白 prompt → disabled=true");
  assert.equal(runSync("你好"), false, "有文字 → 可用");
  assert.equal(runSync("  你好  "), false, "首尾空白但非空 → 可用");
  assert.equal(runSync(""), true, "再次清空 → 回到禁用");
  // 附件：图片（任意张）或 ready 视频 → 无文字也启用；processing 视频（busy）或未 ready 视频 → 禁用
  assert.equal(runSync("", { images: [{ file: {}, url: "blob:x" }] }), false, "仅图片 → 可用");
  assert.equal(runSync("", { videos: [{ status: "ready" }] }), false, "仅 ready 视频 → 可用");
  assert.equal(runSync("", { videos: [{ status: "processing" }] }), true, "视频处理中 → 禁用（busy）");
  assert.equal(runSync("", { videos: [{ status: "uploading" }] }), true, "视频未 ready → 禁用（无内容）");
  assert.equal(runSync("文字", { videos: [{ status: "processing" }] }), true, "视频处理中即使有文字也禁用");
  // 模型未就绪：保持禁用
  assert.equal(runSync("你好", { ready: false }), true, "chatModelReady=false → 禁用");
  assert.equal(runSync("", { images: [{ file: {} }], ready: false }), true, "模型未就绪即使有图也禁用");
});

test("v48-② 接线：prompt input/compositionend 监听 syncSendState；发送清空链路与 finally 复原前重算；onsubmit 早退不变；CSS 灰态已就绪", () => {
  assert.ok(appSrc.includes('$("prompt").addEventListener("input", syncSendState);'), "prompt input 监听 syncSendState");
  assert.ok(appSrc.includes('$("prompt").addEventListener("compositionend", syncSendState);'), "compositionend 监听 syncSendState（IME 组合结束）");
  // 发送后清空：$("prompt").value="" → clearSelectedMedia()（末尾 syncSendState()）→ 按钮回禁用
  const clearStart = appSrc.indexOf("function clearSelectedMedia() {");
  const clearEnd = appSrc.indexOf("\n  }", clearStart) + 4;
  const clearFn = appSrc.slice(clearStart, clearEnd);
  assert.ok(clearFn.includes("syncSendState();"), "clearSelectedMedia 末尾 syncSendState()（清空/发送后复位→禁用）");
  assert.ok(appSrc.includes('$("prompt").value = ""; clearSelectedMedia(); paintPromptCount(); resetPromptHeight();'), "发送开始清空链路保留");
  // finally 复原显示前重算
  const finIdx = appSrc.indexOf('$("sendChat").hidden = false;\n      $("cancel").hidden = true;');
  assert.ok(finIdx > 0, "finally 复原显示块在册");
  const beforeFin = appSrc.slice(Math.max(0, finIdx - 260), finIdx);
  assert.ok(beforeFin.includes("syncSendState();"), "finally 复原显示前 syncSendState()");
  // onsubmit 语义不变：无内容仍早退 return（不因按钮逻辑改动请求构造/早退）
  assert.ok(appSrc.includes('const text = $("prompt").value.trim();') && appSrc.includes('if (!text && !selectedImages.length && !readyVideos.length) return;'), "onsubmit 早退语义不变");
  // v47 灰态样式就绪（不改样式令牌）：opacity 1＋1px 边线＋非透明灰底；旧 opacity .4 不存在
  const di = styleSrc.slice(styleSrc.indexOf("#chat .composer-actions #sendChat:disabled {"), styleSrc.indexOf("}", styleSrc.indexOf("#chat .composer-actions #sendChat:disabled {")) + 1);
  assert.ok(di.includes("opacity: 1;") && di.includes("border-color: color-mix("), "v47 禁用灰态规则在册");
  assert.ok(!styleSrc.includes("#chat .composer-actions #sendChat:disabled { opacity: 0.4; cursor: default; }"), "旧 opacity .4 规则已移除");
  const impBlock = styleSrc.slice(styleSrc.lastIndexOf("#chat .composer-actions #sendChat:disabled {"));
  assert.ok(impBlock.includes("opacity: 1 !important;") && impBlock.includes("border-color: color-mix(") && impBlock.includes("background: color-mix("), "PANEL-v47 !important 灰态（opacity 1/灰圆/1px 边线）保留");
});
