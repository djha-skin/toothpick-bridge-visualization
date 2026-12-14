import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPopulation, createTopology, crossoverGraphs, decodeGenome, genomeKey, MIN_MEMBER_LENGTH, validateBridge, mutateGraph } from '../src/bridge.mjs';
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
    assert.ok(g.members.every(m=>m.length>=MIN_MEMBER_LENGTH&&m.length<=1+1e-9));
    assert.ok(g.stickCount<=200);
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
  assert.throws(()=>createTopology({maxSticks:201}),/between 31 and 200/);
  assert.throws(()=>decodeGenome(new Uint16Array(1)),/Expected/);
  assert.throws(()=>decodeGenome([1.5]),/integer/);
  assert.ok(validateBridge(baseline,{...topology,maxSticks:38}).issues.includes('over-budget'));
  const wrong=baseline.slice();wrong[1]=10;
  assert.ok(validateBridge(wrong,topology).issues.includes('invalid-boundary'));
});

test('crossover inherits a compatible joint coordinate from the second parent', () => {
  const topology=createTopology(), first=topology.baselineGenome, second=first.slice();
  second[7]+=40; // first non-anchor x coordinate
  assert.equal(validateBridge(second,topology).valid,true);
  const child=crossoverGraphs(first,second,topology,()=>.1);
  assert.equal(validateBridge(child,topology).valid,true);
  assert.equal(child[7],first[7]+20);
});

test('a triangulated base can use the eight-interval minimum at the full stick length', () => {
  const topology=createTopology({maxSticks:31});
  const g=validateBridge(topology.baselineGenome,topology);
  assert.equal(g.valid,true,g.issues.join(', '));
  assert.equal(g.nodes.filter(n=>n.y===0).length,9);
  assert.equal(g.stickCount,31);
  assert.ok(g.members.some(m=>m.length===1));
});

test('the inclusive boundary accepts a 0.400 stick and rejects 0.399', () => {
  const topology=createTopology();
  const {nodes,members,triangles}=decodeGenome(topology.baselineGenome);
  const neighbor=nodes.findIndex(n=>n.x===.8&&n.y===0);
  const apex=triangles.find(t=>t.includes(0)&&t.includes(neighbor)).find(i=>i!==0&&i!==neighbor);
  const k=nodes.length;
  const edges=members.filter(m=>!(m.a===0&&m.b===neighbor)).map(m=>[m.a,m.b]);
  edges.push([0,k],[k,neighbor],[k,apex]);
  const build=x=>Uint16Array.from([k+1,...nodes.flatMap(n=>[n.x*1000,n.y*1000].map(Math.round)),x,0,...edges.flat()]);
  const ok=validateBridge(build(400),topology);
  assert.equal(ok.valid,true,ok.issues.join(', '));
  assert.equal(ok.members.find(m=>m.a===0&&m.b===k).length,.4);
  assert.ok(validateBridge(build(399),topology).issues.includes('invalid-member-length'));
});

test('removing a base edge or lifting a base joint is rejected', () => {
  const topology=createTopology();
  const g=topology.baselineGenome;
  const count=g[0], start=1+2*count, pairs=[];
  for(let i=start;i<g.length;i+=2) if(g[i]!==0||g[i+1]!==3) pairs.push(g[i],g[i+1]);
  const broken=Uint16Array.from([...g.slice(0,start),...pairs]);
  assert.ok(validateBridge(broken,topology).issues.includes('broken-triangulated-base'));
  const lifted=g.slice();
  lifted[2+2*3]=50;
  assert.ok(validateBridge(lifted,topology).issues.includes('broken-triangulated-base'));
});

test('a mesh at the full budget validates without counting shared triangle edges twice', () => {
  const points=[[0,0],[8000,0],[4000,0]], rows=[];
  const edges=[];
  for(let y=0;y<4;y++){
    const row=[];
    for(let x=0;x<(y===3?20:21);x++){
      const k=y===0&&[0,20,10].includes(x) ? [0,20,10].indexOf(x) : points.push([400*x,400*y])-1;
      row.push(k);
      if(x) edges.push([row[x-1],k]);
      if(y) edges.push([rows[y-1][x],k]);
      if(x&&y) edges.push([rows[y-1][x-1],k]);
    }
    rows.push(row);
  }
  const genome=Uint16Array.from([points.length,...points.flat(),...edges.flat()]);
  const g=validateBridge(genome,createTopology());
  assert.equal(g.valid,true,g.issues.join(', '));
  assert.equal(g.stickCount,200);
  assert.equal(g.nodes.length,83);
  assert.ok(g.triangles.length*3 > g.stickCount);
  assert.ok(validateBridge(genome,createTopology({maxSticks:199})).issues.includes('over-budget'));
  const excess=Uint16Array.from([...genome,rows[3][18],rows[2][19]]);
  assert.equal(validateBridge(excess,createTopology()).valid,false);
});

test('a near-flat brace is rejected even with legal stick lengths', () => {
  const topology=createTopology(), genome=topology.baselineGenome.slice();
  const {nodes}=decodeGenome(genome);
  const firstPeak=nodes.findIndex(node=>node.y>0);
  genome[2+2*firstPeak]=60;
  const result=validateBridge(genome,topology);
  assert.ok(result.issues.includes('sliver-triangle'));
  assert.ok(!result.issues.includes('invalid-member-length'));
});
