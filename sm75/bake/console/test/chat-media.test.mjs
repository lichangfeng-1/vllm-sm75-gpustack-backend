// Q115-②/③：快速会话多模态回吸单测——modelMediaLimits（服务端能力解析）、
// Attachments 视频通道（inspectVideo/上限/校验/展开）、前端 uploadChatImages/Video（stub request）、
// 以及 index.html/app.js 关键节点静态断言（版本徽标/视频按钮/64 图上限）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { modelMediaLimits, modelInput } from "../chat-config.mjs";
import { Attachments, inspectVideo } from "../attachments.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");

function tmpModel({ vision = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "q115-model-"));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(vision ? { vision_config: {} } : {}));
  return dir;
}

test("CM1 modelMediaLimits：RT v0.2.1 参数（image 64＋video 2）→ 图/视频全开、默认 2fps/32 帧", () => {
  const dir = tmpModel();
  const lim = modelMediaLimits({ args: [dir, "--limit-mm-per-prompt", JSON.stringify({ image: 64, video: { count: 2 } })] });
  assert.equal(lim.allowImage, true);
  assert.equal(lim.allowVideo, true);
  assert.equal(lim.maxImages, 64);
  assert.equal(lim.maxVideos, 2);
  assert.equal(lim.videoFps, 2);
  assert.equal(lim.videoMaxFrames, 32);
  assert.deepEqual(modelInput({ args: [dir, "--limit-mm-per-prompt", JSON.stringify({ image: 64, video: 2 })] }), ["text", "image", "video"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("CM2 modelMediaLimits：旧引擎仅 image 8 → 视频关（降级不误报）；image 0 → 纯文本", () => {
  const dir = tmpModel();
  const imgOnly = modelMediaLimits({ args: [dir, "--limit-mm-per-prompt", '{"image":8}'] });
  assert.equal(imgOnly.allowImage, true);
  assert.equal(imgOnly.maxImages, 8);
  assert.equal(imgOnly.allowVideo, false);
  assert.equal(imgOnly.maxVideos, 0);
  const noVision = modelMediaLimits({ args: [dir, "--limit-mm-per-prompt", '{"image":0,"video":2}'] });
  assert.equal(noVision.allowImage, false);
  assert.equal(noVision.allowVideo, false);
  assert.deepEqual(modelInput({ args: [dir, "--limit-mm-per-prompt", '{"image":0}'] }), ["text"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("CM3 modelMediaLimits：--language-model-only / --vision off / 无 args / 无 vision_config → 全关", () => {
  const dir = tmpModel();
  const dirNoVision = tmpModel({ vision: false });
  for (const p of [
    { args: [dir, "--language-model-only"] },
    { args: [dir, "--vision", "off"] },
    { args: [] },
    { args: [dirNoVision] },
  ]) {
    const lim = modelMediaLimits(p);
    assert.equal(lim.allowImage, false, JSON.stringify(p.args));
    assert.equal(lim.allowVideo, false);
    assert.equal(lim.maxImages, 0);
    assert.equal(lim.maxVideos, 0);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dirNoVision, { recursive: true, force: true });
});

test("CM4 modelMediaLimits：独立 flag 覆盖（--video-fps/--video-max-frames 钳位 0.25–8 / 4–128；image 上限钳 128）", () => {
  const dir = tmpModel();
  const lim = modelMediaLimits({ args: [dir, "--limit-mm-per-prompt", '{"image":999,"video":2}', "--video-fps", "30", "--video-max-frames", "512"] });
  assert.equal(lim.maxImages, 128);
  assert.equal(lim.videoFps, 8, "fps 钳到 8");
  assert.equal(lim.videoMaxFrames, 128);
  fs.rmSync(dir, { recursive: true, force: true });
});

const MP4_BUF = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftyp"), Buffer.from("mp42"), Buffer.alloc(8),
  Buffer.alloc(64, 7),
]);
const WEBM_BUF = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from("webm stuff", "latin1"), Buffer.alloc(40, 1)]);

function fakeReq(buf) {
  const req = { [Symbol.asyncIterator]: async function* () { yield buf; } };
  return req;
}

test("CM5 inspectVideo：mp4/webm 识别、ftyp 静图品牌(HEIF)拒绝、非视频拒绝", () => {
  assert.equal(inspectVideo(MP4_BUF).mime, "video/mp4");
  assert.equal(inspectVideo(WEBM_BUF).mime, "video/webm");
  const heif = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftyp"), Buffer.from("heic"), Buffer.alloc(40)]);
  assert.throws(() => inspectVideo(heif), /unsupported ftyp brand/);
  assert.throws(() => inspectVideo(Buffer.alloc(20, 65)), /unsupported video/);
});

test("CM6 Attachments 视频通道：upload kind=video 落 meta；validate/expand video_frames→引擎 video 块；无 allowVideo 拒绝", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "q115-att-"));
  try {
    const att = new Attachments(root);
    const meta = await att.upload(fakeReq(MP4_BUF), "p1", { kind: "video" });
    assert.equal(meta.kind, "video");
    assert.equal(meta.mime, "video/mp4");
    assert.equal(fs.existsSync(att.file(meta.id)), true);
    // 帧（以 image meta 手工落盘，避免依赖 PIL）
    const frameIds = [];
    for (let i = 0; i < 3; i++) {
      const id = "0000000000000000000000000000000" + i; // 32 位 hex
      frameIds.push(id);
      fs.writeFileSync(att.file(id), Buffer.from("jpegdata" + i));
      fs.writeFileSync(att.file(id) + ".json", JSON.stringify({ id, profile: "p1", kind: "image", mime: "image/jpeg", size: 8, created: Date.now() }));
    }
    const messages = [{ role: "user", content: [{ type: "text", text: "看视频" }, { type: "video_frames", frames: frameIds, fps: 2, name: "v.mp4", frameCount: 3 }] }];
    att.validate(messages, "p1", { maxImages: 64, maxVideos: 2, videoMaxFrames: 32 });
    const expanded = att.expand(messages, "p1", true, true, { maxImages: 64, maxVideos: 2, videoMaxFrames: 32 });
    const part = expanded[0].content[1];
    assert.equal(part.type, "video");
    assert.equal(part.frames, undefined);
    assert.equal(part.video.length, 3);
    assert.match(part.video[0], /^data:image\/jpeg;base64,/);
    assert.equal(part.fps, 2);
    assert.throws(() => att.expand(messages, "p1", true, false, {}), /当前模型未启用视频输入/);
    assert.throws(
      () => att.validate(messages, "p1", { maxImages: 64, maxVideos: 2, videoMaxFrames: 2 }),
      /视频帧数量超出范围/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CM7 前端 uploadChatImages：cap 报错含上限、并发上传保序返回 ids；uploadChatVideo 带 kind=video", async () => {
  if (!globalThis.document) globalThis.document = { getElementById: () => null };
  const app = await import("../public/app.js");
  const files = Array.from({ length: 6 }, (_, i) => ({ size: 1000, name: `f${i}.jpg`, type: "image/jpeg" }));
  const order = [];
  const request = async (url, opts) => {
    order.push(url);
    const n = order.length;
    return { ok: true, json: async () => ({ id: "id" + n }) };
  };
  const ids = await app.uploadChatImages(files, "p1", new AbortController().signal, request, 64);
  assert.deepEqual(ids, ["id1", "id2", "id3", "id4", "id5", "id6"], "按输入顺序返回 ids");
  assert.ok(order.every(u => u.includes("profile=p1")), "全部上传带 profile 参数");
  await assert.rejects(
    () => app.uploadChatImages(Array.from({ length: 5 }, () => ({ size: 1 })), "p1", new AbortController().signal, request, 3),
    /每条消息最多发送 3 张图片/,
  );
  let videoUrl = "";
  const vreq = async (url) => { videoUrl = url; return { ok: true, json: async () => ({ id: "vid1" }) }; };
  const r = await app.uploadChatVideo({ size: 1024 }, "p 2", new AbortController().signal, vreq);
  assert.equal(r.id, "vid1");
  assert.match(decodeURIComponent(videoUrl), /profile=p 2&kind=video/);
  await assert.rejects(() => app.uploadChatVideo({ size: 101 * 1024 * 1024 }, "p1", new AbortController().signal, vreq), /不能超过 100 MiB/);
});

test("CM8 前端常量/导出：MAX_CHAT_IMAGES=64、DEFAULT allowVideo:false（旧引擎窗口期不误报）", async () => {
  if (!globalThis.document) globalThis.document = { getElementById: () => null };
  const app = await import("../public/app.js");
  assert.equal(app.MAX_CHAT_IMAGES, 64);
  const src = fs.readFileSync(path.join(consoleDir, "public", "app.js"), "utf8");
  assert.match(src, /const DEFAULT_CHAT_MEDIA_LIMITS = \{[\s\S]*?allowVideo: false/);
  assert.match(src, /async function extractVideoFrames\(file, \{ videoFps = 2\.0, maxFrames = 32, signal \} = \{\}\)/);
  assert.match(src, /const maxEdge = 768/);
});

test("CM9 index.html：chatVideos input/视频按钮/pill/预览对话框/版本徽标单源节点齐备且初始隐藏", () => {
  const html = fs.readFileSync(path.join(consoleDir, "public", "index.html"), "utf8");
  assert.match(html, /id="chatVideos" type="file" accept="video\/mp4,video\/webm,video\/quicktime,video\/x-matroska" multiple hidden/);
  assert.match(html, /<button type="button" id="pickChatVideos" hidden>视频<\/button/);
  assert.match(html, /<span id="chatModalityInfo" class="chat-modality-pill" aria-live="polite">/);
  assert.match(html, /<dialog id="chatImagePreviewDialog" class="chat-image-dialog">/);
  // W1 P1-6（U-01）：侧栏版本徽标单源（保留品牌旁 #sm75VersionBadge；删除页脚 #sm75FootVersion 重复项），登录页独立节点保留。
  for (const id of ["sm75VersionBadge", "sm75LoginVersion"])
    assert.ok(html.includes(`id="${id}"`), "缺版本徽标节点 " + id);
  assert.ok(!html.includes('id="sm75FootVersion"'), "页脚重复版本徽标节点已移除（单源）");
  assert.match(html, /id="sm75VersionBadge"[^>]*hidden/);
});
