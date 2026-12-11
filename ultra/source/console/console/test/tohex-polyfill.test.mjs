import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {polyfillScript, applyToHexPolyfill, POLYFILL_MARKER} from '../tohex-polyfill.mjs';

// Evaluate the polyfill in a sandbox whose Uint8Array lacks the proposal methods,
// so the implementation is exercised even on runtimes that ship them natively.
function sandbox() {
  const ctx = vm.createContext({});
  vm.runInContext('delete Uint8Array.prototype.toHex; delete Uint8Array.prototype.toBase64; delete Uint8Array.fromHex; delete Uint8Array.fromBase64;', ctx);
  const body = polyfillScript().replace(/^<script>/, '').replace(/<\/script>$/, '');
  vm.runInContext(body, ctx);
  return ctx;
}
const bytes = (ctx, arr) => vm.runInContext(`new Uint8Array([${arr.join(',')}])`, ctx);
const toHex = (ctx, arr) => bytes(ctx, arr).toHex();
const fromHex = (ctx, s) => Array.from(vm.runInContext(`Uint8Array.fromHex(${JSON.stringify(s)})`, ctx));
const toB64 = (ctx, arr, opts) => bytes(ctx, arr).toBase64(opts);
const fromB64 = (ctx, s, opts) => Array.from(vm.runInContext(`Uint8Array.fromBase64(${JSON.stringify(s)}, ${opts ? JSON.stringify(opts) : 'undefined'})`, ctx));
const ascii = s => Array.from(s, c => c.charCodeAt(0));

test('toHex emits lowercase two-char-per-byte including empty and high bytes', () => {
  const ctx = sandbox();
  assert.equal(toHex(ctx, []), '');
  assert.equal(toHex(ctx, [0]), '00');
  assert.equal(toHex(ctx, [255]), 'ff');
  assert.equal(toHex(ctx, [0, 1, 2, 15, 16, 255]), '0001020f10ff');
  assert.equal(toHex(ctx, [0xde, 0xad, 0xbe, 0xef]), 'deadbeef');
});

test('fromHex roundtrips, accepts uppercase, and rejects odd length / invalid chars / non-string', () => {
  const ctx = sandbox();
  assert.deepEqual(fromHex(ctx, ''), []);
  assert.deepEqual(fromHex(ctx, '0001020f10ff'), [0, 1, 2, 15, 16, 255]);
  assert.deepEqual(fromHex(ctx, 'DEADBEEF'), [0xde, 0xad, 0xbe, 0xef]);
  assert.deepEqual(fromHex(ctx, toHex(ctx, [0, 128, 255])), [0, 128, 255]);
  // Cross-realm: the polyfill throws the sandbox's SyntaxError, so match by name.
  assert.throws(() => fromHex(ctx, 'abc'), {name: 'SyntaxError'});
  assert.throws(() => fromHex(ctx, 'gg'), {name: 'SyntaxError'});
  assert.throws(() => fromHex(ctx, '0g'), {name: 'SyntaxError'});
  assert.throws(() => vm.runInContext('Uint8Array.fromHex(123)', ctx), {name: 'TypeError'});
});

test('toBase64 matches RFC 4648 vectors with padding, base64url and omitPadding', () => {
  const ctx = sandbox();
  const vectors = [['', ''], ['f', 'Zg=='], ['fo', 'Zm8='], ['foo', 'Zm9v'], ['foob', 'Zm9vYg=='], ['fooba', 'Zm9vYmE='], ['foobar', 'Zm9vYmFy']];
  for (const [text, expected] of vectors) assert.equal(toB64(ctx, ascii(text)), expected, text);
  assert.equal(toB64(ctx, ascii('foob'), {omitPadding: true}), 'Zm9vYg');
  assert.equal(toB64(ctx, [251, 239, 192]), '++/A');
  assert.equal(toB64(ctx, [251, 239, 192], {alphabet: 'base64url'}), '--_A');
});

test('fromBase64 roundtrips, decodes base64url, and rejects invalid characters', () => {
  const ctx = sandbox();
  for (const text of ['', 'f', 'fo', 'foo', 'foob', 'fooba', 'foobar']) {
    assert.deepEqual(fromB64(ctx, toB64(ctx, ascii(text))), ascii(text), text);
  }
  assert.deepEqual(fromB64(ctx, '--_A', {alphabet: 'base64url'}), [251, 239, 192]);
  assert.deepEqual(fromB64(ctx, 'Zm9vYg'), ascii('foob'));
  assert.throws(() => fromB64(ctx, '!!!!'), {name: 'SyntaxError'});
  assert.throws(() => fromB64(ctx, 'Zm9vYg==!'), {name: 'SyntaxError'});
  assert.throws(() => vm.runInContext('Uint8Array.fromBase64(123)', ctx), {name: 'TypeError'});
});

test('native implementations are never overridden', () => {
  const ctx = vm.createContext({});
  vm.runInContext('Uint8Array.prototype.toHex = function () { return "native-sentinel"; };', ctx);
  const body = polyfillScript().replace(/^<script>/, '').replace(/<\/script>$/, '');
  vm.runInContext(body, ctx);
  assert.equal(vm.runInContext('new Uint8Array([1]).toHex()', ctx), 'native-sentinel');
});

test('applyToHexPolyfill prepends into head once and refuses a missing head', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sm75-tohex-'));
  const dist = path.join(root, '@deepseek-ai/dsh-web-frontend/dist');
  fs.mkdirSync(dist, {recursive: true});
  const index = path.join(dist, 'index.html');
  try {
    fs.writeFileSync(index, '<!doctype html><html><head><meta charset="utf-8"><script type="module" src="./assets/x.js"></script></head><body></body></html>');
    assert.deepEqual(applyToHexPolyfill(root), {injected: true});
    const html = fs.readFileSync(index, 'utf8');
    assert.ok(html.includes(POLYFILL_MARKER));
    assert.ok(html.indexOf(POLYFILL_MARKER) < html.indexOf('type="module"'), 'polyfill must precede module scripts');
    assert.ok(html.indexOf(POLYFILL_MARKER) > html.indexOf('<head>'));
    assert.deepEqual(applyToHexPolyfill(root), {injected: false});
    assert.equal(fs.readFileSync(index, 'utf8'), html, 'idempotent reinstall must not duplicate');
    fs.writeFileSync(index, '<html><body>no head</body></html>');
    assert.throws(() => applyToHexPolyfill(root), /head anchor changed/);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});