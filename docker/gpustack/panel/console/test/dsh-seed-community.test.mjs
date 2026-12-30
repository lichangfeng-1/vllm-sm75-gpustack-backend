// 窗口D6-VENDOR（A 档 7 件社区插件离线入库；默认 off）：
// ①社区 7 件 tgz 存在且与 manifest-v1.json / SHA256SUMS-community-v1.txt 三录 sha 一致；tgz 内 package.json 与 manifest 对齐；
// ②默认 off：LOCAL_PLUGINS 仍 8 枚、DEFAULT_BUNDLES 仍 9 项、dsh-seed.mjs 不引用 community 7 件；
// ③README-预置插件清单与升级-v1.md 含「社区可选插件（A 档 7 件，默认 off）」节：7 件名称/tgz/启用命令/安全提示命中；
// ④原 plugins-pkg/SHA256SUMS 13 行未动且不含 community 件（无孤儿/无遗漏）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const panelDir = path.join(here, "..", "..");
const seedDir = path.join(panelDir, "dsh-seed");
const pkgDir = path.join(seedDir, "plugins-pkg");
const communityDir = path.join(pkgDir, "community");
const seedSrc = fs.readFileSync(path.join(panelDir, "console", "dsh-seed.mjs"), "utf8");
const readmeSrc = fs.readFileSync(path.join(seedDir, "README-预置插件清单与升级-v1.md"), "utf8");

