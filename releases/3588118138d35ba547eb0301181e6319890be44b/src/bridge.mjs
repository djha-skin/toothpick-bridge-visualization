import { createRandom, randomInt } from './random.mjs';

export const DEFAULT_BRIDGE_CONFIG = Object.freeze({span:8,maxSticks:200,toothpickMm:65,autoBrace:false});
export const MAX_MEMBER_COUNT = 200;
export const MAX_MEMBER_LENGTH = 1;
export const COORDINATE_SCALE = 8000;
const Q = COORDINATE_SCALE;
// Rounding two joint coordinates at this scale introduces at most 0.018 mm at the largest allowed stock size.
export const CUT_TOLERANCE_MM = .019;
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

export function encodeGenome(points, edges) {
  return Uint16Array.from([points.length,...points.flatMap(p=>p.map(x=>Math.round(x*Q))),
    ...edges.map(([a,b])=>[Math.min(a,b),Math.max(a,b)]).sort((a,b)=>edgeKey(...a)-edgeKey(...b)).flat()]);
}

export function allowedCutLengths(toothpickMm) {
  const min=Math.ceil(MIN_MEMBER_LENGTH*toothpickMm-GEOMETRY_EPSILON);
  const max=Math.floor(toothpickMm+GEOMETRY_EPSILON);
  const cuts=Array.from({length:max-min+1},(_,i)=>min+i);
  if(!cuts.includes(toothpickMm)) cuts.push(toothpickMm);
  return cuts;
}

export function cutLengthFor(memberLength,toothpickMm) {
  const actual=memberLength*toothpickMm;
  const whole=Math.round(actual);
  const fullError=Math.abs(actual-toothpickMm), wholeError=Math.abs(actual-whole);
  const legalWhole=whole>=Math.ceil(MIN_MEMBER_LENGTH*toothpickMm-GEOMETRY_EPSILON)&&whole<=Math.floor(toothpickMm+GEOMETRY_EPSILON);
  if(fullError<=CUT_TOLERANCE_MM&&(!legalWhole||fullError<=wholeError)) return toothpickMm;
  if(legalWhole&&wholeError<=CUT_TOLERANCE_MM) return whole;
  return null;
}

export function circleJoint(a,b,first,second,side=1) {
  const dx=b[0]-a[0],dy=b[1]-a[1], d=Math.hypot(dx,dy);
  if(d<=GEOMETRY_EPSILON) return null;
  const along=(first*first-second*second+d*d)/(2*d);
  const h2=first*first-along*along;
  if(h2<=GEOMETRY_EPSILON) return null;
  const h=Math.sqrt(h2)*side;
  return [a[0]+(dx*along-dy*h)/d,a[1]+(dy*along+dx*h)/d];
}

function nearestCut(topology,value) {
  return topology.cuts.reduce((best,v)=>Math.abs(v-value*topology.toothpickMm)<
    Math.abs(best-value*topology.toothpickMm)?v:best)/topology.toothpickMm;
}

function seedGraph(topology,random,baseline=false) {
  const intervals=Array.from({length:4},(_,i)=>i+4).filter(n=>
    8*n-1<=topology.maxSticks&&Math.abs(4/n*topology.toothpickMm-cutLengthFor(4/n,topology.toothpickMm))<1e-8);
  const n=baseline?intervals[0]:intervals[randomInt(random,0,intervals.length-1)];
  const width=4/n;
  const points=fixed.map(p=>p.slice()),deck=[0],edges=[];
  for(let i=1;i<2*n;i++) deck.push(i===n?2:points.push([i*width,0])-1);
  deck.push(1);
  const left=nearestCut(topology,baseline?.7:.59+random()*.34);
  const right=nearestCut(topology,baseline?.7:.59+random()*.34);
  const pivot=circleJoint([0,0],[width,0],left,right);
  if(!pivot) return null;
  let last;
  for(let i=0;i<2*n;i++){
    // Translate a single constructive triangle; the roof has the same
    // allowed pitch as the deck, so every cross-cell is triangular too.
    const p=points.push([i*width+pivot[0],pivot[1]])-1;
    edges.push([deck[i],deck[i+1]],[deck[i],p],[deck[i+1],p]);
    if(last!==undefined) edges.push([last,p]);
    last=p;
  }
  return encodeGenome(points,edges);
}

