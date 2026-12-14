import test from 'node:test';
import assert from 'node:assert/strict';
import { circleJoint, createTopology, decodeGenome, deriveBridge, encodeGenome, makeCutList, outerOutline, repairCrowdedTips, validateBridge } from '../src/bridge.mjs';
import { countSticks, evaluatePopulation } from '../src/genetics.mjs';
import { evaluateBridge } from '../src/truss.mjs';
import { renderPopulation } from '../src/ui.mjs';

const topology=createTopology({autoBrace:true});
function peaks(left=[45,45],right=[45,45]){
  const core=decodeGenome(topology.baselineGenome);
  const points=core.nodes.map(n=>[n.x,n.y]);
  const edges=core.members.map(m=>[m.a,m.b]);
  const at=x=>core.nodes.findIndex(n=>Math.abs(n.x-x)<.01&&n.y>0);
  const peak=(a,b,lengths)=>points.push(circleJoint(points[a],points[b],...lengths.map(mm=>mm/65)))-1;
  const root1=at(1.5),root2=at(2.5),root3=at(3.5);
  const roof1=peak(root1,root2,left),roof2=peak(root2,root3,right);
  edges.push([root1,roof1],[root2,roof1],[root2,roof2],[root3,roof2]);
  return {genome:encodeGenome(points,edges),roof1,roof2};
}

test('a one-stick triangular roof gap is braced and counted in the drawing, cut list and simulation',()=>{
  const {genome,roof1,roof2}=peaks();
  const core=validateBridge(genome,topology);
  assert.ok(core.valid,core.issues.join(','));
  const outline=outerOutline(core);
  assert.ok(outline.includes(roof1)&&outline.includes(roof2));
  const derived=deriveBridge(genome,topology);
  assert.equal(derived.braceCount,1);
  assert.equal(derived.faces.length,core.faces.length+1);
  assert.ok(derived.faces.every(face=>face.length===3));
  const brace=derived.members.find(({a,b})=>a===roof1&&b===roof2);
  assert.equal(brace.length,1);
  assert.deepEqual(derived.nodes,core.nodes);
  assert.equal(decodeGenome(genome).members.length,core.members.length);
  assert.equal(countSticks(genome,topology),core.members.length+1);
  const [evaluation]=evaluatePopulation([genome],topology);
  assert.equal(evaluation.result.stickCount,core.members.length+1);
  assert.equal(makeCutList(genome,topology).reduce((sum,c)=>sum+c.count,0),core.members.length+1);
  assert.ok(Math.abs(evaluation.result.stickLength-core.members.reduce((sum,m)=>sum+m.length,0)-1)<1e-9);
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
    assert.equal((card.innerHTML.match(/<line /g)??[]).length,core.members.length+1);
    assert.match(card.attributes['aria-label'],new RegExp((core.members.length+1)+' of 200 toothpicks'));
  } finally {
    if(oldDocument===undefined) delete globalThis.document;
    else globalThis.document=oldDocument;
  }
});

test('outer tips too close for use are still rejected when no legal repair fits',()=>{
  const {genome}=peaks([63,29],[29,63]);
  const core=validateBridge(genome,topology);
  assert.deepEqual(core.issues,['crowded-outline-tips']);
  assert.equal(repairCrowdedTips(genome,topology),null);
  assert.equal(evaluateBridge(genome,topology).valid,false);
});

test('the pass skips over-budget and off-size braces without changing the genome',()=>{
  const {genome}=peaks();
  const cap=createTopology({maxSticks:35,autoBrace:true});
  const off=createTopology();
  assert.equal(off.autoBrace,false);
  assert.equal(deriveBridge(genome,off).braceCount,0);
  assert.equal(deriveBridge(genome,cap).braceCount,0);
  assert.equal(deriveBridge(genome,topology).braceCount,1);
  assert.equal(deriveBridge(genome,cap).braceCount,0);
  assert.equal(deriveBridge(genome,off).braceCount,0);
  const offSize=peaks([45,44],[44,45]).genome;
  assert.ok(validateBridge(offSize,topology).valid);
  assert.equal(deriveBridge(offSize,topology).braceCount,0);
});

// A five-panel half-span gives 52 mm roof pitches. Two crowns on the
// first and third pitches leave three outline edges between the two tips.
function wideNotch(long, short) {
  const pitch=52/65;
  const points=[[0,0],[8,0],[4,0]], edges=[], deck=[0], roof=[];
  for(let i=1;i<10;i++) deck.push(i===5?2:points.push([i*pitch,0])-1);
  deck.push(1);
  for(let i=0;i<10;i++){
    const apex=circleJoint(points[deck[i]],points[deck[i+1]],45/65,45/65);
    roof.push(points.push(apex)-1);
    edges.push([deck[i],deck[i+1]],[deck[i],roof[i]],[deck[i+1],roof[i]]);
    if(i) edges.push([roof[i-1],roof[i]]);
  }
  const peak=(a,b,l,r)=>points.push(circleJoint(points[a],points[b],l/65,r/65))-1;
  const left=peak(roof[1],roof[2],long,short), right=peak(roof[3],roof[4],short,long);
  edges.push([roof[1],left],[roof[2],left],[roof[3],right],[roof[4],right]);
  return {genome:encodeGenome(points,edges),left,right};
}

test('a short chord across a larger gap is not itself a legal brace',()=>{
  const {genome,left,right}=wideNotch(64,38);
  const raw=validateBridge(genome,topology);
  assert.ok(raw.valid,raw.issues.join(','));
  const dx=raw.nodes[right].x-raw.nodes[left].x;
  assert.ok(Math.abs(dx*65-53)<.019);
  const expanded=deriveBridge(genome,topology);
  assert.equal(expanded.braceCount,0);
});

test('the pass repeats only after a legal closure exposes another triangular gap',()=>{
  const {genome,left,right}=wideNotch(65,39);
  const raw=validateBridge(genome,topology);
  assert.ok(raw.valid,raw.issues.join(','));
  assert.equal(raw.outline.indexOf(right)-raw.outline.indexOf(left),3);
  const expanded=deriveBridge(genome,topology);
  assert.equal(expanded.braceCount,2);
  assert.ok(expanded.members.some(({a,b})=>a===left&&b===right));
  assert.equal(expanded.faces.length,raw.faces.length+2);
  assert.ok(expanded.faces.every(face=>face.length===3));
  const oneLeft=createTopology({maxSticks:raw.members.length+1,autoBrace:true});
  const limited=deriveBridge(genome,oneLeft);
  assert.equal(limited.braceCount,1);
  assert.ok(!limited.members.some(({a,b})=>a===left&&b===right));
});
