// Q116-IMPL：@local/dsh-gsd@1.0.0 插件包契约、GSD→DSH 投影完整性、engine 白名单/deny/超时/env 隔离、
// skills provider 73 与 core/all/none 目录门、gsd_run/gsd_status 工具行为、seed/tgz/SHA256SUMS 联动。
// 独立新增文件（不改既有用例语义）；零卡零网；node --test 全绿是构建门（IMAGE_NODE_TEST）一部分。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const panelDir = path.join(here, "..", "..");
const seedDir = path.join(panelDir, "dsh-seed");
const pkgDir = path.join(seedDir, "plugins-pkg");
const pluginDir = path.join(seedDir, "plugins", "dsh-gsd");
const seedSrc = fs.readFileSync(path.join(here, "..", "dsh-seed.mjs"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, "package.json"), "utf8"));

const indexMod = await import(pathToFileURL(path.join(pluginDir, "index.js")).href);
const engineMod = await import(pathToFileURL(path.join(pluginDir, "lib", "engine.js")).href);
const skillsMod = await import(pathToFileURL(path.join(pluginDir, "lib", "skills.js")).href);

const SELF_AUTHORED = ["index.js", "lib/compat.js", "lib/engine.js", "lib/skills.js", "package.json", "cordis.patch.yml", "README.md", "docs/DETAIL.md", "locale/zh.json", "locale/en.json", "icon.svg"];
const OLD_SUMS_LINES = [
  "3036782b069b1c9de80a6954b569710e127cff5496fb7f1885eb9b60f1197a4d  dsh-firecrawl-1.3.0.tgz",
  "42a94664fbbc67ec2c7a561393f80d403fe746553f98ddd635bbd46d6e990c13  dsh-mineru-1.1.0.tgz",
  "a3a05aab92e82b2c9b0be9eb6c04397782868a27d4b5b37aaa8162e3f79813ed  dsh-mineru-1.0.0.tgz",
  "c1a3a1cc2bfe9c43609d6236836383005c0e1676283599ee55e8cd15c5d842a4  dsh-firecrawl-1.2.0.tgz",
  "1d6ee237ead34bfa3cd5d6abc4f93751f4c533e4741e1c9f0a051725865d9c8a  dsh-lo26-1.0.0.tgz",
  "1829e3a1f6bf571129f151d6921b6dd8ecb11d31327733e508c6fd0d3d08c176  dsh-lo26-1.0.1.tgz",
  "031bbcc0ab1c4da05d1bc0277901956b24248b2e86f2dea00629f1f1ec650ada  dsh-lo26-1.1.0.tgz",
];

test("manifest 契约：@local/dsh-gsd@1.0.0（dsh manifestVersion 1＋engines/peers 照 lo26 形制，standardProblem 可认）", () => {
  assert.equal(manifest.name, "@local/dsh-gsd");
  assert.equal(manifest.version, "1.0.0");
  assert.equal(manifest.type, "module");
  assert.equal(manifest.private, true);
  assert.equal(manifest.exports["."], "./index.js");
  assert.equal(manifest.exports["./package.json"], "./package.json");
  assert.equal(manifest.engines.node, ">=24");
  assert.equal(manifest.engines.dsh, "^0.3.0-rc.4");
  assert.equal(manifest.peerDependencies["@deepseek-ai/dsh-tools"], "0.3.0-rc.4");
  assert.equal(manifest.peerDependencies["@deepseek-ai/dsh-skill"], "0.3.0-rc.4");
  assert.equal(manifest.peerDependencies["@deepseek-ai/schemastery"], "~3.20.1");
  for (const dep of Object.keys(manifest.peerDependencies)) assert.equal(manifest.peerDependenciesMeta?.[dep]?.optional, true, `${dep} 必须 optional`);
  assert.equal(manifest.dsh?.manifestVersion, 1);
  assert.equal(manifest.dsh?.bundle?.patch, "./cordis.patch.yml");
  for (const f of ["index.js", "lib/", "gsd-core/", "skills/", "agents/", "NOTICE", "LICENSE"]) assert.ok(manifest.files.includes(f), `files 应含 ${f}`);
});