export function createTopology(config={}) {
  const {span=8,maxSticks=MAX_MEMBER_COUNT,toothpickMm=DEFAULT_BRIDGE_CONFIG.toothpickMm,autoBrace=DEFAULT_BRIDGE_CONFIG.autoBrace}=config;
  if(span!==8) throw new RangeError('Bridge span is fixed at 8 toothpick lengths');
  if(!Number.isInteger(maxSticks)||maxSticks<31||maxSticks>MAX_MEMBER_COUNT) throw new RangeError('The toothpick budget must be between 31 and 200');
  if(!Number.isFinite(toothpickMm)||toothpickMm<20||toothpickMm>100) throw new RangeError('Toothpick length must be 20–100 mm');
  if(typeof autoBrace!=='boolean') throw new TypeError('Automatic bracing must be on or off');
  const topology={span,maxSticks,toothpickMm,autoBrace,cuts:allowedCutLengths(toothpickMm),
    supports:{left:{node:0,type:'pin'},right:{node:1,type:'roller'}},loadNode:2};
  return {...topology,baselineGenome:seedGraph(topology,()=>.5,true)};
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
  const walks=walkFaces(nodes,adj,members.length);
  const faces=walks.filter(f=>f.area>GEOMETRY_EPSILON).map(f=>f.path);
  const outline=walks.filter(f=>f.area<-GEOMETRY_EPSILON).sort((a,b)=>a.area-b.area)[0]?.path??[];
  return {nodes,members,faces,triangles:faces.filter(f=>f.length===3),outline};
}

function walkFaces(nodes,adjacency,memberCount) {
  const adj=adjacency.map((neighbors,i)=>[...neighbors].sort((a,b)=>{
    const p=nodes[i];
    return Math.atan2(nodes[a].y-p.y,nodes[a].x-p.x)-Math.atan2(nodes[b].y-p.y,nodes[b].x-p.x);
  }));
  const visited=new Set(), walks=[];
  for(let start=0;start<adj.length;start++) for(const end of adj[start]){
    if(visited.has(start*MAX_NODES+end)) continue;
    let a=start,b=end, area=0, path=[];
    do {
      const key=a*MAX_NODES+b, reverse=adj[b].indexOf(a);
      if(visited.has(key)||reverse<0||path.length>2*memberCount){path=[];break;}
      visited.add(key);
      path.push(a);
      area+=nodes[a].x*nodes[b].y-nodes[b].x*nodes[a].y;
      [a,b]=[b,adj[b][(reverse+adj[b].length-1)%adj[b].length]];
    } while(a!==start||b!==end);
    if(path.length) walks.push({area,path});
  }
  return walks;
}

function overlaps(a,b,c,d) {
  // Common endpoints are handled separately by rejecting any joint inside a member.
  return cross(a,b,c)*cross(a,b,d)<-1e-12&&cross(c,d,a)*cross(c,d,b)<-1e-12;
}

