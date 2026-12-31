// T2.8 检测 P2P 结果文案选择（纯函数；app.js 与 node --test 共用，无 DOM/网络）。
// 背景：GPUStack 托管/探针形态下 /api/hardware 走 hardwareFromProbe()，透传帧内
// p2p/topology（T2.11 起探针默认上报；SM75_PROBE_P2P=0 或无 NVML 时为空数组/空对象）。
// 旧逻辑把 p2p:[] 落进「至少需要两张 GPU」分支、topology 落进「不可用」分支，对 8 卡机是误导。
// 约定：source==="probe" 且数据为空时走托管形态兜底文案；有数据时走通用分支；其余（NVML 本地采样）保持原分支/原文案不变。
const PROBE_P2P_NOTE =
  "GPUStack 托管形态：硬件数据来自引擎探针，探针未上报 P2P 能力；请在宿主/引擎侧用 nvidia-smi topo -m 或 CUDA 卡间带宽测试确认。";
const PROBE_TOPOLOGY_NOTE =
  "探针未上报拓扑（GPUStack 托管形态）；请在宿主/引擎侧执行 nvidia-smi topo -m 查看。";
const PROBE_TOPOLOGY_RAW_NOTE = "探针未上报拓扑原始输出（GPUStack 托管形态）";

function isProbe(d) {
  return !!d && d.source === "probe";
}

// #p2pResult 文案：unavailableReason 优先；probe 且无 p2p → 托管形态说明；其余原分支逐字不变。
export function p2pResultText(d = {}) {
  if (d.unavailableReason) return d.unavailableReason;
  const p2p = Array.isArray(d.p2p) ? d.p2p : [];
  if (p2p.length === 0)
    return isProbe(d) ? PROBE_P2P_NOTE : "P2P 无法判定：至少需要两张 GPU";
  return p2p.some((p) => p.read === null || p.write === null)
    ? "P2P 无法判定"
    : p2p.every((p) => p.read === 0 && p.write === 0)
      ? "P2P 有效 · 所有卡对驱动读写支持"
      : "P2P 部分或全部卡对不可用";
}

// #topologyRead / #topologyMatrix / #topologyRaw 文案（未做 ANSI 剥离，由调用方照旧处理）。
// probe 且无对应 topology 数据 → 托管形态说明；非 probe 回退原文案（raw 空串同旧行为）。
export function topologyTexts(d = {}) {
  const probe = isProbe(d);
  const topology = d.topology || {};
  const read =
    topology.read?.output ||
    topology.read?.error ||
    (probe ? PROBE_TOPOLOGY_NOTE : "P2P 读取查询不可用");
  const matrix =
    topology.matrix?.output ||
    topology.matrix?.error ||
    (probe ? PROBE_TOPOLOGY_NOTE : "拓扑查询不可用");
  const raw =
    Object.values(topology)
      .map((v) => v.command + "\n" + (v.output || v.error))
      .join("\n\n") || (probe ? PROBE_TOPOLOGY_RAW_NOTE : "");
  return { read, matrix, raw };
}
