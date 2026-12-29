// W6a 单测：probe-summary.mjs（纯函数，无 fs/网络）
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  selectProbeFrame,
  liveSummaryFromProbe,
  hardwareFromProbe,
  powerFromProbe,
} from "../probe-summary.mjs";

const TS = 1_766_700_000.5; // epoch 秒（协议口径）
const NOW = TS * 1000; // 对齐 ms

function fullFrame() {
  return {
    schema: "sm75.probe.v1",
    engine_id: "eng-a",
    runtime: "sm75",
    ts: TS,
    seq: 10,
    probe: { version: "1.0.0", interval_s: 2 },
    gpus: [
      { index: 0, uuid: "GPU-0", name: "Tesla T10", util: 55, mem_used_mib: 12288, mem_total_mib: 16384, temp: 61, power_w: 42.5, pstate: "P0", core_mhz: 1200, mem_mhz: 7000, pcie_gen: 3, pcie_max_gen: 3, pcie_width: 16, pcie_max_width: 16, pcie_rx_kbps: 120.5, pcie_tx_kbps: 88.25 },
      { index: 1, uuid: "GPU-1", name: "Tesla T10", util: 73, mem_used_mib: 8192, mem_total_mib: 16384, temp: 58, power_w: 37.5, pstate: "P0", core_mhz: 1350, mem_mhz: 7000, pcie_gen: 3, pcie_max_gen: 3, pcie_width: 16, pcie_max_width: 16, pcie_rx_kbps: 0, pcie_tx_kbps: 0 },
    ],
    engine: {
      up: true, metrics_available: true,
      requests: { running: 2, waiting: 0 },
      kv_cache_pct: 66.5, prefill_tps: 5200.25, decode_tps: 96.75,
      prefix_cache_hit_pct: 41.2,
      tokens: { prompt_total: 100, generation_total: 200 },
      kv_offload: { load_bytes_total: 1, store_bytes_total: 2 },
      spec_decode: { accept_rate_pct: 80 },
      latency: { itl_ms_hist: null }, token_len_hist: { prompt: null },
    },
    power: { mode: "pstate", state: "active", pstate_low: 8, pstate_high: 16, idle_timeout_s: 1800, idle_remaining_s: 1795 },
  };
}

test("S1 完整帧 → liveSummaryFromProbe 聚合/形状对齐旧 liveSummary()", () => {
  const f = fullFrame();
  const out = liveSummaryFromProbe(f, { stale: false }, { now: NOW });
  assert.equal(out.fresh, true);
  assert.equal(out.sampledAt, Math.round(TS * 1000));
  assert.equal(out.prefill, 5200.25);
  assert.equal(out.decode, 96.75);
  assert.equal(out.windowPrefill, 5200.25);
  assert.equal(out.windowDecode, 96.75);
  assert.equal(out.kv, 66.5);
  assert.equal(out.cacheHit, 41.2);
  assert.equal(out.cacheSeconds, null);
  assert.deepEqual(Object.keys(out.requestTiming).sort(),
    ["active", "contract", "decode", "prefill", "sampledAt", "scope"].sort());
  assert.equal(out.requestTiming.contract, "sm75.probe.v1");
  assert.equal(out.requestTiming.scope, "probe");
  assert.equal(out.temperature, 61); // max temp
  assert.equal(out.power, 80); // sum 42.5+37.5
  assert.equal(out.utilization, 73); // max util
  assert.equal(out.memory, 75); // max 100*12288/16384
  assert.equal(out.gpus.length, 2);
  assert.deepEqual(Object.keys(out.gpus[0]).sort(),
    ["index", "memory", "power", "temp", "utilization"].sort());
});

test("S2 稀疏帧（FL 风格）→ null 透传不抛错", () => {
  const f = {
    schema: "sm75.probe.v1", engine_id: "fl-1", ts: TS, seq: 3,
    gpus: [{ index: 0, uuid: "GPU-0" }],
    engine: { up: true, requests: { running: 1 } },
    power: {},
  };
  const out = liveSummaryFromProbe(f, { stale: false }, { now: NOW });
  assert.equal(out.fresh, true);
  assert.equal(out.prefill, null);
  assert.equal(out.decode, null);
  assert.equal(out.kv, null);
  assert.equal(out.cacheHit, null);
  assert.equal(out.temperature, null);
  assert.equal(out.power, null);
  assert.equal(out.utilization, null);
  assert.equal(out.memory, null);
  assert.deepEqual(out.gpus, [{ index: 0, temp: null, power: null, utilization: null, memory: null }]);
  assert.equal(powerFromProbe(f, { stale: false }).mode, null); // power 段存在但无 state
});

