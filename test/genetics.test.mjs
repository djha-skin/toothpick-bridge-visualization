import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPopulation, createTopology, decodeGenome, genomeKey, hasUpperBracing, validateBridge } from '../src/bridge.mjs';
import {
  createNextGeneration,
  evaluatePopulation,
  measurePopulationDiversity,
  rankEvaluations,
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
  let bestLoad = 0;

  for (let generation = 0; generation < 5; generation += 1) {
    const evaluations = evaluatePopulation(population, topology);
    const ranked = rankEvaluations(evaluations);
    assert.ok(ranked[0].result.maxStableLoadN >= bestLoad);
    bestLoad = ranked[0].result.maxStableLoadN;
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
  for(let generation=1;generation<=50;generation++){
    const scored=evaluatePopulation(population,topology);
    if(generation===50) ranked=rankEvaluations(scored);
    else population=createNextGeneration(scored,topology,{seed,generation});
  }
  assert.ok(ranked.filter(entry=>hasUpperBracing(entry.genome)).length>=6);
  assert.ok(ranked.slice(0,5).some(entry=>hasUpperBracing(entry.genome)));
  assert.ok(ranked.every(entry=>entry.result.valid));
  assert.ok(ranked[0].result.maxStableLoadN>0);
});