// A 档 7 件（C564；sha256 与 D6-COMMUNITY 交付/candidates/SHA256SUMS-v1.txt 实读一致）
const A7 = [
  { name: "dsh-notify-me", version: "1.28.19", file: "dsh-notify-me-1.28.19.tgz", sha: "e6815908906b50c81f2543a219eab3674d808085301558edfbb790a866b3dfb9", license: "MIT" },
  { name: "dsh-manage-session", version: "2.1.76", file: "dsh-manage-session-2.1.76.tgz", sha: "1c3d061a1338e80ee7105854e880a181831838bcb7b61550ad4cf88ef26ee86d", license: "MIT" },
  { name: "@michengai/dsh-archive-manager", version: "1.12.2", file: "dsh-archive-manager-1.12.2.tgz", sha: "44add2ad61a7950b434be1ab9015c92954b549f328634af47f00da50344e7662", license: "Apache-2.0" },
  { name: "@nanmicoder/dsh-agent-teams", version: "0.1.34", file: "dsh-agent-teams-0.1.34.tgz", sha: "f10b9c0699249f8c71b840cba4fb0fe4261258fab09b04f6c25a08d568f4ec2c", license: "MIT" },
  { name: "dsh-thinking-levels", version: "4.17.27", file: "dsh-thinking-levels-4.17.27.tgz", sha: "350432c6576fb2ef09d61367291c05128fb2827cbe1853b4abcc0c65c89e8f78", license: "MIT" },
  { name: "dsh-context", version: "0.101.2", file: "dsh-context-0.101.2.tgz", sha: "72ada49dba3a35a9bd05638f4247c5fc65a7b121d81a01ecbac78b61d54efc1b", license: "Apache-2.0" },
  { name: "dsh-ppt", version: "1.3.5", file: "dsh-ppt-1.3.5.tgz", sha: "a0a41af3486cd53d0ce511871391b42c60993579794b17835666d586fe6adec5", license: "MIT" },
];

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function readTgzEntries(file) {
  const buf = zlib.gunzipSync(fs.readFileSync(file));
  const entries = new Map();
  let off = 0;
  while (off + 512 <= buf.length) {
    const hdr = buf.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    const name = hdr.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const prefix = hdr.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const full = prefix ? `${prefix}/${name}` : name;
    const size = parseInt(hdr.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim() || "0", 8);
    const type = hdr[156];
    const dataStart = off + 512;
    if (type === 0 || type === 48) entries.set(full, Buffer.from(buf.subarray(dataStart, dataStart + size)));
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

test("D6-VENDOR-① 社区 7 件 tgz：磁盘 / manifest-v1.json / SHA256SUMS-community-v1.txt 三录 sha 一致＋包内 package.json 对齐", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(communityDir, "manifest-v1.json"), "utf8"));
  assert.ok(Array.isArray(manifest), "manifest-v1.json 应为 JSON 数组");
  assert.equal(manifest.length, 7, "manifest 7 项");
  const diskTgz = fs.readdirSync(communityDir).filter((f) => f.endsWith(".tgz")).sort();
  assert.deepEqual(diskTgz, A7.map((x) => x.file).sort(), "community 下 7 tgz 集合一致");
  const sumsText = fs.readFileSync(path.join(communityDir, "SHA256SUMS-community-v1.txt"), "utf8");
  assert.equal(sumsText.includes("\r"), false, "SHA256SUMS-community-v1.txt 必须 LF");
  const sumLines = sumsText.split("\n").filter((l) => l !== "");
  assert.equal(sumLines.length, 7, "SHA256SUMS-community-v1.txt 7 行");
  const sumMap = new Map();
  for (const line of sumLines) {
    const m = /^([0-9a-f]{64})  (\S+)$/.exec(line);
    assert.ok(m, `SHA 行格式（sha256sum -c 可验）：${line}`);
    assert.equal(sumMap.has(m[2]), false, `重复行：${m[2]}`);
    sumMap.set(m[2], m[1]);
  }
  for (const spec of A7) {
    const item = manifest.find((x) => x.file === spec.file);
    assert.ok(item, `manifest 含 ${spec.file}`);
    assert.equal(item.name, spec.name, `${spec.file} name`);
    assert.equal(item.version, spec.version, `${spec.file} version`);
    assert.equal(item.sha256, spec.sha, `${spec.file} manifest sha`);
    assert.equal(item.license, spec.license, `${spec.file} license`);
    assert.ok(typeof item.description === "string" && item.description.length > 0, `${spec.file} description 非空`);
    assert.ok(item.engines && typeof item.engines === "object", `${spec.file} engines 对象`);
    assert.ok(item.dependencies && typeof item.dependencies === "object", `${spec.file} dependencies 对象`);
    assert.equal(item.file, `${item.name.split("/").pop()}-${item.version}.tgz`, "文件名＝包名尾段-版本");
    const buf = fs.readFileSync(path.join(communityDir, spec.file));
    assert.equal(sha256(buf), spec.sha, `${spec.file} 磁盘 sha＝A7 常量`);
    assert.equal(sumMap.get(spec.file), spec.sha, `${spec.file} SHA 清单＝A7 常量`);
    const entries = readTgzEntries(path.join(communityDir, spec.file));
    const pkgBuf = entries.get("package/package.json");
    assert.ok(pkgBuf, `${spec.file} 含 package/package.json`);
    const pkg = JSON.parse(pkgBuf.toString("utf8"));
    assert.equal(pkg.name, spec.name, `${spec.file} 包内 name`);
    assert.equal(pkg.version, spec.version, `${spec.file} 包内 version`);
    assert.equal(pkg.license, spec.license, `${spec.file} 包内 license`);
    assert.equal(pkg.description, item.description, `${spec.file} 包内 description 与 manifest 一致`);
  }
});

