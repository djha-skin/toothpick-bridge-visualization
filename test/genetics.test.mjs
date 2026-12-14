import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPopulation, createTopology, decodeGenome, genomeKey, hasUpperBracing, validateBridge } from '../src/bridge.mjs';
import {
  bestRawLoad,
  bridgeSpecies,
  createNextGeneration,
  loadFitness,
  effectiveMutationStrength,
  planPopulation,
  evaluatePopulation,
  measurePopulationDiversity,
  rankEvaluations,
  recordSpeciesDebuts,
} from '../src/genetics.mjs';


test('fitness ranks valid bridges by carried load and uses stick count as tie-breaker', () => {
  const shortGenome = new Uint8Array([0, 1]);
  const longGenome = new Uint8Array([1, 0]);
  const ranked = rankEvaluations([
    { index: 0, genome: longGenome, result: { valid: true, maxStableLoadN: 80, stickCount: 35 } },
    { index: 1, genome: shortGenome, result: { valid: true, maxStableLoadN: 80, stickCount: 32 } },
    { index: 2, genome: new Uint8Array([0, 0]), result: { valid: false, maxStableLoadN: 0, stickCount: 1 } },
  ]);

  assert.equal(ranked[0].index, 1);
  assert.equal(ranked[1].index, 0);
  assert.equal(ranked[2].index, 2);
});

test('ranking preserves raw sub-tenth kilogram load differences', () => {
  const ranked = rankEvaluations([
    { index: 0, genome: new Uint8Array([0]), result: { valid: true, maxStableLoadN: 13.7, stickCount: 39 } },
    { index: 1, genome: new Uint8Array([1]), result: { valid: true, maxStableLoadN: 13.8, stickCount: 39 } },
  ]);
  assert.equal(ranked[0].index, 1);
  assert.ok((13.8 - 13.7) / 9.81 < 0.1);
});

test('generation transitions preserve elites, size, validity, budget, and seed repeatability', () => {
  const topology = createTopology();
  const population = createInitialPopulation(24, 'ga-repeatability', topology);
  const evaluations = evaluatePopulation(population, topology);
  const ranked = rankEvaluations(evaluations);
  const options = { populationSize: 24, eliteCount: 2, tournamentSize: 3, mutationRate: 0.08, seed: 'run-7', generation: 1 };
  const first = createNextGeneration(evaluations, topology, options);
  const replay = createNextGeneration(evaluations, topology, options);

  assert.deepEqual(first, replay);
  assert.equal(first.length, population.length);
  assert.deepEqual(first[0], ranked[0].genome);
  assert.deepEqual(first[1], ranked[1].genome);
  assert.ok(new Set(first.map(genomeKey)).size >= 2);
  const apexLayouts = new Set(first.map(genome => decodeGenome(genome, topology).nodes
    .slice(3)
    .map(node => `${node.x.toFixed(3)},${node.y.toFixed(3)}`)
    .join(';')));
  assert.ok(apexLayouts.size > 2, 'next generation should evolve distinct triangle shapes');
  for (const genome of first) {
    assert.equal(validateBridge(genome, topology).valid, true);
    assert.ok(validateBridge(genome, topology).stickCount <= topology.maxSticks);
  }
});

test('population diversity reports unique genotypes and normalized pairwise distance', () => {
  const same = new Uint16Array([12, 12]);
  const opposite = new Uint16Array([65_535, 65_535]);
  assert.deepEqual(measurePopulationDiversity([same, same]), {
    uniqueCount: 1,
    uniquePercent: 50,
    meanGeneDistancePercent: 0,
  });
  assert.deepEqual(measurePopulationDiversity([new Uint16Array([0, 0]), opposite]), {
    uniqueCount: 2,
    uniquePercent: 100,
    meanGeneDistancePercent: 100,
  });
});

