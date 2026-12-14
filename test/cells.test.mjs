import test from 'node:test';
import assert from 'node:assert/strict';
import {createInitialPopulation,createTopology,decodeGenome,deriveBridge,validateBridge} from '../src/bridge.mjs';
import {createNextGeneration,evaluatePopulation,rankEvaluations} from '../src/genetics.mjs';
import {evaluateBridge} from '../src/truss.mjs';
import {createRunSnapshot,validateRunSnapshot} from '../src/persistence.mjs';

const topology=createTopology();
function grid(rows){
  const points=[[0,0],[8000,0],[4000,0]], cells=[], edges=[];
  for(let y=0;y<rows;y++){
    const row=[];
    for(let x=0;x<17;x++){
      const i=y===0&&[0,16,8].includes(x)?[0,16,8].indexOf(x):points.push([500*x,500*y])-1;
      row.push(i);
      if(x) edges.push([row[x-1],i]);
      if(y) edges.push([cells[y-1][x],i]);
      if(y&&x&&!(x===8&&y===1)) edges.push([cells[y-1][x-1],i]);
    }
    cells.push(row);
  }
  return Uint16Array.from([points.length,...points.flat(),...edges.flat()]);
}

test('actual face walk recognizes a braced 4-sided cell and a raw diagonal stays missing',()=>{
  const genome=grid(3), core=validateBridge(genome,topology);
  assert.ok(core.valid,core.issues.join(','));
  assert.equal(core.faces.filter(f=>f.length===4).length,1);
  assert.ok(core.faces.some(f=>f.length===3));
  assert.deepEqual(deriveBridge(genome,topology).members,decodeGenome(genome).members);
  const testResult=evaluateBridge(genome,topology);
  assert.equal(testResult.valid,true);
  assert.equal(testResult.stickCount,core.members.length);
  assert.ok(testResult.maxStableLoadKg>0);
});

test('a quadrilateral that folds without a failure is unfit despite legal geometry',()=>{
  const genome=grid(2), core=validateBridge(genome,topology);
  assert.ok(core.valid,core.issues.join(','));
  assert.equal(core.faces.filter(f=>f.length===4).length,1);
  const result=evaluateBridge(genome,topology);
  assert.equal(result.valid,false);
  assert.match(result.collapseReason,/singular|unstable/);
  assert.equal(result.maxStableLoadKg,0);
  assert.equal(result.events.length,0);
  const evals=evaluatePopulation([genome,grid(3)],topology);
  assert.equal(rankEvaluations(evals)[0].index,1);
});

test('ordinary seeded evolution produces load-bearing quadrilateral designs without injected members',()=>{
  const seed='toothpick-01';
  let population=createInitialPopulation(24,seed,topology);
  for(let generation=1;generation<=5;generation++){
    const scored=evaluatePopulation(population,topology);
    assert.ok(scored.filter(e=>e.result.valid).length>=18);
    if(generation===5){
      const candidates=scored.filter(e=>e.result.valid&&decodeGenome(e.genome).faces.some(f=>f.length===4));
      assert.ok(candidates.length>=2);
      assert.ok(candidates.every(e=>e.result.stickCount===decodeGenome(e.genome).members.length&&e.result.maxStableLoadKg>0));
    } else population=createNextGeneration(scored,topology,{seed,generation});
  }
});

test('legal fitness-model saves load under the new geometry and are scored with encoded sticks only',()=>{
  const genome=topology.baselineGenome;
  const snapshot=createRunSnapshot({seed:'legacy',generation:1,population:[genome],
    testedCount:0,selectedIndex:0,progress:0,history:[]},{},topology);
  snapshot.schemaVersion=9;snapshot.modelVersion='freeform-spaced-tips-fitness-v6';
  const restored=validateRunSnapshot(snapshot,topology);
  assert.deepEqual(restored.population,[genome]);
  assert.equal(evaluateBridge(restored.population[0],topology).stickCount,decodeGenome(genome).members.length);
});

test('a bounded five-sided cell is rejected, not mistaken for a triangle cycle',()=>{
  const genome=grid(3), [n]=genome, start=1+2*n;
  const core=decodeGenome(genome);
  const left=core.nodes.findIndex(p=>p.x===3.5&&p.y===0);
  const top=core.nodes.findIndex(p=>p.x===3.5&&p.y===.5);
  const words=[...genome.slice(0,start)];
  for(let i=start;i<genome.length;i+=2){
    const [a,b]=genome.slice(i,i+2);
    if(a===left&&b===top||a===top&&b===left) continue;
    words.push(a,b);
  }
  const merged=Uint16Array.from(words);
  assert.ok(decodeGenome(merged).faces.some(face=>face.length===5));
  assert.ok(validateBridge(merged,topology).issues.includes('unsupported-cell'));
});
