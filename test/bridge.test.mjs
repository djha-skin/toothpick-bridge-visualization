import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPopulation, createTopology, crossoverGraphs, decodeGenome, encodeGenome, circleJoint, cutLengthFor, makeCutList, genomeKey, MIN_MEMBER_LENGTH, validateBridge, mutateGraph } from '../src/bridge.mjs';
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
    assert.ok(g.members.every(m=>cutLengthFor(m.length,topology.toothpickMm)!==null));
    assert.ok(g.stickCount<=200);
    assert.ok(g.loadReachable);
  }
  assert.ok(new Set(geometry.flatMap(g=>g.nodes.filter(p=>p.y>0).map(p=>p.y))).size>12);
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
  assert.ok(validateBridge(baseline,{...topology,maxSticks:30}).issues.includes('over-budget'));
  const wrong=baseline.slice();wrong[1]=10;
  assert.ok(validateBridge(wrong,topology).issues.includes('invalid-boundary'));
});

test('crossover can inherit compatible constructed joint positions',()=>{
  const t=createTopology(), first=t.baselineGenome, g=decodeGenome(first);
  const p=circleJoint([0,0],[1,0],45/65,44/65);
  const second=encodeGenome(g.nodes.map(({x,y})=>y===0?[x,y]:[Math.floor(x)+p[0],p[1]]),g.members.map(m=>[m.a,m.b]));
  assert.ok(validateBridge(second,t).valid);
  assert.deepEqual(crossoverGraphs(first,second,t,()=>.1),second);
});

test('a triangulated base can use the eight-interval minimum at the full stick length', () => {
  const topology=createTopology({maxSticks:31});
  const g=validateBridge(topology.baselineGenome,topology);
  assert.equal(g.valid,true,g.issues.join(', '));
  assert.equal(g.nodes.filter(n=>n.y===0).length,9);
  assert.equal(g.stickCount,31);
  assert.ok(g.members.some(m=>m.length===1));
});

test('whole millimeter cuts and fractional full lengths are treated differently',()=>{
  assert.equal(cutLengthFor(.4,65),26);
  assert.equal(cutLengthFor(25.99/65-.0005,65),null);
  assert.equal(cutLengthFor(.4,63.5),null);
  assert.equal(cutLengthFor(26/63.5,63.5),26);
  assert.equal(cutLengthFor(44.2/63.5,63.5),null);
  assert.equal(cutLengthFor(1,63.5),63.5);
  const topology=createTopology({toothpickMm:63.5});
  assert.ok(makeCutList(topology.baselineGenome,topology).some(c=>c.mm===63.5&&c.full));
  const wrong=topology.baselineGenome.slice();
  wrong[2+2*9]+=30;
  assert.ok(validateBridge(wrong,topology).issues.includes('invalid-member-length'));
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
  const points=[[0,0],[8,0],[4,0]], rows=[];
  const edges=[];
  for(let y=0;y<4;y++){
    const row=[];
    for(let x=0;x<(y===3?20:21);x++){
      const k=y===0&&[0,20,10].includes(x) ? [0,20,10].indexOf(x) : points.push([.4*x,(40/75)*y])-1;
      row.push(k);
      if(x) edges.push([row[x-1],k]);
      if(y) edges.push([rows[y-1][x],k]);
      if(x&&y) edges.push([rows[y-1][x-1],k]);
    }
    rows.push(row);
  }
  const genome=encodeGenome(points,edges);
  const g=validateBridge(genome,createTopology({toothpickMm:75}));
  assert.equal(g.valid,true,g.issues.join(', '));
  assert.equal(g.stickCount,200);
  assert.equal(g.nodes.length,83);
  assert.ok(g.triangles.length*3 > g.stickCount);
  assert.ok(validateBridge(genome,createTopology({maxSticks:199,toothpickMm:75})).issues.includes('over-budget'));
  const excess=Uint16Array.from([...genome,rows[3][18],rows[2][19]]);
  assert.equal(validateBridge(excess,createTopology()).valid,false);
});

test('a near-flat brace is rejected even with legal manufactured lengths',()=>{
  const topology=createTopology({toothpickMm:63.5}), g=decodeGenome(topology.baselineGenome);
  const p=circleJoint([0,0],[1,0],32/63.5,32/63.5);
  const genome=encodeGenome(g.nodes.map(({x,y})=>y===0?[x,y]:[x,p[1]]),g.members.map(m=>[m.a,m.b]));
  const result=validateBridge(genome,topology);
  assert.ok(result.issues.includes('sliver-triangle'));
  assert.ok(!result.issues.includes('invalid-member-length'));
});
