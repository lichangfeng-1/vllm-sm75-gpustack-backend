// Q115-①：hardware.mjs（上游 v0.2.1 移植版）单测——全 mock execImpl，零 GPU/零外部依赖。
// 覆盖：NVML JSON 解析/单位、dmon 解析与缺列、正常 CSV+PCIe 合并、dmon 回退、
// 无 nvidia-smi/sm75-rt 时 graceful available:false（不抛崩）、p2p 拓扑结构。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readHardware, parseNvmlThroughputJson, parseDmonThroughput } from "../hardware.mjs";

const CSV_2GPU = [
  "0, GPU-uuid-0, Tesla T10, 11000, 16312, 37, 61, 15.5, P0, 00000000:0A:00.0, 1500, 5000, 3, 3, 16, 16",
  "1, GPU-uuid-1, Tesla T10, 100, 16312, 0, 45, 12.0, P8, 00000000:0B:00.0, 500, 1000, 3, 3, 16, 16",
].join("\n");

function execRouter(handlers) {
  return async (cmd, args, opts) => {
    const key = [cmd, ...args].join(" ");
    for (const [re, fn] of handlers) {
      if (re.test(key)) return fn(key, args, opts);
    }
    throw Object.assign(Error("ENOENT: " + key), { code: "ENOENT" });
  };
}

test("HW1 parseNvmlThroughputJson：正常数组→Map（KB/s），非法 JSON/空数组→null", () => {
  const map = parseNvmlThroughputJson(JSON.stringify([
    { index: 0, rxKBps: 1234, txKBps: 0 },
    { index: 1, rxKBps: null, txKBps: 7 },
  ]));
  assert.ok(map instanceof Map);
  assert.deepEqual(map.get(0), { rxKBps: 1234, txKBps: 0 });
  assert.deepEqual(map.get(1), { rxKBps: null, txKBps: 7 });
  assert.equal(parseNvmlThroughputJson("{not json"), null);
  assert.equal(parseNvmlThroughputJson("[]"), null);
  assert.equal(parseNvmlThroughputJson(""), null);
});

test("HW2 parseDmonThroughput：rxpci/txpci 列头定位＋MB/s 单位换算 1024，缺列/垃圾输出→null", () => {
  const out = [
    "# gpu    rxpci   txpci",
    "# idx    MB/s    KB/s",
    "0        1.5     512",
    "1        0       0",
  ].join("\n");
  const map = parseDmonThroughput(out);
  assert.ok(map);
  assert.deepEqual(map.get(0), { rxKBps: 1536, txKBps: 512 });
  assert.equal(parseDmonThroughput("# nothing here\n0 abc def"), null);
  assert.equal(parseDmonThroughput(""), null);
});

test("HW3 readHardware：CSV＋sm75-rt NVML JSON→gpus 字段齐备、rxKBps/txKBps 合并、P8-safe 指纹", async () => {
  const execImpl = execRouter([
    [/^nvidia-smi --query-gpu/, async () => ({ stdout: CSV_2GPU })],
    [/sm75-rt pcie-throughput --json/, async () => ({ stdout: JSON.stringify([{ index: 0, rxKBps: 900, txKBps: 10 }, { index: 1, rxKBps: 0, txKBps: 0 }]) })],
  ]);
  const r = await readHardware({ execImpl });
  assert.equal(r.available, true);
  assert.equal(r.gpus.length, 2);
  const g0 = r.gpus[0];
  for (const k of ["index", "uuid", "name", "usedMiB", "totalMiB", "util", "temp", "power", "pstate", "bdf", "coreMHz", "memoryMHz", "pcieGen", "pcieMaxGen", "pcieWidth", "pcieMaxWidth", "rxKBps", "txKBps"])
    assert.ok(k in g0, "缺字段 " + k);
  assert.equal(g0.rxKBps, 900);
  assert.equal(r.gpus[1].txKBps, 0);
  assert.equal(r.pcieSampling, "NVML 20ms passive sample (P8-safe)");
  assert.equal(r.p2p.length, 0);
  assert.equal(r.unavailableReason, null);
});

test("HW4 readHardware：sm75-rt 缺失→nvidia-smi dmon 回退采样", async () => {
  const execImpl = execRouter([
    [/^nvidia-smi --query-gpu/, async () => ({ stdout: CSV_2GPU })],
    [/^nvidia-smi dmon/, async () => ({ stdout: "# gpu    rxpci   txpci\n# idx    KB/s    KB/s\n0        100      200\n1        0        0" })],
  ]);
  const r = await readHardware({ execImpl });
  assert.equal(r.pcieSampling, "nvidia-smi dmon passive sample");
  assert.equal(r.gpus[0].rxKBps, 100);
  assert.equal(r.gpus[0].txKBps, 200);
});

test("HW5 readHardware：面板容器现状（无 nvidia-smi/sm75-rt）→ graceful available:false 不抛崩", async () => {
  const r = await readHardware({ execImpl: async () => { throw Object.assign(Error("ENOENT"), { code: "ENOENT" }); } });
  assert.equal(r.available, false);
  assert.deepEqual(r.gpus, []);
  assert.deepEqual(r.p2p, []);
  assert.deepEqual(r.topology, {});
  assert.match(String(r.unavailableReason), /无法读取 GPU/);
  assert.ok(Number.isFinite(r.time));
});

test("HW6 readHardware p2p：拓扑四段命令齐发、矩阵解析 read/write 与 p2pMeaning", async () => {
  const matrix = [
    "        GPU0    GPU1",
    "GPU0     X      OK",
    "GPU1     OK     X",
  ].join("\n");
  const execImpl = execRouter([
    [/^nvidia-smi --query-gpu/, async () => ({ stdout: CSV_2GPU })],
    [/^nvidia-smi topo -m/, async () => ({ stdout: matrix })],
    [/^nvidia-smi topo -p2p r/, async () => ({ stdout: matrix })],
    [/^nvidia-smi topo -p2p w/, async () => ({ stdout: matrix })],
    [/^nvidia-smi topo -p2p p/, async () => ({ stdout: "X" })],
  ]);
  const r = await readHardware({ p2p: true, execImpl });
  assert.deepEqual(Object.keys(r.topology).sort(), ["matrix", "pcie", "read", "write"]);
  assert.equal(r.topology.read.exitCode, 0);
  assert.equal(r.p2p.length, 2);
  assert.equal(r.p2p[0].read, 0, "GPU0→GPU1 OK→0");
  assert.equal(r.p2p[0].write, 0);
  assert.match(r.p2pMeaning, /not a measured bandwidth/);
});
