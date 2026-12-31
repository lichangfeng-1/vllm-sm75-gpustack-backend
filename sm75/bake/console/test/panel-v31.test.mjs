// Q88/D5（设计 §3.3/§5.2/§5.3）：面板 v31 新行为锁——
// ①dsh-seed.mjs LOCAL_PLUGINS 5→8；②seedUserAssets(/dsh/home/AGENTS.md) no-clobber 幂等；
// ③standalone.mjs dshEnv.PATH 前置 runtime venv / DSH_INSTALL_DIR=/opt/harness /
//   harnessChildEnv 显式 env 优先 / profiles 目录 root 属主修复块；
// ④harnessPatch 增 ui-sidebar-browser disabled:false 覆盖层。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { harnessChildEnv } from "../standalone.mjs";
import { harnessPatch } from "../harness-config.mjs";
import { seedUserAssets } from "../dsh-seed.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const panelDir = path.join(consoleDir, "..");
const seedDir = path.join(panelDir, "dsh-seed");
const seedSrc = fs.readFileSync(path.join(consoleDir, "dsh-seed.mjs"), "utf8");
const standaloneSrc = fs.readFileSync(path.join(consoleDir, "standalone.mjs"), "utf8");
const zhTemplate = fs.readFileSync(path.join(seedDir, "plugins", "dsh-zh-first", "AGENTS.template.md"), "utf8");

test("v31-① LOCAL_PLUGINS 5→8：三插件条目在列且顺序在既有五枚之后", () => {
  const entries = [...seedSrc.matchAll(/\{\s*name:\s*'([^']+)',\s*dir:\s*'([^']+)'\s*\}/g)].map((m) => `${m[1]}|${m[2]}`);
  assert.equal(entries.length, 8);
  assert.deepEqual(entries.slice(5), [
    "@local/dsh-ppt-master|dsh-ppt-master",
    "@local/dsh-sm75-debug|dsh-sm75-debug",
    "@local/dsh-zh-first|dsh-zh-first",
  ]);
});

