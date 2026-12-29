// PANEL-v32 前端共用：配置卡片文案与测试记录命名（与服务端 model-cards.mjs 同口径）。
// 记录名统一：`时间 · note · 题包/并发`；note 空回退模型名。
export const UNCONFIGURED_MESSAGE = "未配置：去设置→模型接入填写";

function pad(n) {
  return String(n).padStart(2, "0");
}

export function formatCardTime(value) {
  if (!Number.isFinite(value)) return "未知";
  const ms = value > 1e12 ? value : value * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? "未知" : d.toLocaleString("zh-CN", { hour12: false });
}

export function benchmarkRecordName({ time, note = "", model = "", suite = "", concurrency = "" } = {}) {
  let stamp = "";
  if (typeof time === "string") stamp = time.trim();
  else if (typeof time === "number" && Number.isFinite(time)) {
    const d = new Date(time);
    if (!Number.isNaN(d.getTime())) stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } else if (time instanceof Date && !Number.isNaN(time.getTime())) {
    stamp = `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`;
  }
  const title = String(note || "").trim() || String(model || "").trim();
  const extra = [String(suite || "").trim(), concurrency === "" || concurrency == null ? "" : String(concurrency).trim()]
    .filter(Boolean)
    .join("/");
  return [stamp, title, extra].filter(Boolean).join(" · ");
}