test("cordis.patch.yml 仅插入 gsd 一行，不覆写 shipped row，不写死路径", () => {
  const yml = fs.readFileSync(path.join(pluginDir, "cordis.patch.yml"), "utf8");
  assert.ok(yml.includes("- insert:"));
  assert.ok(yml.includes("id: gsd"));
  assert.ok(yml.includes("name: '@local/dsh-gsd'"));
  assert.ok(yml.includes("config: {}"));
  assert.equal((yml.match(/^\s*-?\s*insert:/gm) || []).length, 1, "仅一个 insert 块");
  assert.equal(/^- id:/m.test(yml), false, "不得覆写 shipped row");
});

test("投影完整性：gsd-core 729＋VERSION=1.26.0＋.gsd-runtime=dsh＋skills 73＋agents 36＋LICENSE/NOTICE（MIT 可追溯）", () => {
  assert.equal(fs.readFileSync(path.join(pluginDir, "gsd-core", "VERSION"), "utf8").trim(), "1.26.0");
  assert.equal(fs.readFileSync(path.join(pluginDir, "gsd-core", ".gsd-runtime"), "utf8").trim(), "dsh");
  assert.ok(fs.existsSync(path.join(pluginDir, "gsd-core", "bin", "gsd-tools.cjs")), "引擎入口缺失");
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? walk(path.join(d, e.name)) : 1), 0);
  assert.equal(walk(path.join(pluginDir, "gsd-core")), 729, "gsd-core 文件数（727 上游＋VERSION＋.gsd-runtime）");
  assert.equal(fs.readdirSync(path.join(pluginDir, "skills")).length, 73);
  assert.equal(fs.readdirSync(path.join(pluginDir, "agents")).filter((f) => f.endsWith(".md")).length, 36);
  assert.equal(fs.readdirSync(path.join(pluginDir, "agents")).some((f) => f.endsWith(".compact.md")), false, "不得打包 compact 变体");
  assert.ok(fs.readFileSync(path.join(pluginDir, "LICENSE"), "utf8").includes("MIT"));
  const notice = fs.readFileSync(path.join(pluginDir, "NOTICE"), "utf8");
  assert.ok(notice.includes("open-gsd") && notice.includes("1.26.0") && notice.includes("MIT"), "NOTICE 溯源三要素");
  assert.ok(!fs.existsSync(path.join(pluginDir, "commands")), "commands 不打包（设计 §2）");
  assert.ok(!fs.existsSync(path.join(pluginDir, "hooks")), "hooks 不打包（DSH 无事件总线）");
});

test("源码卫生（自研文件）：无 CRLF；index.js/lib/*.js 无 C:/Users、/root/.qoder、/root/.claude；无凭据样式与内网地址", () => {
  for (const rel of SELF_AUTHORED) {
    const text = fs.readFileSync(path.join(pluginDir, rel), "utf8");
    assert.equal(text.includes("\r\n"), false, `CRLF：${rel}`);
  }
  for (const rel of ["index.js", "lib/compat.js", "lib/engine.js", "lib/skills.js"]) {
    const text = fs.readFileSync(path.join(pluginDir, rel), "utf8");
    assert.equal(/C:[/\\]Users/i.test(text), false, `${rel} 不得含 C:/Users`);
    assert.equal(/\/root\/\.(qoder|claude)/.test(text), false, `${rel} 不得含 /root/.qoder|.claude`);
  }
  const joined = SELF_AUTHORED.map((rel) => fs.readFileSync(path.join(pluginDir, rel), "utf8")).join("\n");
  assert.equal(/sk-[A-Za-z0-9]{8,}/.test(joined), false, "不得有 sk- 凭据样式");
  assert.equal(/\b172\.17\.\d+\.\d+\b/.test(joined), false, "不得写死内网地址");
  assert.equal(/[A-Za-z]:[\\/]sm75/i.test(joined), false, "不得烘焙本机盘路径");
});

