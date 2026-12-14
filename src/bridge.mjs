import { createRandom, randomInt } from './random.mjs';

export const DEFAULT_BRIDGE_CONFIG = Object.freeze({span:8,maxSticks:200});
export const MAX_MEMBER_COUNT = 200;
export const MAX_MEMBER_LENGTH = 1;
const Q = 1000;
export const MIN_MEMBER_LENGTH = .4;
const GEOMETRY_EPSILON = 1e-9;
const MIN_JOINT_SPACING = .06;
const MIN_ANGLE_SINE = Math.sin(Math.PI / 15); // 12°: reject nearly flat braces.
const MAX_Y = 2.4;
const MAX_NODES = Math.floor((MAX_MEMBER_COUNT + 3) / 2);
export const MAX_GENOME_LENGTH = 1 + 2 * MAX_NODES + 2 * MAX_MEMBER_COUNT;
const fixed = [[0,0],[8,0],[4,0]];
const edgeKey = (a,b) => Math.min(a,b)*MAX_NODES + Math.max(a,b);
const cross = (a,b,c) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);

function encode(points, edges) {
  return Uint16Array.from([points.length,...points.flatMap(p=>p.map(x=>Math.round(x*Q))),
    ...edges.map(([a,b])=>[Math.min(a,b),Math.max(a,b)]).sort((a,b)=>edgeKey(...a)-edgeKey(...b)).flat()]);
}

function seedGraph(random, fixedIntervals = null) {
  const points = fixed.map(p=>p.slice());
  // Five to seven intervals per half leave horizontal slack in the starter mesh.
  // Mutation can replace these intervals, including reaching the eight-interval minimum.
  const deck = [0];
  for (const [offset,end] of [[0,2],[4,1]]) {
    const intervals = fixedIntervals ?? (5 + Math.floor(random() * 3));
    for (let j=1;j<intervals;j++) deck.push(points.push([offset + 4*j/intervals + (random()-.5)*(intervals===4?0:.12),0])-1);
    deck.push(end);
  }
  const peaks = deck.slice(1).map((b,i)=>{
    const a=deck[i];
    return points.push([(points[a][0]+points[b][0])/2+(random()-.5)*.10,.36+random()*.30])-1;
  });
  const edges=[];
  peaks.forEach((p,i)=>{
    edges.push([deck[i],deck[i+1]],[deck[i],p],[deck[i+1],p]);
    if(i) edges.push([peaks[i-1],p]);
  });
  return encode(points,edges);
}

export function createTopology(config={}) {
  const {span=8,maxSticks=MAX_MEMBER_COUNT}=config;
  if(span!==8) throw new RangeError('Bridge span is fixed at 8 toothpick lengths');
  if(!Number.isInteger(maxSticks)||maxSticks<31||maxSticks>MAX_MEMBER_COUNT) throw new RangeError('The toothpick budget must be between 31 and 200');
  return {span,maxSticks,supports:{left:{node:0,type:'pin'},right:{node:1,type:'roller'}},
    loadNode:2,baselineGenome:seedGraph(()=>.5, Math.floor((maxSticks+1)/8) >= 5 ? 5 : 4)};
}

export const cloneGenome = genome => Uint16Array.from(genome);
export const genomeKey = genome => Array.from(genome,g=>g.toString(16).padStart(4,'0')).join('');

export function decodeGenome(genome) {
  if(!(genome instanceof Uint16Array || Array.isArray(genome)) ||
    Array.from(genome).some(g=>!Number.isInteger(g)||g<0||g>65535)) throw new TypeError('Expected integer graph genes');
  const n=genome[0], start=1+2*n;
  if(n<3||n>MAX_NODES||!Number.isInteger(n)||genome.length<start||(genome.length-start)%2||
    (genome.length-start)/2>MAX_MEMBER_COUNT) throw new RangeError('Expected valid graph dimensions');
  const nodes=Array.from({length:n},(_,i)=>({id:`joint-${i}`,x:genome[1+2*i]/Q,y:genome[2+2*i]/Q}));
  const adj=nodes.map(()=>new Set()), members=[];
  for(let i=start;i<genome.length;i+=2){
    const a=genome[i], b=genome[i+1];
    if(a>=n||b>=n||a===b||adj[a].has(b)) throw new RangeError('Invalid or duplicate member');
    adj[a].add(b);adj[b].add(a);
    members.push({id:`member-${edgeKey(a,b)}`,a,b,length:Math.hypot(nodes[b].x-nodes[a].x,nodes[b].y-nodes[a].y)});
  }
  const triangles=[];
  for(let a=0;a<n;a++) for(const b of adj[a]) if(b>a) for(const c of adj[b])
    if(c>b&&adj[a].has(c)) triangles.push([a,b,c]);
  return {nodes,members,triangles};
}

