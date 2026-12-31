// Q115-①：被动 GPU 遥测，移植自上游 VLLM-SM75 v0.2.1 `rt/ultra/workbench/console/hardware.mjs`
// （纯 Node / nvidia-smi，零 Python/pynvml/CUDA 上下文）。替换我方 hardware.py 调用路径。
// 差异说明（相对上游 304 行版）：
//  - parseNvmlThroughputJson / parseDmonThroughput 导出以供单测（行为不变）；
//  - 正常返回也带 p2p:[] / topology:{} / unavailableReason:null，与我方 hardware.py 消费方 schema 对齐；
//  - PCIe RX/TX 优先 `sm75-rt pcie-throughput --json`（NVML 20ms 被动采样，P8-safe 空载零唤醒），
//    回退 `nvidia-smi dmon -s t -c 1`；两者皆无（如独立面板容器无 nvidia-smi/sm75-rt）时
//    graceful `available:false / gpus:[]`，不抛崩——现产硬件数据仍由引擎探针帧提供（Q75 优先级不变）。
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);

const QUERY_FIELDS = [
  "index",
  "uuid",
  "name",
  "memory.used",
  "memory.total",
  "utilization.gpu",
  "temperature.gpu",
  "power.draw",
  "pstate",
  "pci.bus_id",
  "clocks.gr",
  "clocks.mem",
  "pcie.link.gen.current",
  "pcie.link.gen.max",
  "pcie.link.width.current",
  "pcie.link.width.max",
];

