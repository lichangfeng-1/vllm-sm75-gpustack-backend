// Q88/D4（设计 §4.4-A.3）：preset 漂移门——固定 fixture standard-0.3.0-rc.4.patch.yml
// 跑 sync-ppt-preset --check 应 PASS；注入新增/改名/删除 row 的负控应 FAIL 并打 diff。
// 镜像内（/opt/harness 在盘）追加对实装 shipped standard 的 --check 复验。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const panelDir = path.join(here, "..", "..");
const seedDir = path.join(panelDir, "dsh-seed");
const toolPath = path.join(seedDir, "tools", "sync-ppt-preset.mjs");
const patchPath = path.join(seedDir, "plugins", "dsh-ppt-master", "cordis.patch.yml");
const fixturePath = path.join(here, "fixtures", "standard-0.3.0-rc.4.patch.yml");
const FIXTURE_SHA = "c218f397bd59dc25064388c06e0940d21d6bf303bb8e2575c23eda283fbb6a2a";
const syncMod = await import(pathToFileURL(toolPath).href);

function runCheck(standardPath, patch = patchPath) {
  const log = [];
  const err = [];
  const code = syncMod.run(["--check", "--standard", standardPath, "--patch", patch], (m) => log.push(m), (m) => err.push(m));
  return { code, log: log.join("\n"), err: err.join("\n") };
}

test("D4 preset-drift 正控：fixture sha＝rc4 实读 sha；--check PASS（exit 0＋SYNC_PPT_PRESET_OK＋sha）", () => {
  const text = fs.readFileSync(fixturePath, "utf8");
  const sha = crypto.createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
  assert.equal(sha, FIXTURE_SHA, "fixture 必须逐字节等于 rc4 standard（sha 注释锚点）");
  const { code, log, err } = runCheck(fixturePath);
  assert.equal(code, 0, err);
  assert.ok(log.includes("SYNC_PPT_PRESET_OK"), "输出含 SYNC_PPT_PRESET_OK");
  assert.ok(log.includes(FIXTURE_SHA), "输出含 standard sha");
  assert.equal(err.includes("DRIFT"), false, "正控不得报漂移");
  const cli = spawnSync(process.execPath, [toolPath, "--check", "--standard", fixturePath], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
});

test("D4 preset-drift 负控一（新增 row）：注入一行 → --check exit 1、diff 含新增 id（API＋CLI 同判）", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "d4-preset-drift-add-"));
  try {
    const text = fs.readFileSync(fixturePath, "utf8");
    const anchor = "          - id: tool-ask-user\n";
    assert.ok(text.includes(anchor), "夹具锚点在 fixture 中唯一存在");
    const drifted = text.replace(anchor, anchor + "          - id: fake-extra\n            name: '@deepseek-ai/fake-extra'\n");
    assert.notEqual(drifted, text, "负控夹具必须真的被改动");
    const driftPath = path.join(root, "standard-add.patch.yml");
    fs.writeFileSync(driftPath, drifted);
    const { code, err } = runCheck(driftPath);
    assert.equal(code, 1, "新增 row 应 exit 1");
    assert.ok(err.includes("DRIFT"), "输出含 DRIFT");
    assert.ok(err.includes("+          - id: fake-extra"), "diff 列出新增行");
    const cli = spawnSync(process.execPath, [toolPath, "--check", "--standard", driftPath, "--patch", patchPath], { encoding: "utf8" });
    assert.equal(cli.status, 1, "CLI 同判 exit 1");
    assert.ok((cli.stderr + cli.stdout).includes("DRIFT"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("D4 preset-drift 负控二（行改名/删除）：rename 与 delete 两种漂移均可检出", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "d4-preset-drift-mut-"));
  try {
    const text = fs.readFileSync(fixturePath, "utf8");
    // rename：把 tool-ask-user 行改名（tool-skill 是插入锚点，改名属另一类破坏面——CLI 直接报错 exit 2，见下方追加断言）
    const renamed = text.replace("          - id: tool-ask-user\n", "          - id: tool-ask-user-renamed\n");
    assert.notEqual(renamed, text);
    const renamePath = path.join(root, "standard-rename.patch.yml");
    fs.writeFileSync(renamePath, renamed);
    const r1 = runCheck(renamePath);
    assert.equal(r1.code, 1, "rename 应 exit 1");
    assert.ok(r1.err.includes("DRIFT") && r1.err.includes("tool-ask-user-renamed"), "diff 指出被改名的行");
    // delete：删掉 tool-ask-user 行
    const deleted = text.replace("          - id: tool-ask-user\n            name: '@deepseek-ai/dsh-tool-ask-user'\n", "");
    assert.notEqual(deleted, text, "删除锚点必须命中");
    const deletePath = path.join(root, "standard-delete.patch.yml");
    fs.writeFileSync(deletePath, deleted);
    const r2 = runCheck(deletePath);
    assert.equal(r2.code, 1, "delete 应 exit 1");
    assert.ok(r2.err.includes("DRIFT") && r2.err.includes("tool-ask-user"), "diff 指出被删的行");
    // 锚点 tool-skill 被改名：生成器抛错、CLI 捕获 exit 2（非 0 即可判漂移）
    const anchorRenamed = text.replace("          - id: tool-skill\n", "          - id: tool-skill-renamed\n");
    assert.notEqual(anchorRenamed, text);
    const anchorPath = path.join(root, "standard-anchor.patch.yml");
    fs.writeFileSync(anchorPath, anchorRenamed);
    const cli = spawnSync(process.execPath, [toolPath, "--check", "--standard", anchorPath, "--patch", patchPath], { encoding: "utf8" });
    assert.notEqual(cli.status, 0, "锚点改名 CLI 必须非 0");
    assert.ok((cli.stderr + cli.stdout).includes("tool-skill"), "错误信息点名缺失锚点");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("D4 preset-drift 镜像内复验：/opt/harness 在盘时 shipped standard 对 --check 必须 PASS", () => {
  const shipped = path.join(process.env.DSH_INSTALL_DIR || "/opt/harness", "node_modules", "@deepseek-ai", "dsh-web-app", "presets", "standard.patch.yml");
  if (!fs.existsSync(shipped)) {
    // 本机（非镜像）无 /opt/harness：以 fixture 正控替代，保证用例结构一致
    assert.equal(runCheck(fixturePath).code, 0);
    return;
  }
  const { code, log, err } = runCheck(shipped);
  assert.equal(code, 0, "镜像内 shipped standard 漂移：" + err.slice(0, 600));
  assert.ok(log.includes("SYNC_PPT_PRESET_OK"));
  const shippedText = fs.readFileSync(shipped, "utf8").replace(/\r\n/g, "\n");
  const shippedSha = crypto.createHash("sha256").update(shippedText).digest("hex");
  assert.equal(shippedSha, FIXTURE_SHA, "镜像 shipped standard sha 与 fixture 一致（rc4 实读）");
});