function overlaps(a,b,c,d) {
  // Common endpoints are handled separately by rejecting any joint inside a member.
  return cross(a,b,c)*cross(a,b,d)<-1e-12&&cross(c,d,a)*cross(c,d,b)<-1e-12;
}

// The exterior lies to the right when leaving the left support along the base.
export function outerOutline({nodes,members}) {
  const adj=nodes.map(()=>[]);
  for(const {a,b} of members){adj[a].push(b);adj[b].push(a);}
  adj.forEach((neighbors,i)=>neighbors.sort((a,b)=>{
    const p=nodes[i];
    return Math.atan2(nodes[a].y-p.y,nodes[a].x-p.x)-Math.atan2(nodes[b].y-p.y,nodes[b].x-p.x);
  }));
  let a=0, b=adj[0][0];
  if(b===undefined) return [];
  const first=b, outline=[];
  do {
    outline.push(a);
    const i=adj[b].indexOf(a);
    if(i<0 || outline.length>members.length*2) return [];
    [a,b]=[b,adj[b][(i+1)%adj[b].length]];
  } while(a!==0 || b!==first);
  return outline;
}

function crowdedOutlinePairs(geometry) {
  const {nodes}=geometry;
  const roof=[...new Set(outerOutline(geometry))].filter(i=>nodes[i].y>0).sort((a,b)=>a-b);
  const pairs=[];
  roof.forEach((a,i)=>{
    for(const b of roof.slice(i+1)) {
      const d=Math.hypot(nodes[a].x-nodes[b].x,nodes[a].y-nodes[b].y);
      if(d<MIN_MEMBER_LENGTH-GEOMETRY_EPSILON) pairs.push({a,b,d});
    }
  });
  return pairs.sort((p,q)=>p.d-q.d || p.a-q.a || p.b-q.b);
}

function pointInsideTriangle(p,a,b,c) {
  const signs=[cross(a,b,p),cross(b,c,p),cross(c,a,p)];
  return signs.every(v=>v>=-GEOMETRY_EPSILON) || signs.every(v=>v<=GEOMETRY_EPSILON);
}

const derivedCache = new WeakMap();

// Add supplemental, load-bearing bars to the valid triangulated core. These
// can close four-sided pockets because the core remains rigid without them.
export function deriveBridge(genome,topology,core=undefined) {
  const budget=Math.min(topology.maxSticks,MAX_MEMBER_COUNT);
  const previous=derivedCache.get(genome);
  if(previous?.budget===budget) return previous.geometry;
  const {nodes,members,triangles}=core??decodeGenome(genome);
  const outline=outerOutline({nodes,members});
  const result={nodes,members:members.slice(),triangles,outline,braceCount:0};
  const occupied=new Set(members.map(m=>edgeKey(m.a,m.b)));
  const candidates=[];
  // Examine the full open roof arc (right support toward left support), not
  // just consecutive tips. The base part of the loop is horizontal.
  const right=outline.indexOf(topology.supports.right.node);
  const top=right<0?[]:outline.slice(right).concat(topology.supports.left.node);
  for(let i=0;i<top.length;i++){
    let lower=nodes[top[i]].y;
    for(let j=i+1;j<top.length;j++){
      const a=top[i], b=top[j], A=nodes[a], B=nodes[b], k=edgeKey(a,b);
      const len=Math.hypot(B.x-A.x,B.y-A.y);
      const low=Math.min(A.y,B.y);
      const relief=low-lower;
      lower=Math.min(lower,B.y);
      if(j===i+1 || (A.y===0 && B.y===0) || occupied.has(k) || len<MIN_MEMBER_LENGTH-GEOMETRY_EPSILON ||
         len>MAX_MEMBER_LENGTH+GEOMETRY_EPSILON) continue;
      // Connection between adjacent tall regions takes precedence over
      // small low closures, particularly when budget is nearly exhausted.
      candidates.push({a,b,k,len,relief,low});
    }
  }
  candidates.sort((a,b)=>Number(b.low>0)-Number(a.low>0) || Number(b.relief>0)-Number(a.relief>0) ||
    b.low-a.low || b.relief-a.relief || b.len-a.len || a.k-b.k);
  for(const {a,b,k,len} of candidates){
    if(result.members.length>=budget) break;
    if(occupied.has(k)) continue;
    const A=nodes[a],B=nodes[b];
    if(nodes.some((P,i)=>i!==a && i!==b && Math.abs(cross(A,B,P))<=GEOMETRY_EPSILON &&
      (P.x-A.x)*(P.x-B.x)+(P.y-A.y)*(P.y-B.y)<-GEOMETRY_EPSILON)) continue;
    if(result.members.some(m=>overlaps(A,B,nodes[m.a],nodes[m.b]))) continue;
    const middle={x:(A.x+B.x)/2,y:(A.y+B.y)/2};
    if(triangles.some(([i,j,l])=>pointInsideTriangle(middle,nodes[i],nodes[j],nodes[l]))) continue;
    result.members.push({id:`member-${k}`,a,b,length:len,reinforcement:true});
    result.braceCount++;
    occupied.add(k);
  }
  derivedCache.set(genome,{budget,geometry:result});
  return result;
}