function numOrNull(raw) {
  const s = String(raw ?? "").trim();
  if (!s || /^(\[?n\/a\]?|not supported|unknown|-)$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function nonNegNumOrNull(raw) {
  const n = numOrNull(raw);
  return n !== null && n >= 0 ? n : null;
}

function dmonUnitToKBps(unit) {
  const u = String(unit ?? "").trim().toLowerCase();
  if (u === "gb/s") return 1048576;
  if (u === "mb/s") return 1024;
  if (u === "kb/s") return 1;
  return 1024;
}

export function parseNvmlThroughputJson(stdout) {
  try {
    var parsed = JSON.parse(String(stdout ?? ""));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || !parsed.length) return null;
  const map = new Map();
  let matched = 0;
  for (const row of parsed) {
    if (!row || typeof row !== "object") continue;
    const index = numOrNull(row.index);
    if (index === null) continue;
    const rxKBps = nonNegNumOrNull(row.rxKBps);
    const txKBps = nonNegNumOrNull(row.txKBps);
    map.set(index, { rxKBps, txKBps });
    if (rxKBps !== null || txKBps !== null) matched++;
  }
  return matched > 0 ? map : null;
}

export function parseDmonThroughput(stdout) {
  const lines = String(stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return null;

  let idxCol = 0;
  let rxCol = 1;
  let txCol = 2;
  let rxMult = 1024;
  let txMult = 1024;
  let sawColHeader = false;

  const map = new Map();
  let matched = 0;

  for (const line of lines) {
    if (line.startsWith("#")) {
      const tokens = line.replace(/^#+/, "").trim().split(/\s+/).filter(Boolean);
      const lower = tokens.map((t) => t.toLowerCase());
      if (lower.includes("rxpci") || lower.includes("txpci")) {
        const iIdx = lower.indexOf("gpu");
        const iRx = lower.indexOf("rxpci");
        const iTx = lower.indexOf("txpci");
        if (iIdx >= 0) idxCol = iIdx;
        if (iRx >= 0) rxCol = iRx;
        if (iTx >= 0) txCol = iTx;
        sawColHeader = true;
      } else if (lower[0] === "idx" || (sawColHeader && lower.some((t) => t === "kb/s" || t === "mb/s" || t === "gb/s"))) {
        if (tokens[rxCol]) rxMult = dmonUnitToKBps(tokens[rxCol]);
        if (tokens[txCol]) txMult = dmonUnitToKBps(tokens[txCol]);
      }
      continue;
    }

    const cols = line.split(/\s+/);
    if (cols.length <= Math.max(idxCol, rxCol, txCol)) continue;
    const index = numOrNull(cols[idxCol]);
    if (index === null) continue;
    const rxRaw = nonNegNumOrNull(cols[rxCol]);
    const txRaw = nonNegNumOrNull(cols[txCol]);
    const rxKBps = rxRaw !== null ? rxRaw * rxMult : null;
    const txKBps = txRaw !== null ? txRaw * txMult : null;
    map.set(index, { rxKBps, txKBps });
    if (rxKBps !== null || txKBps !== null) matched++;
  }

  return matched > 0 ? map : null;
}

async function readPcieThroughput(gpus, execImpl) {
  if (!gpus.length) {
    return {
      map: new Map(),
      pcieSampling: "nvidia-smi passive sample (RX/TX unavailable)",
    };
  }
  const rtBin = process.env.SM75_RT_BIN || "/usr/local/bin/sm75-rt";
  try {
    const r = await execImpl(rtBin, ["pcie-throughput", "--json"], {
      timeout: 1500,
      maxBuffer: 512 * 1024,
    });
    const map = parseNvmlThroughputJson(r?.stdout || "");
    if (map && gpus.some((g) => {
      const sample = map.get(g.index);
      return sample && (sample.rxKBps !== null || sample.txKBps !== null);
    })) {
      return {
        map,
        pcieSampling: "NVML 20ms passive sample (P8-safe)",
      };
    }
  } catch {
    // Fall back to nvidia-smi dmon below.
  }

  try {
    const r = await execImpl("nvidia-smi", ["dmon", "-s", "t", "-c", "1"], {
      timeout: 2500,
      maxBuffer: 512 * 1024,
    });
    const map = parseDmonThroughput(r?.stdout || "");
    if (map && gpus.some((g) => {
      const sample = map.get(g.index);
      return sample && (sample.rxKBps !== null || sample.txKBps !== null);
    })) {
      return {
        map,
        pcieSampling: "nvidia-smi dmon passive sample",
      };
    }
  } catch {
    // Fail-soft: keep RX/TX unavailable.
  }

  return {
    map: new Map(),
    pcieSampling: "nvidia-smi passive sample (RX/TX unavailable)",
  };
}

function strOrNull(raw) {
  const s = String(raw ?? "").trim();
  if (!s || /^(\[?n\/a\]?|not supported|unknown)$/i.test(s)) return null;
  return s;
}

export async function readHardware({ p2p = false, execImpl = exec } = {}) {
  const nowSec = Date.now() / 1000;
  let stdout = "";
  try {
    const r = await execImpl(
      "nvidia-smi",
      [`--query-gpu=${QUERY_FIELDS.join(",")}`, "--format=csv,noheader,nounits"],
      { timeout: 3000, maxBuffer: 1024 * 1024 },
    );
    stdout = r.stdout || "";
  } catch {
    return {
      time: nowSec,
      gpus: [],
      p2p: [],
      topology: {},
      available: false,
      unavailableReason: "无法读取 GPU，请检查容器 GPU 挂载和 NVIDIA 驱动。",
    };
  }

  const gpus = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const cols = line.split(",").map((c) => c.trim());
      if (cols.length < QUERY_FIELDS.length) return null;
      return {
        index: numOrNull(cols[0]),
        uuid: strOrNull(cols[1]),
        name: strOrNull(cols[2]),
        usedMiB: numOrNull(cols[3]),
        totalMiB: numOrNull(cols[4]),
        util: numOrNull(cols[5]),
        temp: numOrNull(cols[6]),
        power: numOrNull(cols[7]),
        pstate: strOrNull(cols[8]),
        bdf: strOrNull(cols[9]),
        coreMHz: numOrNull(cols[10]),
        memoryMHz: numOrNull(cols[11]),
        pcieGen: numOrNull(cols[12]),
        pcieMaxGen: numOrNull(cols[13]),
        pcieWidth: numOrNull(cols[14]),
        pcieMaxWidth: numOrNull(cols[15]),
      };
    })
    .filter((g) => g && g.index !== null);

  const { map: pcieMap, pcieSampling } = await readPcieThroughput(gpus, execImpl);
  for (const gpu of gpus) {
    const sample = pcieMap.get(gpu.index);
    gpu.rxKBps = sample?.rxKBps ?? null;
    gpu.txKBps = sample?.txKBps ?? null;
  }

  const result = {
    time: nowSec,
    gpus,
    p2p: [],
    topology: {},
    available: gpus.length > 0,
    unavailableReason: null,
    pcieSampling,
  };

  if (p2p) {
    for (const [name, flags] of [
      ["matrix", ["-m"]],
      ["read", ["-p2p", "r"]],
      ["write", ["-p2p", "w"]],
      ["pcie", ["-p2p", "p"]],
    ]) {
      const cmd = ["nvidia-smi", "topo", ...flags];
      try {
        const proc = await execImpl(cmd[0], cmd.slice(1), { timeout: 3000, maxBuffer: 512 * 1024 });
        result.topology[name] = {
          command: cmd.join(" "),
          output: proc.stdout || "",
          error: proc.stderr || "",
          exitCode: 0,
        };
      } catch (err) {
        result.topology[name] = {
          command: cmd.join(" "),
          output: err?.stdout || "",
          error: err?.stderr || String(err?.message || err),
          exitCode: Number.isInteger(err?.code) ? err.code : 1,
        };
      }
    }
    const topoOk = (kind) => result.topology[kind]?.output || "";
    const parseMatrix = (text) => {
      const map = new Map();
      const rows = text.split(/\r?\n/).filter((l) => {
        const t = l.trim();
        if (!/^GPU\d+\s/.test(t)) return false;
        const cols = t.split(/\s+/);
        return !cols.every((c) => /^GPU\d+$/i.test(c));
      });
      rows.forEach((line, i) => {
        const parts = line.trim().split(/\s+/).slice(1);
        parts.forEach((val, j) => {
          if (i !== j && /^OK$/i.test(val)) map.set(`${i}:${j}`, 0);
          else if (i !== j) map.set(`${i}:${j}`, val);
        });
      });
      return map;
    };
    const rMap = parseMatrix(topoOk("read"));
    const wMap = parseMatrix(topoOk("write"));
    for (let i = 0; i < gpus.length; i++) {
      for (let j = 0; j < gpus.length; j++) {
        if (i === j) continue;
        result.p2p.push({
          source: gpus[i].index,
          target: gpus[j].index,
          read: rMap.get(`${i}:${j}`) ?? null,
          write: wMap.get(`${i}:${j}`) ?? null,
        });
      }
    }
    result.p2pMeaning = "Driver capability status: 0=OK; not a measured bandwidth or proof of engine transport";
  }

  return result;
}

if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  const p2p = process.argv.includes("--p2p");
  const data = await readHardware({ p2p });
  process.stdout.write(JSON.stringify(data) + "\n");
}
