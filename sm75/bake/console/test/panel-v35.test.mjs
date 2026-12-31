// PANEL-v35（窗口V34-HARNESS-FIX）v34 回归修复单测：
// 根因：harness-config.mjs 给 sm75-local(openai-completions) 的 route-level compat 写入了
//   allowEmptySignature:true；DSH pi-ai 的 COMPAT_GATES 只在 anthropic-messages offer 该键
//   （provider-row.js ANTHROPIC_COMPAT_GATE），route 校验要求至少一个 model 的协议接受该键，
//   openai-completions 路由被 strict 拒绝 → sm75-workbench settle() 在 local-provider 阶段
//   ctx.settings.mutate('llm-pi-ai') 抛错 → /sm75/ready 503 → /api/harness/start 60s 超时 400。
// ① managedHarnessConfig：openai-completions compat 键必须 ⊆ DSH COMPLETIONS_COMPAT_GATE offer 白名单，
//    且不得含 allowEmptySignature（三态：默认卡/无卡/不可用）；harnessPatch 产出同源。
// ② 诊断守门：sm75-workbench 插件 failure.reason 允许回显 llm-pi-ai: 校验错误（仅字段/协议名，无密钥）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { managedHarnessConfig, harnessPatch } from "../harness-config.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const harnessSrc = read("harness-config.mjs");
const workbenchPluginSrc = read("plugins/sm75-workbench/lib/index.js");

// DSH /opt/harness/node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/provider-row.js 的
// COMPLETIONS_COMPAT_GATE 中 disposition==="offer" 的键（v34 镜像 2026-12-29 实读；
// allowEmptySignature 仅在 ANTHROPIC_COMPAT_GATE offer，不在本集合）。
const COMPLETIONS_COMPAT_OFFERED = new Set([
  "supportsStore", "supportsDeveloperRole", "supportsReasoningEffort", "supportsUsageInStreaming",
  "supportsFinishReason", "maxTokensField", "requiresToolResultName", "requiresAssistantAfterToolResult",
  "requiresNonNullAssistantContent", "requiresToolsWithToolHistory", "requiresThinkingAsText",
  "requiresReasoningContentOnAssistantMessages", "thinkingFormat", "chatTemplateKwargs", "chatTemplateArgs",
  "supportsThinkingTokenBudget", "thinkingTokenBudgetField", "vllmPriority", "supportsStrictMode",
  "cacheControlFormat", "promptCacheKeyMode", "supportsLongCacheRetention",
]);
const ANTHROPIC_ONLY_COMPAT = new Set(["allowEmptySignature"]);

test("v35-① managedHarnessConfig：sm75-local(openai-completions) compat 键 ⊆ DSH COMPLETIONS offer（无 allowEmptySignature）", () => {
  const profile = { id: "p", port: 9000, args: ["/models/x", "--served-model-name", "arg-model", "--max-model-len", "131072"] };
  const def = { available: true, baseUrl: "http://10.0.0.5:40000/v1", models: ["m1"], name: "默认卡", hasKey: true, apiKey: "sk-fake-card-key" };
  for (const access of [def, null, { available: false, reason: "unconfigured" }]) {
    const cfg = managedHarnessConfig(profile, access);
    assert.equal(cfg.provider.api, "openai-completions", "sm75-local 协议固定为 openai-completions");
    assert.deepEqual(cfg.provider.compat, { supportsDeveloperRole: false, maxTokensField: "max_tokens" }, "compat 仅保留 openai-completions offer 键");
    for (const key of Object.keys(cfg.provider.compat)) {
      assert.ok(COMPLETIONS_COMPAT_OFFERED.has(key), `compat 键 ${key} 必须在 COMPLETIONS_COMPAT_GATE offer 集合内`);
      assert.ok(!ANTHROPIC_ONLY_COMPAT.has(key), `compat 不得含 anthropic-messages 专属键 ${key}`);
    }
    assert.equal("allowEmptySignature" in cfg.provider.compat, false, "不得写 allowEmptySignature（会触发 DSH 严格校验拒绝）");
    const patch = harnessPatch(cfg);
    const row = patch.find((e) => Array.isArray(e.insert)).insert.find((r) => r.id === "sm75-workbench");
    assert.deepEqual(row.config, cfg, "harnessPatch 的 sm75-workbench 配置与 managedHarnessConfig 同源");
  }
  assert.ok(!/compat:\s*\{[^}]*allowEmptySignature/.test(harnessSrc), "harness-config.mjs 不得向 compat 字面量写入 allowEmptySignature");
});

test("v35-② 诊断守门：sm75-workbench failure.reason 白名单含 llm-pi-ai:（DSH 目录校验错误回显字段/协议名，不含密钥）", () => {
  const line = workbenchPluginSrc.split("\n").find((l) => l.includes("failure.reason=message"));
  assert.ok(line, "failure.reason 赋值在册");
  assert.ok(workbenchPluginSrc.includes("Missing dependency|llm-pi-ai:"), "reason 白名单含 llm-pi-ai: 前缀");
  assert.ok(line.includes(".slice(0,200)"), "reason 截断 200 字符");
  assert.ok(workbenchPluginSrc.includes("stage = 'local-provider'") && workbenchPluginSrc.includes("ctx.settings.mutate('llm-pi-ai'"), "local-provider 阶段与 llm-pi-ai 写入在册");
  assert.ok(workbenchPluginSrc.includes("failed = true"), "失败态在册");
});
