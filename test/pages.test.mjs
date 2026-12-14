import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const helper=fileURLToPath(new URL('../scripts/stage-pages.py',import.meta.url));

test('Pages stages a complete commit-specific graph and retains earlier assets', () => {
  const temp=mkdtempSync(join(tmpdir(),'bridge-pages-test-'));
  try {
    const repo=join(temp,'source'), pages=join(temp,'pages');
    mkdirSync(join(repo,'src','nested'),{recursive:true}); mkdirSync(pages);
    const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
    git('init','-q');
    const write=(path,value)=>writeFileSync(join(repo,path),value);
    const stage=(ref)=>execFileSync('python3',[helper,ref,pages],{cwd:repo,encoding:'utf8'}).trim();
    const commit=()=>{
      git('add','.');
      git('-c','user.name=Test','-c','user.email=test@example.org','-c','commit.gpgsign=false','commit','-qm','fixture');
      return git('rev-parse','HEAD');
    };
    const shell='<html><link rel="icon" href="favicon.svg"><link rel="stylesheet" href="styles.css"><script type="module" src="src/main.mjs"></script></html>';
    const main="import './nested/geometry.mjs'; new Worker(new URL('./evaluation-worker.mjs', import.meta.url), {type:'module'});";
    write('index.html',shell);write('src/main.mjs',main);write('src/evaluation-worker.mjs',"import './nested/geometry.mjs';");
    write('src/nested/geometry.mjs','export const graph = 1;');
    write('styles.css','body {}');write('favicon.svg','<svg/>');write('PRIVATE.txt','never publish');
    const first=commit();assert.equal(stage('HEAD'),first);
    write('src/nested/geometry.mjs','export const graph = 2;');
    const second=commit();assert.equal(stage('HEAD'),second);assert.equal(stage('HEAD'),second);
    const index=readFileSync(join(pages,'index.html'),'utf8');
    const read=(version,file)=>readFileSync(join(pages,'releases',version,file),'utf8');
    for (const path of ['styles.css','favicon.svg','src/main.mjs']) assert.ok(index.includes('./releases/'+second+'/'+path));
    assert.ok(index.includes('data-build="'+second+'"'));
    assert.equal(read(first,'src/nested/geometry.mjs'),'export const graph = 1;');
    assert.equal(read(second,'src/nested/geometry.mjs'),'export const graph = 2;');
    assert.equal(read(second,'src/main.mjs'),main);
    assert.equal(read(second,'src/evaluation-worker.mjs'),"import './nested/geometry.mjs';");
    assert.equal(existsSync(join(pages,'releases',second,'PRIVATE.txt')),false);
    assert.equal(readFileSync(join(repo,'index.html'),'utf8'),shell);
    assert.ok(existsSync(join(pages,'.nojekyll')));
    writeFileSync(join(pages,'releases',second,'styles.css'),'tampered');
    assert.throws(()=>stage('HEAD'),/refusing to rewrite/);
  } finally {rmSync(temp,{recursive:true,force:true});}
});
