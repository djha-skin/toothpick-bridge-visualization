import test from 'node:test';
import assert from 'node:assert/strict';
import {createInitialPopulation,createTopology,cutLengthFor,decodeGenome,deriveBridge,encodeGenome,validateBridge} from '../src/bridge.mjs';
import {createNextGeneration,evaluatePopulation} from '../src/genetics.mjs';
import {evaluateBridge} from '../src/truss.mjs';

test('deleting the seam to make a four-sided face fails even if every remaining stick is cuttable',()=>{
  const t=createTopology(), g=decodeGenome(t.baselineGenome);
  const seam=g.members.find(({a,b})=>g.faces.filter(face=>face.includes(a)&&face.includes(b)).length===2);
  const next=encodeGenome(g.nodes.map(p=>[p.x,p.y]),g.members.filter(m=>m!==seam).map(m=>[m.a,m.b]));
  const core=validateBridge(next,t);
  assert.ok(core.faces.some(f=>f.length===4));
  assert.ok(core.issues.includes('unsupported-cell'));
  assert.ok(!core.issues.includes('invalid-member-length'));
  assert.equal(evaluateBridge(next,t).valid,false);
});

test('ordinary seeded evolution has variable upper cells, only triangles and legal cut lengths',()=>{
  const t=createTopology({toothpickMm:57.15}),seed='toothpick-01';
  let population=createInitialPopulation(24,seed,t);
  for(let generation=1;generation<=5;generation++){
    const evaluations=evaluatePopulation(population,t);
    for(const {genome,result} of evaluations){
      const raw=decodeGenome(genome);
      assert.ok(raw.faces.every(f=>f.length===3));
      assert.ok(raw.members.every(m=>cutLengthFor(m.length,t.toothpickMm)!==null));
      assert.deepEqual(deriveBridge(genome,t).members,raw.members);
      assert.equal(result.valid,true);
      assert.equal(result.stickCount,raw.members.length);
    }
    if(generation===5) assert.ok(new Set(population.map(g=>g[0])).size>=3);
    else population=createNextGeneration(evaluations,t,{seed,generation});
  }
});