test('mutation strength and selection pressure produce deterministic diversity changes', () => {
  const topology = createTopology();
  const run = options => {
    let population = createInitialPopulation(24, 'diversity-control-seed', topology);
    const history = [];
    for (let generation = 1; generation <= 5; generation += 1) {
      const evaluations = evaluatePopulation(population, topology);
      history.push(measurePopulationDiversity(population));
      population = createNextGeneration(evaluations, topology, {
        populationSize: 24,
        eliteCount: 2,
        mutationRate: options.mutationRate,
        mutationStrength: options.mutationStrength,
        tournamentSize: options.tournamentSize,
        seed: 'diversity-control-seed',
        generation,
      });
    }
    return { population, history };
  };
  const lowExploration = { mutationRate: 0.01, mutationStrength: 0.05, tournamentSize: 8 };
  const highExploration = { mutationRate: 0.3, mutationStrength: 0.3, tournamentSize: 1 };
  const low = run(lowExploration);
  const high = run(highExploration);
  assert.deepEqual(high, run(highExploration));
  assert.notDeepEqual(high.population, low.population);
  assert.ok(high.history.at(-1).meanGeneDistancePercent > 0);
});

test('elitism keeps the best score from declining across generations', () => {
  const topology = createTopology();
  const config = { populationSize: 24, eliteCount: 2, tournamentSize: 3, mutationRate: 0.08 };
  let population = createInitialPopulation(config.populationSize, 'long-run', topology);
  let bestLoad = 0, bestFitness=Number.NEGATIVE_INFINITY;

  for (let generation = 0; generation < 5; generation += 1) {
    const evaluations = evaluatePopulation(population, topology);
    const ranked = rankEvaluations(evaluations);
    const raw=bestRawLoad(evaluations), fitness=loadFitness(ranked[0].result);
    assert.ok(raw>=bestLoad-1e-10);
    assert.ok(fitness>=bestFitness-1e-10);
    bestLoad=raw;bestFitness=fitness;
    population = createNextGeneration(evaluations, topology, {
      ...config,
      seed: 'long-run',
      generation: generation + 1,
    });
  }
});

test('the default seed still competes with genuinely upper-braced trusses at generation 50', () => {
  const topology=createTopology(), seed='toothpick-01';
  let population=createInitialPopulation(24,seed,topology), ranked;
  const speciesFirstSeen = new Map();
  for(let generation=1;generation<=50;generation++){
    const scored=evaluatePopulation(population,topology);
    if(generation===50) ranked=rankEvaluations(scored);
    else {
      recordSpeciesDebuts(speciesFirstSeen, scored, topology, generation);
      population=createNextGeneration(scored,topology,{seed,generation,speciesFirstSeen});
    }
  }
  assert.ok(ranked.filter(entry=>hasUpperBracing(entry.genome)).length>=6);
  assert.ok(ranked.some(entry=>entry.result.valid&&hasUpperBracing(entry.genome)&&entry.result.maxStableLoadN>0));
  assert.ok(ranked.filter(entry=>entry.result.valid).length>=18);
  assert.ok(ranked.every(entry=>decodeGenome(entry.genome).faces.every(face=>face.length===3)));
  assert.ok(ranked[0].result.maxStableLoadN>0);
});

test('weight is a small fitness cost but never changes the raw load record',()=>{
  const concept=(index,load,stickLength)=>({index,genome:new Uint16Array([index]),
    result:{valid:true,maxStableLoadKg:load,stickLength}});
  const light=concept(0,1.98,25), heavy=concept(1,2,55), stronger=concept(2,2.25,65);
  assert.equal(loadFitness(light.result),1.93);
  assert.equal(rankEvaluations([heavy,light])[0],light);
  assert.equal(rankEvaluations([stronger,light,heavy])[0],stronger);
  assert.equal(bestRawLoad([light,heavy]),2);
});

test('a rare viable shape species keeps its champion and breeds within its niche',()=>{
  const topology=createTopology(), seed='toothpick-01';
  const population=createInitialPopulation(24,seed,topology);
  const shallow=population[0], name=bridgeSpecies(shallow,topology);
  const other=population.find(g=>bridgeSpecies(g,topology)!==name);
  assert.ok(other,'fixture has contrasting shape species');
  const members=[shallow,...Array(23).fill(other)].map((genome,index)=>({
    genome,index,result:{valid:true,maxStableLoadKg:index?2:1,maxStableLoadN:index?19.62:9.81},
  }));
  const next=createNextGeneration(members,topology,{seed,generation:1,mutationRate:0});
  const descendants=next.filter(g=>bridgeSpecies(g,topology)===name);
  assert.ok(descendants.length>1,'minority strategy breeds descendants, not just one saved champion');
  assert.ok(next.some(g=>bridgeSpecies(g,topology)===bridgeSpecies(other,topology)));
  assert.deepEqual(next,createNextGeneration(members,topology,{seed,generation:1,mutationRate:0}));
});