test("D6-VENDOR-② 默认 off：LOCAL_PLUGINS 仍 8 枚、DEFAULT_BUNDLES 仍 9 项、dsh-seed.mjs 不引用 community/7 件", () => {
  const entries = [...seedSrc.matchAll(/\{\s*name:\s*'([^']+)',\s*dir:\s*'([^']+)'\s*\}/g)].map((m) => ({ name: m[1], dir: m[2] }));
  assert.equal(entries.length, 8, "LOCAL_PLUGINS 应 8 枚（默认安装清单不变）");
  assert.deepEqual(entries.map((e) => e.name), [
    "@local/dsh-firecrawl", "@local/dsh-mineru", "@local/dsh-lo26", "@local/dsh-gsd",
    "dsh-plugin-ipsenav-browser", "@local/dsh-ppt-master", "@local/dsh-sm75-debug", "@local/dsh-zh-first",
  ]);
  const bundleBlock = seedSrc.slice(seedSrc.indexOf("const DEFAULT_BUNDLES = ["), seedSrc.indexOf("];", seedSrc.indexOf("const DEFAULT_BUNDLES = [")));
  const bundles = [...bundleBlock.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.equal(bundles.length, 9, "DEFAULT_BUNDLES 应 9 项");
  assert.equal(bundles.includes("@deepseek-ai/dsh-experimental-plugin-market-bundle"), true);
  for (const spec of A7) assert.equal(entries.some((e) => e.name === spec.name), false, `${spec.name} 不在 LOCAL_PLUGINS`);
  // dsh-seed.mjs 不引用 community 与 7 件（'dsh-ppt' 用带引号精确匹配，不误伤 'dsh-ppt-master'）
  assert.equal(seedSrc.includes("community"), false, "dsh-seed.mjs 不引用 community 目录");
  for (const needle of ["dsh-notify-me", "dsh-manage-session", "@michengai/", "@nanmicoder/", "dsh-thinking-levels", "dsh-context", "'dsh-ppt'"]) {
    assert.equal(seedSrc.includes(needle), false, `dsh-seed.mjs 不应出现社区件引用：${needle}`);
  }
  assert.equal(/seedDshPlugins[\s\S]*LOCAL_PLUGINS/.test(seedSrc), true, "seed 仍只按 LOCAL_PLUGINS 安装");
});

test("D6-VENDOR-③ README 记「社区可选插件（A 档 7 件，默认 off）」节：7 件名称/tgz/启用命令/安全提示命中", () => {
  assert.ok(readmeSrc.includes("社区可选插件（A 档 7 件，默认 off）"), "节标题在册");
  assert.ok(readmeSrc.includes("默认 off"), "默认 off 声明");
  assert.ok(readmeSrc.includes("dsh plugin --profile web add"), "启用命令（标准 dsh plugin add）");
  assert.ok(readmeSrc.includes("/opt/sm75-workbench/dsh-seed/plugins-pkg/community/"), "容器内 community 路径");
  assert.ok(readmeSrc.includes("SHA256SUMS-community-v1.txt") && readmeSrc.includes("manifest-v1.json"), "双录清单文件名");
  assert.ok(readmeSrc.includes("未逐行审计"), "安全提示（第三方代码未逐行审计）");
  assert.ok(readmeSrc.includes("dsh plugin --profile web remove"), "禁用/回退（remove）说明");
  for (const spec of A7) {
    assert.ok(readmeSrc.includes(spec.file), `README 含 tgz：${spec.file}`);
    assert.ok(readmeSrc.includes(`${spec.name}@${spec.version}`), `README 含 包名@版本：${spec.name}@${spec.version}`);
  }
  assert.ok(readmeSrc.includes("dsh-plugin-ipsenav-browser") && readmeSrc.includes("8 枚"), "原有 8 枚本地插件节保留");
});

test("D6-VENDOR-④ 原 plugins-pkg/SHA256SUMS 旧 13 行未动＋末行 dsh-lo26-1.1.1 新行（根 tgz 集合 14/14）且不含 community 件", () => {
  const text = fs.readFileSync(path.join(pkgDir, "SHA256SUMS"), "utf8");
  const lines = text.split("\n").filter((l) => l !== "");
  assert.equal(lines.length, 14, "原 SHA256SUMS 旧 13 行逐字节保留＋追加 dsh-lo26-1.1.1 行 → 14 行");
  for (const spec of A7) {
    assert.equal(text.includes(spec.file), false, `原 SHA256SUMS 不应含社区件：${spec.file}`);
    // 用 name-version 精确匹配（避免 `dsh-ppt` 误伤既有 `dsh-ppt-master-1.4.1-local.2.tgz`）
    assert.equal(text.includes(`${spec.name}-${spec.version}`), false, `原 SHA256SUMS 不应含社区件：${spec.name}-${spec.version}`);
  }
  const rootTgz = fs.readdirSync(pkgDir).filter((f) => f.endsWith(".tgz")).sort();
  const recorded = lines.map((l) => l.split(/\s+/).pop().replace(/^\*/, "")).sort();
  assert.deepEqual(recorded, rootTgz, "原 SHA256SUMS 行集合＝plugins-pkg 根 tgz 集合（14/14）");
  const communityEntries = fs.readdirSync(communityDir).sort();
  assert.deepEqual(communityEntries, [...A7.map((x) => x.file), "SHA256SUMS-community-v1.txt", "manifest-v1.json"].sort(), "community 目录 7 tgz＋2 清单文件");
});