test("S3 entry.stale=true → fresh=false 且旧值全清（同旧语义）", () => {
  const f = fullFrame();
  const out = liveSummaryFromProbe(f, { stale: true }, { now: NOW });
  assert.equal(out.fresh, false);
  assert.equal(out.prefill, null);
  assert.equal(out.decode, null);
  assert.equal(out.windowPrefill, null);
  assert.equal(out.windowDecode, null);
  assert.equal(out.kv, null);
  assert.equal(out.cacheHit, null);
  assert.deepEqual(out.gpus, []);
  assert.equal(out.temperature, null);
  assert.equal(out.sampledAt, Math.round(TS * 1000)); // 时间戳保留供“待采样”判定
});

test("S3b entry 缺 stale → 自算新鲜度（max(3×interval,15s) 边界）", () => {
  const f = fullFrame();
  assert.equal(liveSummaryFromProbe(f, {}, { now: NOW + 15_000 }).fresh, true);
  assert.equal(liveSummaryFromProbe(f, {}, { now: NOW + 15_001 }).fresh, false);
});

test("S3c ts 毫秒量级防御（>1e12 原样当毫秒）", () => {
  const ms = 1_766_700_000_500;
  const f = { ...fullFrame(), ts: ms }; // 误传毫秒量级 → 原样使用
  assert.equal(liveSummaryFromProbe(f, { stale: false }, { now: ms }).sampledAt, ms);
});

test("S4 hardwareFromProbe 字段映射与缺省 null", () => {
  const f = fullFrame();
  delete f.gpus[1].core_mhz;
  const out = hardwareFromProbe(f, { stale: false });
  assert.equal(out.time, TS);
  assert.equal(out.source, "probe");
  assert.equal(out.stale, false);
  assert.deepEqual(out.p2p, []);
  assert.deepEqual(out.topology, {});
  const g0 = out.gpus[0];
  assert.equal(g0.usedMiB, 12288);
  assert.equal(g0.totalMiB, 16384);
  assert.equal(g0.power, 42.5);
  assert.equal(g0.pstate, "P0");
  assert.equal(g0.coreMHz, 1200);
  assert.equal(g0.pcieMaxWidth, 16);
  assert.equal(g0.rxKBps, 120.5);
  assert.equal(g0.txKBps, 88.25);
  assert.equal(g0.bdf, null);
  assert.equal(out.gpus[1].coreMHz, null);
});

test("S5 selectProbeFrame：env 命中 / 唯一兜底 / 多 engine 无 env → null", () => {
  const st = {
    engines: {
      a: { frame: fullFrame(), stale: false },
      b: { frame: fullFrame(), stale: false },
      c: {}, // 无 frame 不算候选
    },
  };
  assert.equal(selectProbeFrame(st, { env: { SM75_ENGINE_ID: "b" } }).engine_id, "b");
  assert.equal(selectProbeFrame(st, { env: { SM75_PROBE_ENGINE_ID: "a" } }).engine_id, "a");
  assert.equal(selectProbeFrame(st, { env: { SM75_ENGINE_ID: "zz" } }), null); // 指定未命中且多 engine → 回退
  assert.equal(selectProbeFrame({ engines: { only: { frame: fullFrame() } } }, { env: {} }).engine_id, "only");
  assert.equal(selectProbeFrame({ engines: {} }, { env: {} }), null);
  assert.equal(selectProbeFrame(null, { env: {} }), null);
});

test("S6 powerFromProbe：idle/active/pending 三态形状", () => {
  for (const [state, mode] of [["idle", "idle"], ["active", "active"], ["pending", "pending"]]) {
    const out = powerFromProbe({ power: { mode: "pstate", state, pstate_low: 8, pstate_high: 16, idle_timeout_s: 1800, idle_remaining_s: 3 } }, {});
    assert.equal(out.mode, mode);
    assert.equal(out.idle_remaining, 3);
    assert.equal(out.idle_timeout, 1800);
    assert.equal(out.pstate_low, 8);
    assert.equal(out.pstate_high, 16);
  }
  assert.equal(powerFromProbe({}, {}), null);
  assert.equal(powerFromProbe({ power: null }, {}), null);
});