test("v31-② seedUserAssets：缺失→写入模板；相同→skipped；用户改动→kept 不覆盖；缺模板/写失败不抛", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "v31-user-assets-"));
  const origError = console.error;
  console.error = () => {};
  try {
    const home = path.join(root, "home");
    const seedRoot = path.join(root, "seed");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(path.join(seedRoot, "plugins", "dsh-zh-first"), { recursive: true });
    // 缺模板：missing-template，不写
    const writes0 = [];
    const missing = seedUserAssets({ home, seedRoot, writeFile: (f, c) => writes0.push(f) });
    assert.equal(missing.agents, "missing-template");
    assert.equal(missing.seeded, false);
    assert.deepEqual(writes0, []);
    assert.equal(missing.warnings.length, 1);
    // 有模板且目标缺失：写模板（内容＝模板），seeded=true
    fs.writeFileSync(path.join(seedRoot, "plugins", "dsh-zh-first", "AGENTS.template.md"), zhTemplate);
    const writes1 = [];
    const first = seedUserAssets({ home, seedRoot, writeFile: (f, c) => { writes1.push(f); fs.writeFileSync(f, c); } });
    assert.equal(first.agents, "written");
    assert.equal(first.seeded, true);
    assert.deepEqual(writes1, [path.join(home, "AGENTS.md")]);
    assert.equal(fs.readFileSync(path.join(home, "AGENTS.md"), "utf8"), zhTemplate, "内容＝zh-first 模板");
    assert.ok(zhTemplate.includes("始终使用中文") && zhTemplate.includes("managed-by: sm75-seed zh-first"), "模板含规则原句与 managed-by 标记");
    // 二次：相同 → skipped，零写入
    const writes2 = [];
    const second = seedUserAssets({ home, seedRoot, writeFile: (f, c) => { writes2.push(f); fs.writeFileSync(f, c); } });
    assert.equal(second.agents, "skipped");
    assert.equal(second.seeded, false);
    assert.deepEqual(writes2, []);
    // 用户改动：kept 不覆盖（no-clobber）
    fs.writeFileSync(path.join(home, "AGENTS.md"), "# 用户自己的 AGENTS.md\n");
    const writes3 = [];
    const third = seedUserAssets({ home, seedRoot, writeFile: (f, c) => { writes3.push(f); fs.writeFileSync(f, c); } });
    assert.equal(third.agents, "kept");
    assert.equal(third.seeded, false);
    assert.deepEqual(writes3, [], "用户文件不得被覆盖");
    assert.equal(fs.readFileSync(path.join(home, "AGENTS.md"), "utf8"), "# 用户自己的 AGENTS.md\n");
    // 写失败：记 error/warning 不抛
    fs.rmSync(path.join(home, "AGENTS.md"));
    const broken = seedUserAssets({
      home,
      seedRoot,
      writeFile: () => {
        throw new Error("模拟写失败");
      },
    });
    assert.equal(broken.agents, "error");
    assert.equal(broken.seeded, false);
    assert.match(broken.warnings[0], /模拟写失败/);
  } finally {
    console.error = origError;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v31-③ standalone：dshEnv PATH 前置 runtime venv＋DSH_INSTALL_DIR=/opt/harness；harnessChildEnv 显式 env 优先", () => {
  assert.ok(standaloneSrc.includes('const runtimeVenvBin = "/opt/sm75-workbench/dsh-runtime/venv/bin";'), "venv bin 常量");
  assert.ok(standaloneSrc.includes('DSH_INSTALL_DIR: "/opt/harness"'), "DSH_INSTALL_DIR 注入 harness env");
  assert.ok(standaloneSrc.includes("PATH: basePath.split(path.delimiter).includes(runtimeVenvBin)"), "PATH 幂等前置");
  // harnessChildEnv：显式 env 的 PATH 优先，白名单只补缺省键
  const explicit = harnessChildEnv(
    { PATH: "/opt/sm75-workbench/dsh-runtime/venv/bin:/usr/local/bin:/usr/bin" },
    { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", IPSENAV_CHROME: "/opt/ipsenav/chrome" },
  );
  assert.equal(explicit.PATH, "/opt/sm75-workbench/dsh-runtime/venv/bin:/usr/local/bin:/usr/bin", "显式 PATH 不被 source 覆盖");
  assert.equal(explicit.LANG, "C.UTF-8", "白名单缺省键仍从 source 补");
  assert.equal(explicit.IPSENAV_CHROME, "/opt/ipsenav/chrome", "IPSENAV_* 前缀仍透传");
  const inherited = harnessChildEnv({}, { PATH: "/usr/bin:/bin" });
  assert.equal(inherited.PATH, "/usr/bin:/bin", "显式无 PATH 时继承 source PATH（旧行为不变）");
});

test("v31-④ standalone：/dsh/home/profiles 属主修复块（仅 root 属主目录→chown 1000:1000＋chmod 755，不递归）", () => {
  const start = standaloneSrc.indexOf("const profilesDir = path.join(home, \"profiles\");");
  assert.ok(start > 0, "应含 profiles 目录修复块");
  const block = standaloneSrc.slice(start, start + 600);
  assert.ok(block.includes("st.isDirectory() && st.uid === 0"), "仅目录且 root 属主才修");
  assert.ok(block.includes("fs.chownSync(profilesDir, 1000, 1000)"), "chown 1000:1000");
  assert.ok(block.includes("fs.chmodSync(profilesDir, 0o755)"), "chmod 755");
  assert.ok(block.includes('error?.code !== "ENOENT"'), "目录不存在时忽略");
  assert.equal(/recursive:\s*true/.test(block), false, "不递归改 web 内既有 1000 文件");
});

test("v31-⑤ harnessPatch：ui-sidebar-browser 覆盖层 disabled:false（Web 默认启用）", () => {
  const patch = harnessPatch({ provider: {}, defaultModel: {} });
  const entry = patch.find((row) => row && row.id === "ui-sidebar-browser");
  assert.deepEqual(entry, { id: "ui-sidebar-browser", disabled: false }, "覆盖层启用 ui-sidebar-browser");
  assert.equal(patch.some((row) => Array.isArray(row?.insert)), true, "原 insert 行保留");
  // 顺序：覆盖项在 insert 之前（先覆写 shipped row，再插本地行）
  const idxOverride = patch.findIndex((row) => row?.id === "ui-sidebar-browser");
  const idxInsert = patch.findIndex((row) => Array.isArray(row?.insert));
  assert.ok(idxOverride >= 0 && idxOverride < idxInsert, "覆盖项位于 insert 之前");
});