export function validateBridge(genome,topology) {
  let g;
  try {g=decodeGenome(genome);} catch(error) {
    return {valid:false,issues:['invalid-genome'],stickCount:0,loadReachable:false,nodes:[],members:[],error:error.message};
  }
  const {nodes,members,triangles}=g, issues=[];
  if(nodes.some(p=>p.x>8||p.y>MAX_Y)||fixed.some(([x,y],i)=>nodes[i].x!==x||nodes[i].y!==y)) issues.push('invalid-boundary');
  if(members.length>topology.maxSticks) issues.push('over-budget');
  if(members.some(m=>m.length>MAX_MEMBER_LENGTH+GEOMETRY_EPSILON || m.length<MIN_MEMBER_LENGTH-GEOMETRY_EPSILON)) issues.push('invalid-member-length');
  const connected=new Set([0]), queue=[0], incident=nodes.map(()=>[]);
  for(const m of members){incident[m.a].push(m.b);incident[m.b].push(m.a);}
  while(queue.length) for(const n of incident[queue.pop()]) if(!connected.has(n)){connected.add(n);queue.push(n);}
  if(connected.size!==nodes.length) issues.push('disconnected-members');
  const keySet=new Set(), faces=new Map();
  triangles.forEach(([a,b,c],i)=>{
    const [p,q,r]=[nodes[a],nodes[b],nodes[c]];
    const area2=Math.abs(cross(p,q,r));
    const sides=[Math.hypot(p.x-q.x,p.y-q.y),Math.hypot(p.x-r.x,p.y-r.y),Math.hypot(q.x-r.x,q.y-r.y)].sort((x,y)=>y-x);
    if(area2+GEOMETRY_EPSILON<MIN_ANGLE_SINE*sides[0]*sides[1]) issues.push('sliver-triangle');
    for(const [x,y] of [[a,b],[b,c],[a,c]]){
      const k=edgeKey(x,y);keySet.add(k);
      if(!faces.has(k)) faces.set(k,[]);
      faces.get(k).push(i);
    }
  });
  // No gaps, lifted chords, or unbraced chains: each adjacent pair of
  // base joints needs a real member that is also the side of a triangle.
  const base = nodes.map((p,i)=>[p,i]).filter(([p])=>p.y===0).sort(([a],[b])=>a.x-b.x);
  if(base.slice(1).some(([,i],j)=>!faces.has(edgeKey(base[j][1],i)))) issues.push('broken-triangulated-base');
  const rigid=new Set(), pending=triangles.length?[0]:[], scanned=new Set();
  while(pending.length){
    const i=pending.pop(); if(scanned.has(i)) continue; scanned.add(i);
    const [a,b,c]=triangles[i];rigid.add(a);rigid.add(b);rigid.add(c);
    for(const k of [edgeKey(a,b),edgeKey(a,c),edgeKey(b,c)]) for(const j of faces.get(k)) if(!scanned.has(j)) pending.push(j);
  }
  if(rigid.size!==nodes.length||keySet.size!==members.length) issues.push('not-triangulated');
  for(let i=0;i<nodes.length;i++) for(let j=0;j<i;j++) if(Math.hypot(nodes[i].x-nodes[j].x,nodes[i].y-nodes[j].y)<MIN_JOINT_SPACING)
    issues.push('coincident-joints');
  outer: for(let i=0;i<members.length;i++){
    const e=members[i], a=nodes[e.a], b=nodes[e.b];
    for(let j=0;j<i;j++){
      const f=members[j];
      if(overlaps(a,b,nodes[f.a],nodes[f.b])){issues.push('crossing-members');break outer;}
    }
    if(nodes.some((p,j)=>j!==e.a&&j!==e.b&&Math.abs(cross(a,b,p))<1e-9&&
      (p.x-a.x)*(p.x-b.x)+(p.y-a.y)*(p.y-b.y)<0)){
      issues.push('joint-on-member');break;
    }
  }
  if(!issues.length && crowdedOutlinePairs(g).length) issues.push('crowded-outline-tips');
  return {...g,valid:!issues.length,issues:[...new Set(issues)],stickCount:members.length,loadReachable:connected.has(topology.loadNode)};
}