test("seed 联动：LOCAL_PLUGINS 含第四枚；tgz 存在且与 SHA256SUMS 末行一致（前 6 行逐字节保留＋lo26-1.1.0 行随重打包原位更新）", () => {
  assert.match(seedSrc, /\{\s*name:\s*'@local\/dsh-gsd',\s*dir:\s*'dsh-gsd'\s*\}/, "dsh-seed.mjs 应含 gsd 条目");
  const sumsText = fs.readFileSync(path.join(pkgDir, "SHA256SUMS"), "utf8");
  const lines = sumsText.split("\n").filter((line) => line !== "");
  assert.equal(lines.length, 13, "SHA256SUMS 应 13 行（旧 10 + Q88 三插件 3 行；前 6 行逐字节保留，lo26-1.1.0 行随重打包原位更新）");
  assert.deepEqual(lines.slice(0, 7), OLD_SUMS_LINES, "前 6 行逐字节保留，第 7 行 dsh-lo26-1.1.0.tgz 随重打包原位更新");
  const tgzPath = path.join(pkgDir, "dsh-gsd-1.0.0.tgz");
  assert.ok(fs.existsSync(tgzPath), "缺 dsh-gsd-1.0.0.tgz");
  const tgzSha = crypto.createHash("sha256").update(fs.readFileSync(tgzPath)).digest("hex");
  assert.equal(lines[7], `${tgzSha}  dsh-gsd-1.0.0.tgz`, "新行在末尾且 sha 一致");
});

test("engine：子命令白名单正则", () => {
  assert.equal(engineMod.validateSubcommand("runtime-identity"), null);
  assert.equal(engineMod.validateSubcommand("plan-phase"), null);
  for (const bad of ["", "Bad", "bad;rm", "-lead", "1abc", "a".repeat(66), "UPPER", "has space", "x".repeat(100)]) {
    assert.notEqual(engineMod.validateSubcommand(bad), null, `应拒绝：${bad}`);
  }
});

test("engine：deny 表逐项中文拒绝（含写宿主配置/网络/仓库变更类；数量与文档一致）", () => {
  assert.ok(engineMod.DENY_SUBCOMMANDS.length >= 20);
  for (const sub of engineMod.DENY_SUBCOMMANDS) {
    const err = engineMod.validateSubcommand(sub);
    assert.ok(typeof err === "string" && err.includes("不支持") && err.includes(sub), `deny 拒绝文案异常：${sub}`);
  }
  // 只读/规划类不误伤
  for (const ok of ["runtime-identity", "state", "progress", "config-get", "roadmap", "plan", "phases", "milestone", "todo", "scaffold"]) {
    assert.equal(engineMod.validateSubcommand(ok), null, `不应拒绝：${ok}`);
  }
});

test("engine：args 上限（≤32 项、每项 ≤512 字符）", () => {
  assert.deepEqual(engineMod.normalizeArgs(undefined).args, []);
  assert.equal(engineMod.normalizeArgs(new Array(33).fill("x")).error.includes("32"), true);
  assert.equal(engineMod.normalizeArgs(["x".repeat(513)]).error.includes("512"), true);
  assert.equal(engineMod.normalizeArgs([123]).error.includes("字符串"), true);
  assert.deepEqual(engineMod.normalizeArgs(["--raw"]).args, ["--raw"]);
});

