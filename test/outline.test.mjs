import test from 'node:test';
import assert from 'node:assert/strict';
import { circleJoint, createTopology, decodeGenome, deriveBridge, encodeGenome, makeCutList, outerOutline, repairCrowdedTips, validateBridge } from '../src/bridge.mjs';
import { countSticks, evaluatePopulation } from '../src/genetics.mjs';
import { evaluateBridge } from '../src/truss.mjs';
import { renderPopulation } from '../src/ui.mjs';

const topology=createTopology();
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

test('legal roof triangles do not receive hidden ties in count, cut list, display, or simulation',()=>{
  const {genome,roof1,roof2}=peaks();
  const core=validateBridge(genome,topology);
  assert.ok(core.valid,core.issues.join(','));
  const outline=outerOutline(core);
  assert.ok(outline.includes(roof1)&&outline.includes(roof2));
  const derived=deriveBridge(genome,topology);
  assert.equal(derived.braceCount,0);
  assert.deepEqual(derived.members,core.members);
  assert.equal(countSticks(genome,topology),core.members.length);
  const [evaluation]=evaluatePopulation([genome],topology);
  assert.equal(evaluation.result.stickCount,core.members.length);
  assert.equal(makeCutList(genome,topology).reduce((sum,c)=>sum+c.count,0),core.members.length);
  assert.equal(evaluation.result.stickLength,core.members.reduce((sum,m)=>sum+m.length,0));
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
    assert.equal((card.innerHTML.match(/<line /g)??[]).length,core.members.length);
    assert.match(card.attributes['aria-label'],new RegExp(core.members.length+' of 200 toothpicks'));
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