// Replace a crowded degree-two roof tip only if the surviving tip already
// shares a foot with it. The old far leg becomes one stick to the survivor.
// Never move an anchor, emit a short stick, or keep an unvalidated repair.
export function repairCrowdedTips(genome,topology) {
  let current=genome, g=validateBridge(current,topology);
  while(!g.valid && g.issues.length===1 && g.issues[0]==='crowded-outline-tips') {
    const conflicts=crowdedOutlinePairs(g);
    const touches=g.nodes.map(()=>new Set());
    for(const {a,b} of g.members){touches[a].add(b);touches[b].add(a);}
    let accepted=null;
    for(const {a,b} of conflicts) {
      const priority=g.nodes[a].y>=g.nodes[b].y?[[b,a],[a,b]]:[[a,b],[b,a]];
      for(const [remove,keep] of priority) {
        if(remove<3 || touches[remove].size!==2 || touches[remove].has(keep)) continue;
        const roots=[...touches[remove]];
        if(!roots.some(i=>touches[keep].has(i))) continue;
        const points=g.nodes.filter((_,i)=>i!==remove).map(({x,y})=>[x,y]);
        const connections=g.members.filter(m=>m.a!==remove&&m.b!==remove).map(m=>[m.a,m.b]);
        for(const root of roots) if(!touches[keep].has(root)) connections.push([keep,root]);
        const merged=encode(points,connections.map(edge=>edge.map(i=>i>remove?i-1:i)));
        const repaired=validateBridge(merged,topology);
        if(repaired.valid || (repaired.issues.length===1 && repaired.issues[0]==='crowded-outline-tips' &&
          crowdedOutlinePairs(repaired).length<conflicts.length)){
          accepted=[merged,repaired];
          break;
        }
      }
      if(accepted) break;
    }
    if(!accepted) return null;
    [current,g]=accepted;
  }
  return g.valid?current:null;
}

// Measure a genuinely braced upper region, not a single high joint.
export function hasUpperBracing(genome) {
  const {nodes,triangles}=decodeGenome(genome);
  const seen=new Set();
  for(const [a,b,c] of triangles){
    const ys=[nodes[a].y,nodes[b].y,nodes[c].y];
    if(Math.min(...ys)<.2||Math.max(...ys)-Math.min(...ys)<.2) continue;
    for(const k of [edgeKey(a,b),edgeKey(b,c),edgeKey(a,c)]){
      if(seen.has(k)) return true;
      seen.add(k);
    }
  }
  return false;
}

function extendBoundary(points,edges,triangles,random,roofOnly) {
  if(points.length>=MAX_NODES) return false;
  const candidates=edges.flatMap(([a,b])=>{
    if(roofOnly&&(points[a][1]===0||points[b][1]===0)) return [];
    const faces=triangles.filter(t=>t.includes(a)&&t.includes(b));
    return faces.length===1?[[a,b,faces[0].find(i=>i!==a&&i!==b)]]:[];
  });
  if(!candidates.length) return false;
  const [a,b,inside]=candidates[randomInt(random,0,candidates.length-1)];
  const [x,y]=points[a], [u,v]=points[b], [ix,iy]=points[inside];
  const side=(u-x)*(iy-y)-(v-y)*(ix-x);
  // Extend outside the existing face, never decorate its interior.
  const normal=-Math.sign(side)*(.65+random()*.39);
  const along=.28+random()*.44;
  const p=[x+(u-x)*along-(v-y)*normal,y+(v-y)*along+(u-x)*normal];
  if(p[0]<0||p[0]>8||p[1]<=0||p[1]>MAX_Y) return false;
  const k=points.push(p)-1;
  edges.push([a,k],[b,k]);
  return true;
}

