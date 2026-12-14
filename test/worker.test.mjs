import test from 'node:test';
import assert from 'node:assert/strict';
import { circleJoint, createInitialPopulation, createTopology, decodeGenome, encodeGenome } from '../src/bridge.mjs';
import { evaluatePopulation } from '../src/genetics.mjs';


test('module worker evaluates a generation and returns the matching request id', async () => {
  let handler;
  let response;
  const fakeSelf = {
    addEventListener(type, callback) {
      assert.equal(type, 'message');
      handler = callback;
    },
    postMessage(message) { response = message; },
  };
  Object.defineProperty(globalThis, 'self', { configurable: true, value: fakeSelf });
  await import(`../src/evaluation-worker.mjs?worker-test=${Date.now()}`);

  const topology = createTopology({toothpickMm:63.5});
  const population = createInitialPopulation(3, 'worker-seed', topology);
  const material = { glueStrengthRatio: 1.2 };
  handler({ data: {
    id: 17,
    population: population.map(genome => Array.from(genome)),
    topology: { span: topology.span, toothpickMm: topology.toothpickMm, maxSticks: topology.maxSticks },
    material,
  } });

  assert.equal(response.id, 17);
  assert.equal(response.evaluations.length, 3);
  assert.ok(response.evaluations.some(item => item.result.valid && item.result.maxStableLoadN > 0));
  assert.ok(response.evaluations.every(item => item.result.valid||item.result.maxStableLoadN===0));
  assert.deepEqual(response.evaluations, evaluatePopulation(population, topology, undefined, { material }));
  assert.equal(response.error, undefined);
  const t = createTopology();
  const raw = decodeGenome(t.baselineGenome);
  const points = raw.nodes.map(({x,y}) => [x,y]), edges = raw.members.map(({a,b}) => [a,b]);
  const root = x => raw.nodes.findIndex(n => Math.abs(n.x-x) < .01 && n.y > 0);
  for (const [a,b] of [[root(1.5),root(2.5)],[root(2.5),root(3.5)]]) {
    const apex = points.push(circleJoint(points[a], points[b], 45/65, 45/65))-1;
    edges.push([a,apex],[b,apex]);
  }
  const notched = Array.from(encodeGenome(points, edges));
  for (const autoBrace of [true,false]) {
    handler({data:{id:18,population:[notched],topology:{autoBrace},material}});
    assert.equal(response.id,18);
    assert.equal(response.evaluations[0].result.stickCount, autoBrace ? 36 : 35);
    assert.equal(response.evaluations[0].result.valid, true);
  }

});
