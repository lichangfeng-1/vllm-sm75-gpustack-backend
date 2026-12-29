// W5 PANEL_VERSION 启动同步门：镜像侧版本文件与数据卷版本戳不一致时，
// 备份并刷新 root/extensions（只动 extensions* 与 .panel-version），解决
// 「数据卷只播种一次、改镜像不生效」。版本文件缺失＝no-op，行为与旧一致。
import fs from "node:fs";
import path from "node:path";

const DEFAULT_VERSION_FILE = "/opt/sm75-workbench/PANEL_VERSION";

function safeName(value) {
  return String(value || "").trim().replace(/[^A-Za-z0-9._-]/g, "_") || "unknown";
}

function stamp(d) {
  const p = (n) => String(n).padStart(2, "0");
  return (
    d.getFullYear() +
    p(d.getMonth() + 1) +
    p(d.getDate()) +
    "-" +
    p(d.getHours()) +
    p(d.getMinutes()) +
    p(d.getSeconds())
  );
}

// 返回 {action:"skip"|"up-to-date"|"synced"|"error", ...}；任何异常内部吞掉并 log，不抛出。
export function syncPanelExtensions({
  root,
  bundledExtensions,
  versionFile = process.env.SM75_PANEL_VERSION_FILE || DEFAULT_VERSION_FILE,
  log = (...args) => console.error(...args),
} = {}) {
  try {
    if (!root) return { action: "skip", reason: "no-root" };
    let newVersion = "";
    try {
      if (fs.existsSync(versionFile)) newVersion = fs.readFileSync(versionFile, "utf8").trim();
    } catch (error) {
      log("panel-version: cannot read version file:", error.message);
      return { action: "skip", reason: "no-version-file" };
    }
    if (!newVersion) return { action: "skip", reason: "no-version-file" };

    const stampFile = path.join(root, ".panel-version");
    let oldVersion = null;
    try {
      oldVersion = fs.readFileSync(stampFile, "utf8").trim() || null;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (oldVersion === newVersion) return { action: "up-to-date", version: newVersion };

    // bundled 缺失或无任何扩展子目录 → 不做破坏性操作，也不写戳（下次启动重试）。
    let entries = [];
    try {
      if (bundledExtensions && fs.existsSync(bundledExtensions)) {
        entries = fs
          .readdirSync(bundledExtensions, { withFileTypes: true })
          .filter((ent) => ent.isDirectory())
          .map((ent) => ent.name)
          .sort();
      }
    } catch (error) {
      log("panel-version: cannot read bundled extensions:", error.message);
      return { action: "skip", reason: "bundled-unreadable" };
    }
    if (entries.length === 0) return { action: "skip", reason: "no-bundled-extensions" };

    const extDir = path.join(root, "extensions");
    let backup = null;
    if (fs.existsSync(extDir)) {
      backup = `extensions.bak-${safeName(oldVersion)}-${stamp(new Date())}`;
      fs.cpSync(extDir, path.join(root, backup), { recursive: true });
    }
    fs.mkdirSync(extDir, { recursive: true, mode: 0o700 });
    const types = [];
    for (const name of entries) {
      const dst = path.join(extDir, name);
      if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
      fs.cpSync(path.join(bundledExtensions, name), dst, { recursive: true });
      types.push(name);
    }

    fs.writeFileSync(stampFile + ".tmp", newVersion + "\n", { mode: 0o644 });
    fs.renameSync(stampFile + ".tmp", stampFile);
    return { action: "synced", from: oldVersion, to: newVersion, backup, types };
  } catch (error) {
    log("panel-version sync failed:", error && error.message);
    return { action: "error", reason: String((error && error.message) || error) };
  }
}