test("engine：cwd 解析——缺省工作区根、相对合法、绝对/家目录/逃逸/不存在全中文拒绝", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-gsd-cwd-"));
  try {
    assert.deepEqual(engineMod.resolveRunCwd({ cwdInput: undefined, workspaceRoot: tmp }), { cwd: tmp });
    assert.equal(engineMod.resolveRunCwd({ cwdInput: undefined, workspaceRoot: undefined }).error.includes("工作区"), true);
    assert.equal(engineMod.resolveRunCwd({ cwdInput: ".", workspaceRoot: tmp }).cwd, tmp);
    assert.equal(engineMod.resolveRunCwd({ cwdInput: "../outside", workspaceRoot: tmp }).error.includes("逃逸"), true);
    assert.equal(engineMod.resolveRunCwd({ cwdInput: "/etc", workspaceRoot: tmp }).error.includes("相对"), true);
    assert.equal(engineMod.resolveRunCwd({ cwdInput: "~/x", workspaceRoot: tmp }).error.includes("相对"), true);
    assert.equal(engineMod.resolveRunCwd({ cwdInput: "nope", workspaceRoot: tmp }).error.includes("不存在"), true);
    assert.equal(engineMod.resolveRunCwd({ cwdInput: "sub", workspaceRoot: undefined }).error.includes("工作区"), true);
    fs.mkdirSync(path.join(tmp, "sub"));
    assert.equal(engineMod.resolveRunCwd({ cwdInput: "sub", workspaceRoot: tmp }).cwd, path.join(tmp, "sub"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("engine：env 白名单 PATH/HOME/GSD_*（面板 token 类一律不透传；GSD_RUNTIME 剔除让 marker 生效）", () => {
  const env = engineMod.buildChildEnv({
    PATH: "p", HOME: "h", GSD_X: "1", GSD_FOO: "2",
    SM75_TOKEN: "t", ANTHROPIC_API_KEY: "k", GITHUB_TOKEN: "g", GSD_RUNTIME: "claude", USER: "u", PWD: "w",
  });
  assert.deepEqual(Object.keys(env).sort(), ["GSD_FOO", "GSD_X", "HOME", "PATH"]);
});

test("engine：真机 spawn runtime-identity＝1.26.0（捆绑路径自定位，无网络）", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-gsd-run-"));
  try {
    const result = await engineMod.runGsd({ pluginRoot: pluginDir, subcommand: "runtime-identity", args: ["--raw"], cwd: tmp, timeoutMs: 30000 });
    assert.equal(result.exit, 0, `exit=${result.exit} stderr=${result.stderrTail}`);
    assert.ok(result.stdout.includes('"1.26.0"'), result.stdout.slice(0, 120));
    assert.equal(result.timedOut, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("engine：超时自 enforce（DSH 注册表不强制超时，工具体负责）＋结果渲染", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-gsd-to-"));
  try {
    const fake = path.join(tmp, "hang.cjs");
    fs.writeFileSync(fake, "setTimeout(()=>{},60000)\n");
    const t0 = Date.now();
    const result = await engineMod.runGsd({ enginePath: fake, subcommand: "x", cwd: tmp, timeoutMs: 1000 });
    assert.equal(result.timedOut, true);
    assert.ok(Date.now() - t0 < 8000, "超时应及时生效");
    const text = engineMod.formatRunResult(result, { subcommand: "x", timeoutMs: 1000 });
    assert.ok(text.startsWith("gsd_run 失败：") && text.includes("超过 1000 ms"), text.slice(0, 80));
    const fail = { ok: false, exit: 3, timedOut: false, spawnError: null, stdout: "out", stdoutTruncated: true, stderrTail: "boom", durationMs: 5 };
    const failText = engineMod.formatRunResult(fail, { subcommand: "state", timeoutMs: 120000 });
    assert.ok(failText.includes("退出码 3") && failText.includes("boom") && failText.includes("截断"), failText);
    const okText = engineMod.formatRunResult({ ...fail, ok: true, exit: 0, stdout: "hello", stdoutTruncated: false }, { subcommand: "state", timeoutMs: 1 });
    assert.equal(okText, "hello");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("skills provider：73 条零失败、文法/重名/字段契约、三档目录门（core=20/all=73/none=0）", async () => {
  const mk = (mode) => skillsMod.createSkillProvider({ pluginRoot: pluginDir, rank: 600, modelInvocable: mode });
  const listed = await mk("all").list();
  assert.equal(listed.length, 73, `解析条数 ${listed.length}`);
  const names = listed.map((c) => c.name);
  assert.equal(new Set(names).size, 73, "无重名");
  for (const c of listed) {
    assert.match(c.name, skillsMod.SKILL_NAME_RE, `文法：${c.name}`);
    assert.ok(c.description.length > 0 && c.description.length <= 500, `描述长度：${c.name}=${c.description.length}`);
    assert.equal(c.provider, "dsh-gsd");
    assert.equal(c.source, "bundled");
    assert.equal(c.rank, 600);
    assert.equal(c.resourceBase.kind, "directory");
    assert.ok(fs.existsSync(c.locator), `locator 缺失：${c.locator}`);
    assert.equal(c.invocation.userInvocable, true);
  }
  assert.equal(listed.filter((c) => c.invocation.modelInvocable).length, 73);
  const core = await mk("core").list();
  assert.equal(core.filter((c) => c.invocation.modelInvocable).length, 20, "core 档 20 项");
  assert.equal(core.find((c) => c.name === "gsd-plan-phase").invocation.modelInvocable, true);
  assert.equal(core.find((c) => c.name === "gsd-stats").invocation.modelInvocable, false);
  assert.equal((await mk("none").list()).filter((c) => c.invocation.modelInvocable).length, 0);
  assert.equal((await mk("bogus").list()).filter((c) => c.invocation.modelInvocable).length, 20, "非法档回退 core");
});

test("skills get()：现读正文含 DSH 宿主说明追加段；未知名 undefined；frontmatter 双引号长行兼容", async () => {
  const provider = skillsMod.createSkillProvider({ pluginRoot: pluginDir });
  const got = await provider.get({ name: "gsd-plan-phase" });
  assert.ok(got && typeof got.content === "string");
  assert.ok(got.content.includes("DSH 宿主说明"), "应含追加段");
  assert.ok(got.content.includes("GSD"), "GSD 原文保留");
  assert.ok(!got.content.includes("allowed-tools:"), "frontmatter 已剥离（正文不复制头）");
  assert.equal(await provider.get({ name: "no-such-skill" }), undefined);
  assert.equal(await provider.get({}), undefined);
  // 双引号 description 反转义（gsd-plan-phase 源 frontmatter 即双引号长行）
  assert.ok(got.description.startsWith("Create"), got.description);
});

test("tools 组装：gsd_run/gsd_status 定义契约（host independent、output string、gsd_run 参数齐）", () => {
  const tools = indexMod.buildTools({ readSettings: () => indexMod.resolveSettings({}), ctx: {}, pluginRoot: pluginDir });
  assert.equal(tools.length, 2);
  const [run, status] = tools;
  assert.equal(run.name, "gsd_run");
  assert.equal(status.name, "gsd_status");
  for (const t of tools) {
    assert.equal(t.host, "independent");
    assert.equal(t.output.schema.type, "string");
  }
  assert.equal(run.parameters.subcommand.required, true);
  assert.equal(run.parameters.args.type, "array");
  assert.ok(run.parameters.cwd.type === "string" && run.parameters.timeoutMs.type === "number");
});

test("gsd_run 工具行为：无工作区中文降级、deny 命中、args 超限、非法子命令（fake exec，不 spawn）", async () => {
  const [run] = indexMod.buildTools({ readSettings: () => indexMod.resolveSettings({}), ctx: {}, pluginRoot: pluginDir });
  assert.ok((await run.execute({ subcommand: "runtime-identity" }, {})).includes("无法解析工作区"));
  assert.ok((await run.execute({ subcommand: "capability" }, { workspaceRoot: os.tmpdir() })).includes("不支持"));
  assert.ok((await run.execute({ subcommand: "runtime-identity", args: new Array(40).fill("x") }, { workspaceRoot: os.tmpdir() })).includes("最多 32"));
  assert.ok((await run.execute({ subcommand: "Rm-Rf" }, { workspaceRoot: os.tmpdir() })).includes("kebab"));
});

test("gsd_run 真机：临时工作区 runtime-identity 成功且 .planning 落点语义正确", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-gsd-tool-"));
  try {
    const [run, status] = indexMod.buildTools({ readSettings: () => indexMod.resolveSettings({}), ctx: {}, pluginRoot: pluginDir });
    const out = await run.execute({ subcommand: "runtime-identity", args: ["--raw"] }, { workspaceRoot: tmp });
    assert.ok(out.includes('"1.26.0"'), out.slice(0, 120));
    const before = JSON.parse(await status.execute({}, { workspaceRoot: tmp }));
    assert.equal(before.planningDetected, false);
    fs.mkdirSync(path.join(tmp, ".planning"));
    const after = JSON.parse(await status.execute({}, { workspaceRoot: tmp }));
    assert.equal(after.planningDetected, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("gsd_status：engineVersion/runtimeMarker=dsh/node/peers/caps/denyCount/skills 指纹（镜像冒烟断言口径）", async () => {
  const [, status] = indexMod.buildTools({ readSettings: () => indexMod.resolveSettings({}), ctx: { tools: {}, get() { return undefined; } }, pluginRoot: pluginDir });
  const s = JSON.parse(await status.execute({}, { workspaceRoot: os.tmpdir() }));
  assert.equal(s.engineVersion, "1.26.0");
  assert.equal(s.runtimeMarker, "dsh");
  assert.equal(typeof s.node, "string");
  assert.equal(typeof s.peers, "object");
  assert.equal(s.caps.tools, false, "fake ctx 无 tools 时 caps 如实");
  assert.equal(s.skills.parsed, 73);
  assert.equal(s.skills.modelInvocableCount, 20);
  assert.equal(s.denyCount, engineMod.DENY_SUBCOMMANDS.length);
  assert.equal(s.pluginRoot.replace(/\\/g, "/").endsWith("dsh-gsd"), true);
  assert.ok(s.engineRoot.includes("gsd-core"));
});

test("Config 与 resolveSettings：默认 core/120000/2MiB/rank 600；越界钳制；非法档回退", () => {
  const d = indexMod.resolveSettings({});
  assert.equal(d.timeoutMs, 120000);
  assert.equal(d.modelInvocableSkills, "core");
  assert.equal(d.maxOutputBytes, 2097152);
  assert.equal(d.skillRank, 600);
  assert.equal(indexMod.resolveSettings({ timeoutMs: 9 }).timeoutMs, 1000);
  assert.equal(indexMod.resolveSettings({ timeoutMs: 99999999 }).timeoutMs, 600000);
  assert.equal(indexMod.resolveSettings({ modelInvocableSkills: "ALL" }).modelInvocableSkills, "all");
  assert.equal(indexMod.resolveSettings({ modelInvocableSkills: "weird" }).modelInvocableSkills, "core");
});

test("apply 降级与注册：空 ctx 不抛；完整 fake ctx 注册 2 工具＋skill provider（rank/model 门透传）", async () => {
  assert.doesNotThrow(() => indexMod.apply({}, {}));
  const registered = [];
  let providerFactory = null;
  const fakeCtx = {
    tools: { register: (t) => registered.push(t.name) },
    get: (key) => (key === "skills" ? { registerProvider: (fn) => { providerFactory = fn; } } : undefined),
    effect: (fn) => fn(),
    logger: () => ({ info() {}, warn() {}, debug() {}, error() {} }),
  };
  assert.doesNotThrow(() => indexMod.apply(fakeCtx, {}));
  assert.deepEqual(registered, ["gsd_run", "gsd_status"]);
  assert.equal(typeof providerFactory, "function", "skills provider 应经 registerProvider 注册");
  const provider = providerFactory();
  assert.equal(provider.name, "dsh-gsd");
  assert.equal((await provider.list()).length, 73);
});
