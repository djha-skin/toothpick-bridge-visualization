import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPopulation, createTopology, decodeGenome, deriveBridge, outerOutline, validateBridge } from '../src/bridge.mjs';
import { countSticks, evaluatePopulation } from '../src/genetics.mjs';
import { evaluateBridge } from '../src/truss.mjs';
import { renderPopulation } from '../src/ui.mjs';

const topology=createTopology();
function peaks(first=[2.4,.96],second=[3.2,.96]){
  const core=decodeGenome(topology.baselineGenome);
  const points=core.nodes.map(n=>[Math.round(n.x*1000),Math.round(n.y*1000)]);
  const edges=core.members.map(m=>[m.a,m.b]);
  const roofAt=x=>core.nodes.findIndex(n=>Math.abs(n.x-x)<.01&&n.y>0);
  const roof1=points.push(first.map(x=>Math.round(x*1000)))-1;
  const roof2=points.push(second.map(x=>Math.round(x*1000)))-1;
  edges.push([roofAt(2),roof1],[roofAt(2.8),roof1],[roofAt(2.8),roof2],[roofAt(3.6),roof2]);
  return {genome:Uint16Array.from([points.length,...points.flat(),...edges.flat()]),roof1,roof2};
}

test('two external peaks get a straight shared bar across the lower joint',()=>{
  const {genome,roof1,roof2}=peaks();
  const core=validateBridge(genome,topology);
  assert.ok(core.valid,core.issues.join(','));
  const outline=outerOutline(core);
  assert.ok(outline.includes(roof1)&&outline.includes(roof2));
  const derived=deriveBridge(genome,topology);
  const roofTie=derived.members.find(m=>m.reinforcement && [m.a,m.b].includes(roof1) && [m.a,m.b].includes(roof2));
  assert.ok(roofTie);
  assert.ok(Math.abs(roofTie.length-.8)<1e-9);
  assert.equal(deriveBridge(genome.slice(),topology).members.length,derived.members.length);
  assert.deepEqual(deriveBridge(genome.slice(),topology).members,derived.members);
  assert.equal(countSticks(genome,topology),derived.members.length);
  assert.equal(evaluateBridge(genome,topology).stickCount,derived.members.length);
  const [evaluation]=evaluatePopulation([genome],topology);
  assert.equal(evaluation.result.stickCount,derived.members.length);
  assert.ok(evaluation.result.events.some(e=>e.memberForces.some(f=>f.id===roofTie.id)));
  assert.ok(derived.members.length>core.members.length);
  const element=()=>({
    children:[], dataset:{}, attributes:{},
    append(item){this.children.push(item);},
    replaceChildren(...items){this.children=items;},
    setAttribute(name,value){this.attributes[name]=value;},
  });
  const container=element();
  const oldDocument=globalThis.document;
  globalThis.document={createElement:element,createDocumentFragment:element};
  try {
    renderPopulation(container,element(),[evaluation],topology);
    const card=container.children[0].children[0];
    assert.equal((card.innerHTML.match(/<line /g)??[]).length,derived.members.length);
    assert.match(card.attributes['aria-label'],new RegExp(derived.members.length+' of 200 toothpicks'));
  } finally {
    if(oldDocument===undefined) delete globalThis.document;
    else globalThis.document=oldDocument;
  }
});
test('outline bars obey length, uniqueness, visibility and the configured budget',()=>{
  const {genome,roof1,roof2}=peaks([2.28,.96],[3.32,.96]);
  const core=validateBridge(genome,topology);
  assert.ok(core.valid,core.issues.join(','));
  const derived=deriveBridge(genome,topology);
  assert.ok(!derived.members.some(m=>[m.a,m.b].includes(roof1)&&[m.a,m.b].includes(roof2)));
  assert.ok(derived.members.every(m=>m.length>=.4-1e-9&&m.length<=1+1e-9));
  assert.equal(new Set(derived.members.map(m=>m.id)).size,derived.members.length);
  const budget={...topology,maxSticks:core.members.length};
  assert.equal(deriveBridge(genome,budget).members.length,budget.maxSticks);
  // A straight segment already split by a joint may not be placed over it.
  const baseline=deriveBridge(topology.baselineGenome,topology);
  assert.ok(!baseline.members.some(m=>m.reinforcement &&
    baseline.nodes[m.a].y===0 && baseline.nodes[m.b].y===0));
});


test('seeded outlines can span several vertices without crossing the existing geometry',()=>{
  const population=createInitialPopulation(24,'toothpick-01',topology);
  const direction=(a,b,p)=>(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
  let multi=false;
  for(const genome of population){
    const g=deriveBridge(genome,topology);
    const right=g.outline.indexOf(1), top=g.outline.slice(right).concat(0);
    for(const m of g.members.filter(e=>e.reinforcement)){
      assert.ok(top.includes(m.a)&&top.includes(m.b));
      if(Math.abs(top.indexOf(m.a)-top.indexOf(m.b))>2) multi=true;
      const a=g.nodes[m.a], b=g.nodes[m.b];
      for(const n of g.members){
        const c=g.nodes[n.a], d=g.nodes[n.b];
        const proper=direction(a,b,c)*direction(a,b,d)<-1e-12 &&
          direction(c,d,a)*direction(c,d,b)<-1e-12;
        assert.equal(proper,false);
      }
    }
  }
  assert.ok(multi,'at least one roof tie skips multiple original outline joints');
});
