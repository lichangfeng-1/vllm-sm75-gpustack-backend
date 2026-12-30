/**
 * SM75 panel build-time patch (v53): normalize PTC binding no-arg calls.
 *
 * Upstream rc.4 @deepseek-ai/dsh-ptc-runtime-node wraps every PTC tool binding as
 * `value: async (args) => { ... snapshotPtcJsonValue(args) ... }`. Calling a tool
 * inside `run_code` without arguments makes `args === undefined`, which the
 * lossless-JSON snapshot rejects ("binding arguments must be lossless JSON").
 * This patch only defaults `undefined` to `{}` at the wrapper entry (before any
 * snapshot), leaving every other value (null/NaN/function/Date/cyclic/...)
 * on the original validation path. Applied to both the stateless and persistent
 * process workers; the host-side decode check in lib/index.js is unchanged
 * because `{}` round-trips through encode/decode as `{}`.
 *
 * Usage: node /opt/sm75-workbench/console/patch-ptc-args.mjs [harness_node_modules_dir]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const PTC_ARG_PATCH_MARK = '/* SM75 v53: undefined args -> {} */';
export const PTC_ARG_NORMALIZE_MARK = 'value: async (args = {}) => {';

const OLD_WRAPPER = 'value: async (args) => {';
const NEW_WRAPPER = `value: async (args = {}) => { ${PTC_ARG_PATCH_MARK}`;
const PACKAGE_REL = '@deepseek-ai/dsh-ptc-runtime-node/lib';
const TARGET_FILES = ['process.js', 'persistent-process.js'];

/** Pure, idempotent source patch. Throws on unexpected shapes instead of guessing. */
export function repairPtcArgsSource(source) {
  const text = String(source ?? '');
  const oldCount = (text.match(/value: async \(args\) => \{/g) || []).length;
  const newCount = (text.match(/value: async \(args = \{\}\) => \{/g) || []).length;
  if (oldCount === 0 && newCount === 1 && text.includes(PTC_ARG_PATCH_MARK)) {
    return { changed: false, source: text };
  }
  if (oldCount !== 1 || newCount !== 0) {
    throw new Error(`unexpected PTC binding wrapper shape (old=${oldCount}, patched=${newCount})`);
  }
  if (!text.includes('snapshotPtcJsonValue(args)')) {
    throw new Error('PTC binding wrapper no longer calls snapshotPtcJsonValue(args); refusing to patch');
  }
  const updated = text.replace(OLD_WRAPPER, NEW_WRAPPER);
  return { changed: true, source: updated };
}

/** Patch process.js + persistent-process.js under a harness node_modules dir. */
export function patchPtcArgsTree(nodeModulesDir, { fsImpl = fs } = {}) {
  const base = path.join(nodeModulesDir, PACKAGE_REL);
  const results = [];
  for (const name of TARGET_FILES) {
    const file = path.join(base, name);
    const before = fsImpl.readFileSync(file, 'utf8');
    const repaired = repairPtcArgsSource(before);
    if (repaired.changed) fsImpl.writeFileSync(file, repaired.source);
    results.push({
      file,
      changed: repaired.changed,
      sha256: crypto.createHash('sha256').update(fsImpl.readFileSync(file)).digest('hex'),
    });
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] || '/opt/harness/node_modules';
  const results = patchPtcArgsTree(dir);
  for (const item of results) console.log(`PTC_ARG_PATCH ${path.basename(item.file)} changed=${item.changed} sha256=${item.sha256}`);
  console.log('PTC_ARG_PATCH_OK');
}
