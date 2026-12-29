// PANEL-v30 ipsenav 运行时 env 透传修复回归
// （BROWSER-V29 FAIL：v29 容器内工作台会话 ipsenav_observe/ipsenav_screenshot 返回
//  [CONTAINER_ERROR] 没有可用的浏览器运行时；根因＝launchHarness() 的 childEnv 白名单
//  无 IPSENAV_*，harness 以 uid1000 只拿白名单 env，core chrome.js env('CHROME') 空。）
// 修法：standalone.mjs 抽出 harnessChildEnv(env, source)，白名单之外透传 IPSENAV_* 整个前缀；
//       SM75_* 等面板/管理凭据一律不透传。零卡零网络零 DOM，镜像内可跑（全 pass，不得 skip）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { harnessChildEnv } from "../standalone.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const standaloneSrc = fs.readFileSync(path.join(consoleDir, "standalone.mjs"), "utf8");

test("v30-① IPSENAV_* 整前缀透传（IPSENAV_CHROME/OCR_CMD/LLM_MODEL）", () => {
  const out = harnessChildEnv(
    { DSH_HOME: "/dsh/home", HOME: "/dsh/workspace" },
    {
      IPSENAV_CHROME: "/opt/ipsenav/chromium/chrome-linux64/chrome",
      IPSENAV_OCR_CMD: "/usr/bin/tesseract",
      IPSENAV_LLM_MODEL: "example-model",
      PATH: "/usr/local/bin:/usr/bin",
    },
  );
  assert.equal(out.IPSENAV_CHROME, "/opt/ipsenav/chromium/chrome-linux64/chrome", "IPSENAV_CHROME 必须到达 harness");
  assert.equal(out.IPSENAV_OCR_CMD, "/usr/bin/tesseract");
  assert.equal(out.IPSENAV_LLM_MODEL, "example-model");
  assert.equal(out.PATH, "/usr/local/bin:/usr/bin");
  assert.equal(out.DSH_HOME, "/dsh/home", "显式 env 保留");
  assert.equal(out.HOME, "/dsh/workspace");
});

test("v30-② SM75_* 与凭据类 env 不透传（仅显式 env 与白名单/IPSENAV_* 可入）", () => {
  const out = harnessChildEnv(
    { SM75_WORKBENCH_CONTROL_KEY: "explicit-ok" },
    {
      SM75_PROBE_TOKEN: "secret-probe",
      SM75_ENGINE_URL: "http://192.0.2.10:40000",
      SM75_PANEL_VERSION: "v29",
      SM75_BENCH_VERIFIER_KEY: "secret-verifier",
      MINERU_API_KEY: "whitelisted-backend-key",
      AWS_SECRET_ACCESS_KEY: "secret-aws",
      DEEPSEEK_API_KEY: "secret-llm",
      NODE_OPTIONS: "--inspect",
    },
  );
  for (const leaked of [
    "SM75_PROBE_TOKEN", "SM75_ENGINE_URL", "SM75_PANEL_VERSION", "SM75_BENCH_VERIFIER_KEY",
    "AWS_SECRET_ACCESS_KEY", "DEEPSEEK_API_KEY", "NODE_OPTIONS",
  ]) {
    assert.equal(Object.hasOwn(out, leaked), false, leaked + " 不得进入 harness 环境");
  }
  assert.equal(out.SM75_WORKBENCH_CONTROL_KEY, "explicit-ok", "显式 env（调用方有意给的控制键）原样保留");
  assert.equal(out.MINERU_API_KEY, "whitelisted-backend-key", "既有的具名白名单键不回归");
});

test("v30-③ 前缀边界：仅严格 IPSENAV_ 开头命中，undefined 值不写入", () => {
  const out = harnessChildEnv(
    {},
    {
      XIPSENAV_CHROME: "/no",
      SM75_IPSENAV_CHROME: "/no",
      ipsenav_chrome: "/no",
      IPSENAV: "/no",
      IPSENAV_EMPTY: undefined,
      IPSENAV_HOME: "/tmp/ipseed",
    },
  );
  assert.deepEqual(Object.keys(out), ["IPSENAV_HOME"], "只保留 IPSENAV_HOME（严格前缀且非 undefined）");
  assert.equal(out.IPSENAV_HOME, "/tmp/ipseed");
});

test("v30-④ 既有白名单全量不回归（PATH/LANG/LC_ALL/TZ/NODE_EXTRA_CA_CERTS/SEARXNG_*/FIRECRAWL_*/MINERU_*）", () => {
  const names = [
    "PATH", "LANG", "LC_ALL", "TZ", "NODE_EXTRA_CA_CERTS",
    "SEARXNG_URL", "SEARXNG_BASE_URL",
    "FIRECRAWL_URL", "FIRECRAWL_API_KEY",
    "MINERU_URL", "MINERU_API_KEY",
  ];
  const source = Object.fromEntries(names.map((n) => [n, "v-" + n]));
  const out = harnessChildEnv({}, source);
  assert.deepEqual(Object.keys(out).sort(), [...names].sort(), "白名单 11 键逐一透传且不多不少");
  for (const n of names) assert.equal(out[n], "v-" + n);
});

test("v30-⑤ 源码级锁：launchHarness 走 harnessChildEnv、保持 uid/gid 1000、白名单不含 SM75_", () => {
  assert.match(standaloneSrc, /const childEnv = harnessChildEnv\(env, process\.env\);/, "launchHarness 必须复用 harnessChildEnv");
  assert.match(standaloneSrc, /uid:\s*1000,\s*gid:\s*1000,\s*cwd,\s*env:\s*childEnv/, "降权身份与身份 env 覆盖保持原样");
  assert.match(standaloneSrc, /name\.startsWith\("IPSENAV_"\)/, "IPSENAV_ 前缀透传在案");
  const fnText = standaloneSrc.slice(
    standaloneSrc.indexOf("export function harnessChildEnv"),
    standaloneSrc.indexOf("function engineBaseFromEnv"),
  );
  assert.ok(fnText.length > 0, "harnessChildEnv 函数可定位");
  assert.equal(/SM75_/.test(fnText), false, "harnessChildEnv 内不得出现 SM75_ 白名单项");
  assert.equal(/\.\.\.source|\.\.\.process\.env/.test(fnText), false, "不得整包展开 source/process.env");
});
