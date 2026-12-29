// Q165 PANEL-HOUSEKEEPING 回归（2026-12-28）：compose 配置合入＋benchlocal-verifiers 4 文件同步
// ＋SQL 页 4 包离线 vendor（importmap）＋dsh-seed 文案。全部源码级断言＋sha256 钉值，零网络。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const panelDir = path.join(here, "..", "..");
const read = (...p) => fs.readFileSync(path.join(panelDir, ...p), "utf8");
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const fileSha = (...p) => sha256(fs.readFileSync(path.join(panelDir, ...p)));

const compose = read("docker-compose.stack.yml");
const readme = read("README-stack.md");
const envExample = read(".env.stack.example");

test("Q165-① compose：面板 6 透传键（空默认）在 compose", () => {
  for (const key of [
    "SM75_ENGINE_ARGS",
    "SM75_ENGINE_MODEL_PATH",
    "SM75_DEFAULT_PROFILE",
    "SM75_SINGLE_CONTAINER",
    "SM75_TRUSTED_PROXIES",
    "SM75_PANEL_VERSION",
  ]) {
    assert.ok(compose.includes(`${key}:`), `compose 应含 ${key}`);
  }
  assert.ok(compose.includes("SM75_ENGINE_ARGS: '${SM75_ENGINE_ARGS:-}'"), "ENGINE_ARGS 应加引号防 JSON 插值");
});

test("Q165-① compose：DSH/旧工作区 bind 可用 env 覆盖，通用默认命名卷已声明", () => {
  assert.ok(compose.includes("${SM75_PANEL_DATA:-sm75-panel-data}:/var/lib/gpustack/panel"));
  assert.ok(compose.includes("${SM75_PANEL_DSH_DATA:-sm75-panel-dsh-data}:/dsh"));
  assert.ok(
    compose.includes("${SM75_PANEL_LEGACY_WORKSPACE:-sm75-panel-legacy-workspace}:/var/lib/gpustack/dsh/workspace"),
  );
  assert.ok(/^\s+sm75-panel-dsh-data:\s*$/m.test(compose), "顶层声明 sm75-panel-dsh-data 卷");
  assert.ok(/^\s+sm75-panel-legacy-workspace:\s*$/m.test(compose), "顶层声明 sm75-panel-legacy-workspace 卷");
});

test("Q165-① compose：bench-net external＋别名＋面板静态 IP＋seccomp＋firecrawl 发布", () => {
  assert.ok(compose.includes("seccomp=unconfined"), "v29+ seccomp");
  assert.ok(compose.includes("${FIRECRAWL_HOSTIP:-127.0.0.1}:${FIRECRAWL_HOSTPORT:-3002}:3002"), "firecrawl 宿主发布可配");
  assert.ok(compose.includes("${SEARXNG_CONFIG_DIR:-./searxng}:/etc/searxng"), "searxng 配置目录可配");
  assert.ok(compose.includes("ipv4_address: ${SM75_PANEL_BENCH_IP:-172.30.4.5}"), "面板静态 IP 变量默认");
  assert.ok(compose.includes("- sm75-panel-v1"), "面板 bench-net 别名");
  assert.ok(/bench-net:\s*\n\s*external: true\s*\n\s*name: \$\{SM75_BENCH_NETWORK:-sm75-bench-verifiers\}/.test(compose), "external 网络");
  for (const name of ["sm75-bench-bugfind", "sm75-bench-cli", "sm75-bench-hermes"]) {
    assert.ok(compose.includes(`aliases: [${name}]`), `${name} bench-net 别名`);
  }
  assert.ok(!/^  networks: \[sm75-net\]$/m.test(compose), "bench anchor 不再只挂 sm75-net（改逐服务显式 networks）");
});

test("Q165-① README/.env 示例同步生产差异与新变量", () => {
  assert.ok(readme.includes("生产部署差异"), "README 生产部署差异节");
  assert.ok(readme.includes("sm75-bench-verifiers"), "README external 网络说明");
  assert.ok(readme.includes("SM75_PANEL_DATA=/DSH/panel-v2"), "README 生产 bind 示例");
  assert.ok(readme.includes("FIRECRAWL_HOSTIP=192.0.2.10"), "README 生产 firecrawl 发布示例");
  assert.ok(readme.includes("SM75_PANEL_LEGACY_WORKSPACE=/DSH/panel-v2/dsh/workspace/legacy-gpustack"));
  for (const key of ["SM75_PANEL_DSH_DATA", "SM75_PANEL_LEGACY_WORKSPACE", "SM75_BENCH_NETWORK", "SM75_PANEL_BENCH_IP", "SM75_ENGINE_ARGS"]) {
    assert.ok(envExample.includes(key), `.env.stack.example 应含 ${key}`);
  }
});

test("Q165-② benchlocal-verifiers 4 文件与 bench 镜像（r33df7/6278c1e）同 sha", () => {
  assert.equal(fileSha("benchlocal-verifiers/install-runtime.py"), "865812c5a451e51484ff13a8dcb72f1e0fbc26cb07362c1a08aeb014d9162ec8");
  assert.equal(fileSha("benchlocal-verifiers/hermes-requirements.lock"), "39bed4b0052e50b7363c90f12845b89a2db2905552ce4aed58841779733fc298");
  assert.equal(fileSha("benchlocal-verifiers/hermesagent-20/agent-runner.py"), "d321caf96b874d2fad3b9dbaedaf5ef97e3c4817a4598263890170c96e9d8391");
  assert.equal(fileSha("benchlocal-verifiers/hermesagent-20/manifest.mjs"), "c4a87d274698d12b124247d9f6f4ab87f982ccc2e3bd7355fbeb25fa41066d87");
  const runner = read("benchlocal-verifiers/hermesagent-20/agent-runner.py");
  assert.ok(runner.includes("CLARIFY_CONTRACT_QUESTIONS") && runner.includes("CLARIFY_CONTRACT_LEGACY"), "双 clarify 契约");
  assert.ok(runner.includes("_questions_callback"), "questions list 回调");
  assert.ok(read("benchlocal-verifiers/hermesagent-20/manifest.mjs").includes('d10a544c060287c43dba5a209e7b6c778906819b'));
  assert.ok(read("benchlocal-verifiers/install-runtime.py").includes("COMMIT='d10a544c060287c43dba5a209e7b6c778906819b'"));
});

