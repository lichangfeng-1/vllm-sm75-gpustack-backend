// PANEL-v53：PTC binding 无参调用归一（args===undefined→{}）构建期补丁脚本单测。
// 零卡、无浏览器、无外部依赖；验证纯函数补丁/幂等/异常形状拒绝、树级 patch 只改两文件、Dockerfile 构建期断言与 pin 同步。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { repairPtcArgsSource, patchPtcArgsTree, PTC_ARG_PATCH_MARK, PTC_ARG_NORMALIZE_MARK } from "../patch-ptc-args.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const panelDir = path.join(consoleDir, "..");
const scriptSrc = fs.readFileSync(path.join(consoleDir, "patch-ptc-args.mjs"), "utf8");
const dockerSrc = fs.readFileSync(path.join(panelDir, "Dockerfile.sm75-panel"), "utf8");

const SAMPLE = [
  "\t\t\tfor (const name of names) Object.defineProperty(namespace, name, {",
  "\t\t\t\tenumerable: true,",
  "\t\t\t\tvalue: async (args) => {",
  "\t\t\t\t\tconst errorClass = errorClasses.get(global);",
  "\t\t\t\t\ttry {",
  "\t\t\t\t\t\tlet detached;",
  "\t\t\t\t\t\ttry {",
  "\t\t\t\t\t\t\tdetached = snapshotPtcJsonValue(args);",
  "\t\t\t\t\t\t} catch {",
  "\t\t\t\t\t\t\tdetached = void 0;",
  "\t\t\t\t\t\t}",
  '\t\t\t\t\t\tif (detached === void 0) throw new CapturedError("binding arguments must be lossless JSON");',
  "",
].join("\n");

