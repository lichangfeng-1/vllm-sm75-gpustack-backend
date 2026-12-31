// T2.8 检测 P2P 文案：probe（GPUStack 托管形态）不误报「至少需要两张 GPU」/「不可用」；非 probe 原行为不变
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { p2pResultText, topologyTexts } from "../public/p2p-copy.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const appSrc = fs.readFileSync(path.join(consoleDir, "public/app.js"), "utf8");
const serverSrc = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
const copySrc = fs.readFileSync(path.join(consoleDir, "public/p2p-copy.js"), "utf8");

// 与 hardwareFromProbe() 实读返回同形（v4 活容器：n_gpus=8, n_p2p=0, topology={}, source="probe"）
const PROBE_LIKE = { time: 1766700000.5, gpus: Array.from({ length: 8 }, (_, i) => ({ index: i })), p2p: [], topology: {}, source: "probe", stale: false };
// 非 probe（hardware.py NVML 本地采样返回同形，无 source 字段）
const NVML_LIKE = {
  time: 1766700000.5,
  gpus: [{ index: 0 }, { index: 1 }],
  p2p: [
    { source: 0, target: 1, read: 0, write: 0 },
    { source: 1, target: 0, read: 0, write: 0 },
  ],
  topology: {
    read: { command: "nvidia-smi topo -p2p r", output: "GPU0  GPU1\n OK  OK", error: "", exitCode: 0 },
    matrix: { command: "nvidia-smi topo -m", output: "GPU0 X PIX", error: "", exitCode: 0 },
    write: { command: "nvidia-smi topo -p2p w", output: "OK", error: "", exitCode: 0 },
    pcie: { command: "nvidia-smi topo -p2p p", output: "OK", error: "", exitCode: 0 },
  },
  p2pMeaning: "Driver capability status: 0=OK; not a measured bandwidth or proof of engine transport",
};

test("T2.8-1 probe 形态：p2pResult 走托管形态说明，不出现「至少需要两张 GPU」/「无法判定」", () => {
  const text = p2pResultText(PROBE_LIKE);
  assert.ok(text.includes("GPUStack 托管形态"), text);
  assert.ok(text.includes("探针未上报 P2P"), text);
  assert.ok(text.includes("nvidia-smi topo -m"), text);
  assert.ok(!text.includes("至少需要两张 GPU"), text);
  assert.ok(!text.includes("无法判定"), text);
});

test("T2.8-2 probe 形态：topology 三处不再显示「不可用」误导", () => {
  const t = topologyTexts(PROBE_LIKE);
  assert.ok(t.read.includes("探针未上报拓扑"), t.read);
  assert.ok(t.matrix.includes("探针未上报拓扑"), t.matrix);
  assert.ok(t.raw.includes("探针未上报拓扑原始输出"), t.raw);
  for (const key of ["read", "matrix", "raw"]) {
    assert.ok(!t[key].includes("不可用"), `${key} 不应含「不可用」: ${t[key]}`);
  }
});

test("T2.8-3 非 probe（NVML）：原分支文案逐字保留", () => {
  // p2p 空（单卡 NVML）
  assert.equal(p2pResultText({ p2p: [], topology: {} }), "P2P 无法判定：至少需要两张 GPU");
  assert.equal(p2pResultText({ p2p: [], source: undefined }), "P2P 无法判定：至少需要两张 GPU");
  // 有 null 读数
  assert.equal(p2pResultText({ p2p: [{ read: null, write: 0 }] }), "P2P 无法判定");
  // 全 0 → 有效
  assert.equal(p2pResultText(NVML_LIKE), "P2P 有效 · 所有卡对驱动读写支持");
  // 部分不可用
  assert.equal(p2pResultText({ p2p: [{ read: 0, write: 0 }, { read: 3, write: 0 }] }), "P2P 部分或全部卡对不可用");
  // unavailableReason 优先（原件：d.unavailableReason ? d.unavailableReason : …）
  assert.equal(p2pResultText({ unavailableReason: "无法读取 GPU，请检查容器 GPU 挂载和 NVIDIA 驱动。", p2p: [] }), "无法读取 GPU，请检查容器 GPU 挂载和 NVIDIA 驱动。");
  assert.equal(p2pResultText({ unavailableReason: "探针源原因", source: "probe", p2p: [] }), "探针源原因");
});

test("T2.8-4 非 probe 拓扑：有输出用输出，缺失回退原文案；raw 空串同旧行为", () => {
  const t = topologyTexts(NVML_LIKE);
  assert.equal(t.read, "GPU0  GPU1\n OK  OK");
  assert.equal(t.matrix, "GPU0 X PIX");
  assert.ok(t.raw.includes("nvidia-smi topo -p2p r") && t.raw.includes("nvidia-smi topo -m"));
  const miss = topologyTexts({ p2p: [], topology: {} });
  assert.equal(miss.read, "P2P 读取查询不可用");
  assert.equal(miss.matrix, "拓扑查询不可用");
  assert.equal(miss.raw, "");
});

test("T2.8-5 probe 若未来上报真实 p2p/topology：按实际数据判定（不被托管形态文案覆盖）", () => {
  assert.equal(p2pResultText({ ...PROBE_LIKE, p2p: NVML_LIKE.p2p }), "P2P 有效 · 所有卡对驱动读写支持");
  const t = topologyTexts({ ...PROBE_LIKE, topology: NVML_LIKE.topology });
  assert.equal(t.read, "GPU0  GPU1\n OK  OK");
  assert.ok(t.raw.includes("nvidia-smi topo -m"));
});

test("T2.8-6 接线：app.js 走 p2p-copy.js 纯函数；server 静态白名单放行 /p2p-copy.js", () => {
  assert.ok(appSrc.includes('import {p2pResultText, topologyTexts} from "./p2p-copy.js";'), "app.js 应导入纯函数");
  assert.ok(appSrc.includes('$("p2pResult").textContent = p2pResultText(d);'), "p2pResult 走纯函数");
  assert.ok(appSrc.includes("const topo = topologyTexts(d);"), "topology 三处走纯函数");
  assert.ok(!appSrc.includes("至少需要两张 GPU"), "app.js 不应再残留「至少需要两张 GPU」分支");
  assert.ok(!appSrc.includes('"P2P 读取查询不可用"'), "app.js 不应再残留旧 topology 回退文案");
  assert.ok(!appSrc.includes('"拓扑查询不可用"'), "app.js 不应再残留旧 topology 回退文案");
  assert.ok(copySrc.includes("至少需要两张 GPU"), "非 probe 原文案保留在 p2p-copy.js");
  assert.ok(serverSrc.includes('u.pathname === "/p2p-copy.js"'), "静态路由条件含 /p2p-copy.js");
  assert.ok(serverSrc.includes('"/p2p-copy.js": "p2p-copy.js"'), "静态资源映射含 /p2p-copy.js");
});