export function outerOutline(geometry) {
  if(geometry.outline) return geometry.outline;
  const {nodes,members}=geometry, adj=nodes.map(()=>new Set());
  for(const {a,b} of members){adj[a].add(b);adj[b].add(a);}
  return walkFaces(nodes,adj,members.length).filter(f=>f.area<-GEOMETRY_EPSILON)
    .sort((a,b)=>a.area-b.area)[0]?.path??[];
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

const derivedCache = new WeakMap();

// The outer face is clockwise. A positive turn at b is a concave notch
// bounded by the two existing sticks a–b and b–c.
function* triangularClosures(geometry, topology) {
  const {nodes, members, outline} = geometry;
  const existing = new Set(members.map(({a,b}) => edgeKey(a,b)));
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length], c = outline[(i + 2) % outline.length];
    if (a === c || existing.has(edgeKey(a,c))) continue;
    const u = nodes[a], v = nodes[b], w = nodes[c];
    if (cross(u,v,w) <= GEOMETRY_EPSILON || cutLengthFor(Math.hypot(w.x-u.x,w.y-u.y),topology.toothpickMm) === null) continue;
    // No joint inside or on the sides of the proposed new face.
    if (nodes.some((p,j) => j !== a && j !== b && j !== c &&
      cross(u,v,p) >= -GEOMETRY_EPSILON && cross(v,w,p) >= -GEOMETRY_EPSILON && cross(w,u,p) >= -GEOMETRY_EPSILON)) continue;
    yield [a,b,c];
  }
}

// Supplemental members are used for the load test, drawing, and cut list,
// but the encoded genome stays unchanged for breeding and saved runs.
export function deriveBridge(genome, topology, core = undefined) {
  const cached = derivedCache.get(genome);
  if (cached && cached.topology === topology) return cached.geometry;
  let current = core ?? decodeGenome(genome);
  const originalCount = current.members.length;
  while (topology.autoBrace && current.valid !== false && current.members.length < topology.maxSticks) {
    let accepted;
    for (const [a,b,c] of triangularClosures(current, topology)) {
      // Avoid running the full raw-geometry validator just to draw a bridge
      // that has no candidate notch. Invalid genomes never gain braces.
      if (current.valid === undefined && !validateBridge(genome, topology).valid) break;
      const points = current.nodes.map(({x,y}) => [x,y]);
      const edges = current.members.map(({a,b}) => [a,b]).concat([[a,c]]);
      const expanded = validateBridge(encodeGenome(points,edges), topology);
      if (expanded.valid && expanded.faces.length === current.faces.length + 1 &&
          expanded.faces.some(face => face.includes(a) && face.includes(b) && face.includes(c))) {
        accepted = expanded;
        break;
      }
    }
    if (!accepted) break;
    current = accepted; // Recompute the outline, including any newly exposed triangular notch.
  }
  const {nodes,members,faces,triangles,outline} = current;
  const geometry = {nodes,members,faces,triangles,outline,braceCount:members.length-originalCount};
  derivedCache.set(genome,{topology,geometry});
  return geometry;
}

function faceEdges(face) {
  return face.map((a,i)=>[a,face[(i+1)%face.length]]);
}

function touchingFaces(faces,a,b) {
  return faces.filter(face=>faceEdges(face).some(([x,y])=>x===a&&y===b||x===b&&y===a));
}