export function mutateGraph(genome,topology,random,strength=.18,roofOnly=false) {
  const g=decodeGenome(genome), pick=items=>items[randomInt(random,0,items.length-1)];
  for(let attempt=0;attempt<12;attempt++){
    const points=g.nodes.map(p=>[p.x,p.y]), edges=g.members.map(m=>[m.a,m.b]);
    const operation=roofOnly?2:randomInt(random,0,7);
    const movable=randomInt(random,3,points.length-1);
    if(operation<2) {
      points[movable][0]+=(random()-.5)*strength*2;
      if(points[movable][1]!==0) points[movable][1]=Math.max(.01,points[movable][1]+(random()-.5)*strength*2);
      if(points[movable][0]<0||points[movable][0]>8) continue;
    } else if(operation===2) {
      if(!extendBoundary(points,edges,g.triangles,random,true)) continue;
    } else if(operation===3) {
      const removable=points.slice(3).map((_,i)=>i+3).filter(i=>[2,3].includes(edges.filter(e=>e.includes(i)).length));
      if(!removable.length) continue;
      const i=pick(removable);points.splice(i,1);
      const next=encode(points,edges.filter(e=>!e.includes(i)).map(e=>e.map(j=>j>i?j-1:j)));
      const repaired=repairCrowdedTips(next,topology);
      if(repaired) return repaired;
      continue;
    } else if(operation===4){
      // Flip a shared edge when the opposite diagonal makes a valid mesh.
      const candidates=edges.map(([a,b],i)=>[i,g.triangles.filter(t=>t.includes(a)&&t.includes(b))
        .map(t=>t.find(j=>j!==a&&j!==b))]).filter(([,t])=>t.length===2);
      if(!candidates.length) continue;
      const [i,opposites]=pick(candidates);edges[i]=opposites;
    } else if(operation===6) {
      if(points.length>=MAX_NODES) continue;
      const base=edges.map(([a,b],i)=>[a,b,i]).filter(([a,b])=>points[a][1]===0&&points[b][1]===0&&
        Math.abs(points[a][0]-points[b][0])>=2*MIN_MEMBER_LENGTH);
      if(!base.length) continue;
      const [a,b,i]=pick(base), newIndex=points.length;
      const apex=g.triangles.find(t=>t.includes(a)&&t.includes(b))?.find(j=>j!==a&&j!==b);
      if(apex===undefined) continue;
      points.push([(points[a][0]+points[b][0])/2,0]);
      edges[i]=[a,newIndex];
      edges.push([newIndex,b],[newIndex,apex]);
    } else if(operation===7) {
      const candidates=[];
      for(let k=3;k<points.length;k++){
        if(points[k][1]!==0) continue;
        const adjacent=edges.filter(e=>e.includes(k)).map(e=>e.find(i=>i!==k));
        const neighbors=adjacent.filter(i=>points[i][1]===0);
        if(adjacent.length===3&&neighbors.length===2&&
          Math.abs(points[neighbors[0]][0]-points[neighbors[1]][0])<=MAX_MEMBER_LENGTH) candidates.push([k,...neighbors]);
      }
      if(!candidates.length) continue;
      const [k,a,b]=pick(candidates);
      const remaining=edges.filter(e=>!e.includes(k)).concat([[a,b]]);
      points.splice(k,1);
      const next=encode(points,remaining.map(e=>e.map(i=>i>k?i-1:i)));
      const repaired=repairCrowdedTips(next,topology);
      if(repaired) return repaired;
      continue;
    } else {
      if(!extendBoundary(points,edges,g.triangles,random,false)) continue;
    }
    const next=encode(points,edges);
    const repaired=repairCrowdedTips(next,topology);
    if(repaired && genomeKey(repaired)!==genomeKey(genome)) return repaired;
  }
  return cloneGenome(genome);
}

export function crossoverGraphs(first,second,topology,random) {
  const a=decodeGenome(first),b=decodeGenome(second);
  const p=a.nodes.map(({x,y},id)=>id>2&&b.nodes[id]&&(y===0)===(b.nodes[id].y===0)&&random()<.45?
    [(x+b.nodes[id].x)/2,(y+b.nodes[id].y)/2]:[x,y]);
  const next=encode(p,a.members.map(m=>[m.a,m.b]));
  return repairCrowdedTips(next,topology)??cloneGenome(first);
}

export function createInitialPopulation(size,seed,topology) {
  if(!Number.isInteger(size)||size<1) throw new RangeError('Population size must be a positive integer');
  const random=createRandom(seed);
  return Array.from({length:size},(_,i)=>{
    if(!i) return cloneGenome(topology.baselineGenome);
    let g=repairCrowdedTips(seedGraph(random),topology)??cloneGenome(topology.baselineGenome);
    // Offer deeper and shallow starting shapes without imposing either geometry.
    if(i%3!==0) for(let j=0;j<3+i%5;j++) g=mutateGraph(g,topology,random,.48,true);
    for(let j=0;j<5+i%7;j++) g=mutateGraph(g,topology,random,.40);
    return g;
  });
}
