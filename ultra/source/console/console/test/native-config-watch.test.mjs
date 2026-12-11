import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {applyNativeConfigWatch} from '../native-config-watch.mjs';

// 0.2.2 ships an equivalent ignored filter in watchConfig (allows the target file
// and its ancestors, ignores unrelated siblings), absorbing the 0.2.0
// sm75-exact-config-watch patch. The adapter is now a fail-closed assertion gate:
// it verifies the upstream filter is present and never rewrites the bundle.
const UPSTREAM = 'async function watchConfig(ctx, filename, options, refresh){const target=await findWatchRoot(filename);const {cwd:_cwd,ignored:_ignored,...watchOptions}=options;const watcher = watch(target.root, {\n\t\tawaitWriteFinish: true,\n\t\t...watchOptions,\n\t\tdepth: target.depth,\n\t\tignoreInitial: false,\n\t\tignored: (path) => {\n\t\t\tconst remainder = relative(resolve(path), target.filename);\n\t\t\treturn remainder === ".." || remainder.startsWith(`..${sep}`);\n\t\t}\n\t});return watcher;}';

test('native config watch asserts the upstream ignored filter without rewriting the bundle',()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'sm75-config-watch-'));
 const root=path.join(base,'@deepseek-ai/dsh-hmr');
 fs.mkdirSync(path.join(root,'lib'),{recursive:true});
 const pkg=path.join(root,'package.json'), file=path.join(root,'lib/index.js');
 fs.writeFileSync(pkg,JSON.stringify({version:'0.2.2-rc.5'}));
 fs.writeFileSync(file,UPSTREAM);
 try{
  applyNativeConfigWatch(base);
  const before=fs.readFileSync(file,'utf8');
  applyNativeConfigWatch(base);
  assert.equal(fs.readFileSync(file,'utf8'),before,'absorbed patch must not modify the bundle');

  // The upstream filter satisfies the deployment contract: the target file and its
  // ancestors stay observable (missing parents / atomic replacement), while
  // unrelated siblings — including a protected backup — are ignored.
  const target=path.join(base,'canonical/profiles/web/cordis.patch.yml');
  const ignored=p=>{const remainder=path.relative(path.resolve(p),target);return remainder==='..'||remainder.startsWith('..'+path.sep);};
  assert.equal(ignored(target),false);
  assert.equal(ignored(path.dirname(target)),false);
  assert.equal(ignored(path.join(base,'canonical')),false);
  assert.equal(ignored(target+'.private-backup'),true);
  assert.equal(ignored(path.join(base,'canonical','root-only-backup')),true);
  assert.equal(ignored(path.join(base,'canonical','unrelated/subdir/file')),true);

  fs.writeFileSync(pkg,'{"version":"unexpected"}');
  assert.throws(()=>applyNativeConfigWatch(base),/requires 0.2.2-rc.5/);
  fs.writeFileSync(pkg,'{"version":"0.2.2-rc.5"}');
  fs.writeFileSync(file,UPSTREAM.replace('const remainder = relative(resolve(path), target.filename);','const remainder = XXX;'));
  assert.throws(()=>applyNativeConfigWatch(base),/ignored filter anchor changed/);
  fs.writeFileSync(file,UPSTREAM.replace('return remainder === ".." || remainder.startsWith(`..${sep}`);','return false;'));
  assert.throws(()=>applyNativeConfigWatch(base),/ignored guard anchor changed/);
 }finally{fs.rmSync(base,{recursive:true,force:true});}
});