test('adaptive population response follows mean load and respects deadbands and limits',()=>{
  const pair=(before,after,generation=10)=>[{generation:generation-1,averageKg:before},
    {generation,averageKg:after}];
  assert.deepEqual(planPopulation(48,pair(1,1.2)),{size:50,reason:'improvement'});
  assert.deepEqual(planPopulation(48,pair(1,.8)),{size:46,reason:'decline'});
  assert.equal(planPopulation(48,pair(1,1.029)).size,48);
  assert.equal(planPopulation(48,pair(2,2.04)).size,48);
  assert.equal(planPopulation(48,pair(1,2),0).size,48);
  assert.equal(planPopulation(48,[{...pair(1,2)[0], autoBrace:false},{...pair(1,2)[1], autoBrace:true}]).size,48);
  assert.equal(planPopulation(48,pair(1,2),100).size,52);
  assert.equal(planPopulation(24,pair(1,.5)).size,24);
  assert.equal(planPopulation(190,pair(1,2)).size,192);
  assert.equal(planPopulation(48,[{generation:1,averageKg:1},{generation:3,averageKg:2}]).size,48);
  const flat=Array.from({length:51},(_,i)=>({generation:i+1,averageKg:1}));
  assert.deepEqual(planPopulation(48,flat),{size:48,reason:null});
});

test('larger populations take smaller effective geometric mutation steps',()=>{
  assert.equal(effectiveMutationStrength(.18,24),.18);
  assert.equal(effectiveMutationStrength(.18,96),.09);
  assert.ok(effectiveMutationStrength(.18,192)<.09);
});

test('weak species lose their protected slots after five generations but still compete globally', () => {
  const topology = createTopology(), seed = 'toothpick-01';
  const population = createInitialPopulation(24, seed, topology);
  const weak = population[0], weakName = bridgeSpecies(weak, topology);
  const strong = population.find(g => bridgeSpecies(g, topology) !== weakName);
  assert.ok(strong);
  const score = (genome, index, load) => ({
    genome, index, result: {valid: true, maxStableLoadKg: load, maxStableLoadN: load * 9.81},
  });
  const strongEntries = Array.from({length: 23}, (_, i) => score(strong, i + 1, 11.16));
  const members = [score(weak, 0, 1.79), ...strongEntries];
  const speciesFirstSeen = new Map();
  recordSpeciesDebuts(speciesFirstSeen, strongEntries, topology, 1764);
  recordSpeciesDebuts(speciesFirstSeen, members, topology, 1999);
  assert.equal(speciesFirstSeen.get(weakName), 1999);
  const options = {seed, mutationRate: 0, tournamentSize: 24, speciesFirstSeen};
  const weakPresent = next => next.some(g => genomeKey(g) === genomeKey(weak));
  assert.ok(weakPresent(createNextGeneration(members, topology, {...options, generation: 2003})));
  assert.ok(!weakPresent(createNextGeneration(members, topology, {...options, generation: 2004})));

  recordSpeciesDebuts(speciesFirstSeen, strongEntries, topology, 2005);
  recordSpeciesDebuts(speciesFirstSeen, members, topology, 2010);
  assert.equal(speciesFirstSeen.get(weakName), 1999, 'absence does not reset the grace period');
  const atThreshold = [score(weak, 0, 5.58), ...strongEntries];
  assert.ok(weakPresent(createNextGeneration(atThreshold, topology, {...options, generation: 2010})));
  assert.ok(Array.from({length: 20}, (_, i) => i).some(i => weakPresent(
    createNextGeneration(members, topology, {...options, seed: `ordinary-${i}`, generation: 2010, tournamentSize: 1})
  )), 'a weak bridge can still be selected in a global tournament');
});

test('the configured cap takes precedence over disabled or positive adaptive growth',()=>{
  assert.deepEqual(planPopulation(48,[],0,32),{size:32,reason:'cap'});
  assert.equal(planPopulation(31,[{generation:1,averageKg:1},{generation:2,averageKg:2}],100,32).size,32);
  assert.equal(planPopulation(32,[{generation:1,averageKg:1},{generation:2,averageKg:2}],100,32).size,32);
  assert.throws(()=>planPopulation(32,[],0,23),/Population cap/);
});