test("v53-① repairPtcArgsSource：仅把 value: async (args) => 归一为 (args = {})，保留 snapshot/throw；幂等；异常形状抛错", () => {
  const r1 = repairPtcArgsSource(SAMPLE);
  assert.equal(r1.changed, true);
  assert.ok(r1.source.includes(`value: async (args = {}) => { ${PTC_ARG_PATCH_MARK}`), "wrapper 入口归一 undefined→{}");
  assert.equal((r1.source.match(/value: async \(args = \{\}\) => \{/g) || []).length, 1);
  assert.equal((r1.source.match(/value: async \(args\) => \{/g) || []).length, 0, "旧 wrapper 已替换");
  assert.ok(r1.source.includes("detached = snapshotPtcJsonValue(args);"), "snapshot 调用保留（默认参数在其前生效）");
  assert.ok(r1.source.includes('throw new CapturedError("binding arguments must be lossless JSON")'), "其它非法参数仍走原拒绝逻辑");
  assert.ok(r1.source.includes("const errorClass = errorClasses.get(global);"), "其余源码字节保留");
  // 幂等：二次调用不再改动
  const r2 = repairPtcArgsSource(r1.source);
  assert.equal(r2.changed, false);
  assert.equal(r2.source, r1.source);
  // 异常形状：无旧 wrapper / 多 wrapper / 已改+旧并存 → 抛错而非猜
  assert.throws(() => repairPtcArgsSource("const x = 1;\n"), /unexpected PTC binding wrapper shape/);
  assert.throws(() => repairPtcArgsSource(SAMPLE + SAMPLE), /unexpected PTC binding wrapper shape/);
  assert.throws(() => repairPtcArgsSource(r1.source + SAMPLE), /unexpected PTC binding wrapper shape/);
  // 入口缺 snapshot 调用 → 拒绝
  assert.throws(() => repairPtcArgsSource(SAMPLE.replace("snapshotPtcJsonValue(args)", "other(args)")), /no longer calls snapshotPtcJsonValue/);
  // JS 语义：默认参数只接手 undefined（无参/显式 undefined），null 等其它值不归一
  const wrapper = (args = {}) => args;
  assert.deepEqual(wrapper(), {});
  assert.deepEqual(wrapper(undefined), {});
  assert.equal(wrapper(null), null);
  assert.ok(Number.isNaN(wrapper(NaN)));
});

test("v53-② patchPtcArgsTree：只改 process.js/persistent-process.js，index.js 与其它文件不动；可重复执行幂等", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ptc-args-patch-"));
  try {
    const libDir = path.join(root, "@deepseek-ai", "dsh-ptc-runtime-node", "lib");
    fs.mkdirSync(libDir, { recursive: true });
    const indexSrc = 'if (args === void 0) return refuse("binding arguments must be lossless JSON");\n';
    fs.writeFileSync(path.join(libDir, "process.js"), SAMPLE);
    fs.writeFileSync(path.join(libDir, "persistent-process.js"), SAMPLE);
    fs.writeFileSync(path.join(libDir, "index.js"), indexSrc);
    const other = path.join(root, "unrelated.js");
    fs.writeFileSync(other, SAMPLE);
    const r1 = patchPtcArgsTree(root);
    assert.equal(r1.length, 2);
    assert.deepEqual(r1.map((x) => path.basename(x.file)), ["process.js", "persistent-process.js"]);
    assert.ok(r1.every((x) => x.changed === true && /^[0-9a-f]{64}$/.test(x.sha256)), "两文件均 patched 并返回 sha256");
    for (const name of ["process.js", "persistent-process.js"]) {
      const text = fs.readFileSync(path.join(libDir, name), "utf8");
      assert.ok(text.includes(PTC_ARG_NORMALIZE_MARK) && text.includes(PTC_ARG_PATCH_MARK));
      assert.equal(crypto.createHash("sha256").update(text).digest("hex"), r1.find((x) => path.basename(x.file) === name).sha256);
    }
    assert.equal(fs.readFileSync(path.join(libDir, "index.js"), "utf8"), indexSrc, "host 侧 index.js 不改");
    assert.equal(fs.readFileSync(other, "utf8"), SAMPLE, "其它文件不改");
    const r2 = patchPtcArgsTree(root);
    assert.ok(r2.every((x) => x.changed === false), "二次执行幂等");
    assert.deepEqual(r2.map((x) => x.sha256), r1.map((x) => x.sha256));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v53-③ Dockerfile 构建期接线：patch 脚本步骤＋归一/旧 throw/index host/ node --check 断言＋PTC_ARG_NORMALIZE_OK＋pins 同步", () => {
  assert.ok(dockerSrc.includes("node /opt/sm75-workbench/console/patch-ptc-args.mjs /opt/harness/node_modules"), "构建期调用 patch 脚本");
  const idxPatch = dockerSrc.indexOf("node /opt/sm75-workbench/console/patch-ptc-args.mjs");
  const idxBrand = dockerSrc.indexOf("node /opt/sm75-workbench/console/apply-branding.mjs /opt/harness/node_modules");
  assert.ok(idxPatch > 0 && idxPatch < idxBrand, "patch 在 harness COPY 之后、同层构建期执行");
  const block = dockerSrc.slice(idxPatch, idxPatch + 2600);
  for (const needle of [
    "PTC_ARG_NORMALIZE_OK",
    "value: async (args = {}) => {",
    "dsh-ptc-runtime-node/lib/process.js",
    "dsh-ptc-runtime-node/lib/persistent-process.js",
    "binding arguments must be lossless JSON",
    'if (args === void 0) return refuse("binding arguments must be lossless JSON");',
    "node --check /opt/harness/node_modules/@deepseek-ai/dsh-ptc-runtime-node/lib/process.js",
    "node --check /opt/harness/node_modules/@deepseek-ai/dsh-ptc-runtime-node/lib/persistent-process.js",
  ]) assert.ok(block.includes(needle), "Dockerfile patch/断言块含 " + needle);
  assert.ok(scriptSrc.includes("const TARGET_FILES = ['process.js', 'persistent-process.js'];"), "patch 脚本仅处理两个 worker 文件");
  assert.ok(!/TARGET_FILES\s*=\s*\[[^\]]*index\.js/.test(scriptSrc), "patch 脚本不修改 host index.js");
  const scriptSha = crypto.createHash("sha256").update(fs.readFileSync(path.join(consoleDir, "patch-ptc-args.mjs"))).digest("hex");
  assert.ok(dockerSrc.includes(`sha256sum /opt/sm75-workbench/console/patch-ptc-args.mjs | cut -d' ' -f1)" = "${scriptSha}"`), "patch 脚本 sha pin 与磁盘一致");
  assert.ok(dockerSrc.includes("node --check /opt/sm75-workbench/console/patch-ptc-args.mjs"), "patch 脚本 node --check 在册");
});