export function validateBridge(genome,topology) {
  let g;
  try {g=decodeGenome(genome);} catch(error) {
    return {valid:false,issues:['invalid-genome'],stickCount:0,loadReachable:false,nodes:[],members:[],error:error.message};
  }
  const {nodes,members,faces}=g, issues=[];
  if(nodes.some(p=>p.x>8||p.y>MAX_Y)||fixed.some(([x,y],i)=>nodes[i].x!==x||nodes[i].y!==y)) issues.push('invalid-boundary');
  if(members.length>topology.maxSticks) issues.push('over-budget');
  if(members.some(m=>cutLengthFor(m.length,topology.toothpickMm)===null)) issues.push('invalid-member-length');
  const connected=new Set([0]), queue=[0], incident=nodes.map(()=>[]);
  for(const m of members){incident[m.a].push(m.b);incident[m.b].push(m.a);}
  while(queue.length) for(const n of incident[queue.pop()]) if(!connected.has(n)){connected.add(n);queue.push(n);}
  if(connected.size!==nodes.length) issues.push('disconnected-members');
  const keySet=new Set(), byEdge=new Map();
  faces.forEach((face,index)=>{
    if(face.length!==3||new Set(face).size!==face.length) issues.push('unsupported-cell');
    face.forEach((middle,i)=>{
      const prev=nodes[face[(i+face.length-1)%face.length]], cur=nodes[middle], next=nodes[face[(i+1)%face.length]];
      const legs=Math.hypot(cur.x-prev.x,cur.y-prev.y)*Math.hypot(next.x-cur.x,next.y-cur.y);
      if(Math.abs(cross(prev,cur,next))+GEOMETRY_EPSILON<MIN_ANGLE_SINE*legs)
        issues.push(face.length===3?'sliver-triangle':'invalid-cell-angle');
    });
    for(const [a,b] of faceEdges(face)){
      const k=edgeKey(a,b);keySet.add(k);
      if(!byEdge.has(k)) byEdge.set(k,[]);
      byEdge.get(k).push(index);
    }
  });
  const base=nodes.map((p,i)=>[p,i]).filter(([p])=>p.y===0).sort(([a],[b])=>a.x-b.x);
  if(base.slice(1).some(([,i],j)=>!byEdge.has(edgeKey(base[j][1],i)))) issues.push('broken-triangulated-base');
  const braced=new Set(), pending=faces.length?[0]:[], scanned=new Set();
  while(pending.length){
    const i=pending.pop();if(scanned.has(i)) continue;scanned.add(i);
    const face=faces[i];
    for(const p of face) braced.add(p);
    for(const [a,b] of faceEdges(face)) for(const j of byEdge.get(edgeKey(a,b))) if(!scanned.has(j)) pending.push(j);
  }
  if(braced.size!==nodes.length||keySet.size!==members.length) issues.push('disconnected-cells');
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
        const merged=encodeGenome(points,connections.map(edge=>edge.map(i=>i>remove?i-1:i)));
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

function extendBoundary(points,edges,faces,random,roofOnly,topology,strength) {
  if(points.length>=MAX_NODES) return false;
  const candidates=edges.flatMap(([a,b])=>{
    if(roofOnly&&(points[a][1]===0||points[b][1]===0)) return [];
    const touching=touchingFaces(faces,a,b);
    return touching.length===1?[[a,b,touching[0].find(i=>i!==a&&i!==b)]]:[];
  });
  if(!candidates.length) return false;
  const [a,b,inside]=candidates[randomInt(random,0,candidates.length-1)];
  const [x,y]=points[a], [u,v]=points[b], [ix,iy]=points[inside];
  const side=(u-x)*(iy-y)-(v-y)*(ix-x);
  // Construct rather than round: the new apex is the intersection of two
  // circles whose radii are approved cut lengths.
  const spread=Math.min(.45,.10+strength);
  const mid=.79;
  const p=circleJoint(points[a],points[b],nearestCut(topology,mid+(random()-.5)*spread),
    nearestCut(topology,mid+(random()-.5)*spread),-Math.sign(side));
  if(!p||p[0]<0||p[0]>8||p[1]<=0||p[1]>MAX_Y) return false;
  const k=points.push(p)-1;
  edges.push([a,k],[b,k]);
  return true;
}

function hasNecessaryMemberCount(genome) {
  const n=genome[0], bars=(genome.length-1-2*n)/2;
  return bars>=2*n-3;
}

export function mutateGraph(genome,topology,random,strength=.18,roofOnly=false) {
  const g=decodeGenome(genome), pick=items=>items[randomInt(random,0,items.length-1)];
  for(let attempt=0;attempt<12;attempt++){
    const points=g.nodes.map(p=>[p.x,p.y]), edges=g.members.map(m=>[m.a,m.b]);
    const operation=roofOnly?2:randomInt(random,0,7);
    const movable=randomInt(random,3,points.length-1);
    if(operation<2) {
      if(points[movable][1]===0) continue;
      const neighbors=edges.filter(e=>e.includes(movable)).map(e=>e.find(j=>j!==movable));
      if(neighbors.length<2) continue;
      const a=points[neighbors[0]],b=points[neighbors[1]],old=points[movable];
      const side=Math.sign((b[0]-a[0])*(old[1]-a[1])-(b[1]-a[1])*(old[0]-a[0]));
      const desired=p=>nearestCut(topology,Math.hypot(p[0]-old[0],p[1]-old[1])+(random()-.5)*strength);
      const point=circleJoint(a,b,desired(a),desired(b),side);
      if(!point||point[0]<0||point[0]>8||point[1]<=0||point[1]>MAX_Y) continue;
      points[movable]=point;
    } else if(operation===2) {
      if(!extendBoundary(points,edges,g.faces,random,true,topology,strength)) continue;
    } else if(operation===3) {
      const removable=points.slice(3).map((_,i)=>i+3).filter(i=>[2,3].includes(edges.filter(e=>e.includes(i)).length));
      if(!removable.length) continue;
      const i=pick(removable);points.splice(i,1);
      const next=encodeGenome(points,edges.filter(e=>!e.includes(i)).map(e=>e.map(j=>j>i?j-1:j)));
      const repaired=repairCrowdedTips(next,topology);
      if(repaired&&hasNecessaryMemberCount(repaired)) return repaired;
      continue;
    } else if(operation===4){
      // Flip a shared edge when the opposite diagonal makes a valid mesh.
      const candidates=edges.map(([a,b],i)=>[i,touchingFaces(g.triangles,a,b)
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
      const next=encodeGenome(points,remaining.map(e=>e.map(i=>i>k?i-1:i)));
      const repaired=repairCrowdedTips(next,topology);
      if(repaired&&hasNecessaryMemberCount(repaired)) return repaired;
      continue;
    } else {
      if(!extendBoundary(points,edges,g.faces,random,false,topology,strength)) continue;
    }
    const next=encodeGenome(points,edges);
    const repaired=repairCrowdedTips(next,topology);
    if(repaired && hasNecessaryMemberCount(repaired) && genomeKey(repaired)!==genomeKey(genome)) return repaired;
  }
  return cloneGenome(genome);
}

export function crossoverGraphs(first,second,topology,random) {
  const a=decodeGenome(first),b=decodeGenome(second);
  const p=a.nodes.map(({x,y},id)=>id>2&&b.nodes[id]&&(y===0)===(b.nodes[id].y===0)&&random()<.45?
    [b.nodes[id].x,b.nodes[id].y]:[x,y]);
  const next=encodeGenome(p,a.members.map(m=>[m.a,m.b]));
  return repairCrowdedTips(next,topology)??cloneGenome(first);
}

export function makeCutList(genome,topology) {
  const cuts=new Map();
  for(const member of deriveBridge(genome,topology).members){
    const length=cutLengthFor(member.length,topology.toothpickMm);
    if(length===null) throw new RangeError('Bridge has a length that cannot be cut from this toothpick stock');
    cuts.set(length,(cuts.get(length)??0)+1);
  }
  return [...cuts].sort((a,b)=>a[0]-b[0]).map(([mm,count])=>({mm,count,full:mm===topology.toothpickMm}));
}

export function createInitialPopulation(size,seed,topology) {
  if(!Number.isInteger(size)||size<1) throw new RangeError('Population size must be a positive integer');
  const random=createRandom(seed);
  return Array.from({length:size},(_,i)=>{
    if(!i) return cloneGenome(topology.baselineGenome);
    const seed=seedGraph(topology,random);
    let g=(seed&&repairCrowdedTips(seed,topology))??cloneGenome(topology.baselineGenome);
    // Offer deeper and shallow starting shapes without imposing either geometry.
    if(i%3!==0) for(let j=0;j<3+i%5;j++) g=mutateGraph(g,topology,random,.48,true);
    for(let j=0;j<5+i%7;j++) g=mutateGraph(g,topology,random,.40);
    return g;
  });
}