test("Q165-③ SQL 页无外链：本地 vendor＋importmap，manifest sha 同步", () => {
  const html = read("extensions/sql/sql_benchmark.html");
  assert.ok(!html.includes("jsdelivr"), "sql_benchmark.html 无 jsdelivr 外链");
  assert.ok(!/import\s+\*\s+as\s+duckdb\s+from\s+["']https?:/.test(html), "duckdb 非同源外链导入");
  assert.ok(html.includes('import * as duckdb from "./vendor/duckdb-wasm/duckdb-browser.mjs";'));
  assert.ok(html.includes('<script type="importmap">'), "importmap 在案");
  for (const [spec, target] of [
    ['"apache-arrow": "./vendor/apache-arrow/Arrow.dom.mjs"', "arrow map"],
    ['"tslib": "./vendor/tslib/tslib.es6.mjs"', "tslib map"],
    ['"flatbuffers": "./vendor/flatbuffers/flatbuffers.js"', "flatbuffers map"],
  ]) assert.ok(html.includes(spec), target);
  assert.ok(html.indexOf('type="importmap"') < html.indexOf('import * as duckdb'), "importmap 必须先于 module 脚本");
  const manifest = JSON.parse(read("extensions/sql/manifest.json"));
  assert.equal(manifest.files["sql_benchmark.html"], sha256(Buffer.from(html, "utf8")), "manifest 记录 html 新 sha");
  assert.ok(manifest.patch.includes("vendor"), "manifest patch 注明离线 vendor");
});

test("Q165-③ SQL vendor：4 包关键文件 sha 钉值＋FILES.sha256 全量自洽", () => {
  const v = path.join(panelDir, "extensions/sql/vendor");
  assert.equal(fileSha("extensions/sql/vendor/duckdb-wasm/duckdb-browser.mjs"), "4f8c0bb3c23d1ec457a451cc27418597b9a40dd772cceacc436a2cb7b9a49c18");
  assert.equal(fileSha("extensions/sql/vendor/apache-arrow/Arrow.dom.mjs"), "3adf2151ab5309c73119cd8fdc18379b93c1b47593e515dc232160e7dd4dfad3");
  assert.equal(fileSha("extensions/sql/vendor/tslib/tslib.es6.mjs"), "6b3a9ed3f0b2f46d03613639ccf070c22b71c0b45d0bc8801fb4a14bebf34564");
  assert.equal(fileSha("extensions/sql/vendor/flatbuffers/flatbuffers.js"), "db9cda7751832e00abec7d2e2e6ec39b06c0bdf1fe7dd9cdf5a8e4edf0bd8958");
  assert.equal(fileSha("extensions/sql/vendor/FILES.sha256"), "b92f8ba538ae2d15b3e0ef39ea070cf2ea8c99ee4c5a7ef795ca5f88bfea436d");
  const lines = read("extensions/sql/vendor/FILES.sha256").trim().split("\n");
  assert.equal(lines.length, 154, "vendor 154 文件（含许可件）");
  for (const line of lines) {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    assert.ok(m, `FILES.sha256 行格式：${line}`);
    assert.equal(sha256(fs.readFileSync(path.join(v, m[2]))), m[1], `vendor 文件 sha 不符：${m[2]}`);
  }
  assert.ok(fs.existsSync(path.join(v, "README-vendor.md")), "版本/许可/sha 说明在案");
  assert.ok(fs.existsSync(path.join(v, "apache-arrow/LICENSE.txt")) && fs.existsSync(path.join(v, "apache-arrow/NOTICE.txt")));
  assert.ok(fs.existsSync(path.join(v, "flatbuffers/LICENSE")) && fs.existsSync(path.join(v, "tslib/LICENSE.txt")));
  // 供应商 JS 内不得有远程 import（库内 getJsDelivrBundles 字符串常量除外）
  assert.ok(!/(from|import)\s*\(?\s*["']https?:/.test(read("extensions/sql/vendor/duckdb-wasm/duckdb-browser.mjs")), "duckdb vendor 无远程 import");
});

test("Q165-④＋v31 dsh-seed README 文案：8 枚本地插件（不再写『三个插件』/『5 枚』旧计数）", () => {
  const doc = read("dsh-seed/README-插件配置.md");
  assert.ok(!doc.includes("三个插件"), "旧计数文案已去除");
  for (const name of ["dsh-firecrawl", "dsh-mineru", "dsh-lo26", "dsh-gsd", "dsh-plugin-ipsenav-browser", "dsh-ppt-master", "dsh-sm75-debug", "dsh-zh-first"]) {
    assert.ok(doc.includes(name), `README 应列出 ${name}`);
  }
  assert.ok(doc.includes("8 枚本地插件"), "计数 8 枚（Q165 5 枚 → v31 三插件汇总 8 枚）");
});
