import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPopulation, createTopology, crossoverGraphs, decodeGenome, genomeKey, validateBridge, mutateGraph } from '../src/bridge.mjs';
import { createRandom } from '../src/random.mjs';

test('span, supports and center load stay fixed while graph size and layout vary', () => {
  const topology = createTopology();
  const population=createInitialPopulation(24,'bridge-seed-42',topology);
  assert.deepEqual(population,createInitialPopulation(24,'bridge-seed-42',topology));
  assert.notDeepEqual(population,createInitialPopulation(24,'bridge-seed-43',topology));
  assert.equal(new Set(population.map(genomeKey)).size,24);
  const geometry=population.map(g=>validateBridge(g,topology));
  assert.ok(new Set(geometry.map(g=>g.nodes.length)).size>=3);
  assert.ok(new Set(geometry.map(g=>g.stickCount)).size>=3);
  for(const g of geometry) {
    assert.equal(g.valid,true,g.issues.join(', '));
    assert.deepEqual([topology.supports.left.node,topology.supports.right.node,topology.loadNode].map(i=>[g.nodes[i].x,g.nodes[i].y]),[[0,0],[8,0],[4,0]]);
    assert.ok(g.members.every(m=>m.length>0&&m.length<=1));
    assert.ok(g.stickCount<=500);
    assert.ok(g.loadReachable);
  }
  assert.ok(geometry.some(g=>new Set(g.nodes.slice(3).map(p=>p.y)).size>12));
});

test('mutations insert and remove joints and produce playable triangle graphs', () => {
  const topology=createTopology();
  const random=createRandom('topology-stress');
  let genome=topology.baselineGenome, grew=false, shrank=false;
  for(let i=0;i<100;i++){
    const next=mutateGraph(genome,topology,random,.4);
    const result=validateBridge(next,topology);
    assert.equal(result.valid,true,result.issues.join(', '));
    if(next[0]>genome[0]) grew=true;
    if(next[0]<genome[0]) shrank=true;
    genome=next;
  }
  assert.ok(grew&&shrank);
});

test('invalid boundary, malformed vectors and budgets are rejected', () => {
  const topology=createTopology(), baseline=topology.baselineGenome;
  assert.throws(()=>createTopology({span:9}),/fixed at 8/);
  assert.throws(()=>createTopology({maxSticks:501}),/between 39 and 500/);
  assert.throws(()=>decodeGenome(new Uint16Array(1)),/Expected/);
  assert.throws(()=>decodeGenome([1.5]),/integer/);
  assert.ok(validateBridge(baseline,{...topology,maxSticks:38}).issues.includes('over-budget'));
  const wrong=baseline.slice();wrong[1]=10;
  assert.ok(validateBridge(wrong,topology).issues.includes('invalid-boundary'));
});

test('crossover inherits a compatible joint coordinate from the second parent', () => {
  const topology=createTopology(), first=topology.baselineGenome, second=first.slice();
  second[8]+=40; // first non-anchor x coordinate
  assert.equal(validateBridge(second,topology).valid,true);
  const child=crossoverGraphs(first,second,topology,()=>.1);
  assert.equal(validateBridge(child,topology).valid,true);
  assert.equal(child[8],first[8]+20);
});
