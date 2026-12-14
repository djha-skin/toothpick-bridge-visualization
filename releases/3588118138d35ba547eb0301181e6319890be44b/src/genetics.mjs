import { cloneGenome, createInitialPopulation, deriveBridge, genomeKey, mutateGraph, crossoverGraphs, hasUpperBracing, validateBridge } from './bridge.mjs';
import { createRandom, randomInt } from './random.mjs';
import { evaluateBridge } from './truss.mjs';

export const DEFAULT_GA_CONFIG = Object.freeze({
  populationSize: 24,
  eliteCount: 2,
  tournamentSize: 3,
  mutationRate: 0.08,
  mutationStrength: 0.18,
});

const GENE_MAX = 0xffff;

export const MASS_COST_KG = .002;
export const MIN_POPULATION_SIZE = 24;
export const MAX_POPULATION_SIZE = 192;
export const DEFAULT_ADAPTIVE_PERCENT = 25;
export const SPECIES_GRACE_GENERATIONS = 5;
export const SPECIES_MIN_LOAD_RATIO = 0.5;

export function loadFitness(result) {
  const raw = result?.maxStableLoadKg ?? (result?.maxStableLoadN ?? 0) / 9.81;
  const mass = Number.isFinite(result?.stickLength) ? Math.max(0,result.stickLength) : 0;
  return Number.isFinite(raw) ? Math.max(0,raw)-MASS_COST_KG*mass : Number.MAX_VALUE;
}

export function bestRawLoad(evaluations) {
  return evaluations.reduce((best,{result})=>result?.valid!==false &&
    Number.isFinite(result?.maxStableLoadKg) ? Math.max(best,result.maxStableLoadKg) : best,0);
}

// A single controller responds only to completed raw generation means.
export function planPopulation(size,history,adaptivePercent=DEFAULT_ADAPTIVE_PERCENT,maxPopulationSize=MAX_POPULATION_SIZE) {
  if (!Number.isInteger(maxPopulationSize) || maxPopulationSize < MIN_POPULATION_SIZE || maxPopulationSize > MAX_POPULATION_SIZE)
    throw new RangeError("Population cap must be between 24 and 192.");
  if (size > maxPopulationSize) return {size:maxPopulationSize,reason:"cap"};
  const same={size, reason:null};
  const latest=history.at(-1), previous=history.at(-2);
  if(!latest||!previous||latest.generation-previous.generation!==1||latest.autoBrace!==previous.autoBrace||adaptivePercent<=0) return same;
  const change=latest.averageKg-previous.averageKg;
  const relative=change/Math.max(.03,previous.averageKg);
  if(Math.abs(change)<.03||Math.abs(relative)<.03) return same;
  const limit=Math.floor(size*.1);
  const delta=Math.max(-limit,Math.min(limit,Math.sign(relative)*Math.round(size*(adaptivePercent/100)*Math.abs(relative))));
  const next=Math.max(MIN_POPULATION_SIZE,Math.min(maxPopulationSize,size+delta));
  return next===size?same:{size:next,reason:next>size?'improvement':'decline'};
}

export function effectiveMutationStrength(strength,size) {
  return strength*Math.sqrt(MIN_POPULATION_SIZE/Math.max(MIN_POPULATION_SIZE,size));
}

const speciesCache=new WeakMap();
export function bridgeSpecies(genome,topology) {
  const cached=speciesCache.get(genome);
  if(cached && cached.topology===topology) return cached.name;
  const {nodes,members}=deriveBridge(genome,topology);
  const bins=[0,0,0,0];
  for(const {x,y} of nodes) bins[Math.min(3,Math.floor(x/2))]=Math.max(bins[Math.min(3,Math.floor(x/2))],y);
  let species;
  if(Math.max(...bins)<.83) species='Low truss';
  else if(Math.abs((bins[0]+bins[1])-(bins[2]+bins[3]))>.62) species='One-sided rise';
  else if(bins.filter(y=>y>=.83).length>=3) species='Broad upper web';
  else if(Math.max(bins[1],bins[2])>=Math.max(bins[0],bins[3])+.18) species='Central crown';
  else species='Raised shoulders';
  // Sparse and heavily braced designs can be different strategies even with
  // a similar roof profile; separate especially dense webs from their peers.
  if(members.length>=85&&species!=='Low truss') species='Dense '+species.toLowerCase();
  speciesCache.set(genome,{topology,name:species});
  return species;
}

export function groupSpecies(evaluations,topology) {
  const groups=new Map();
  for(const entry of evaluations){
    if(entry.result?.valid===false) continue;
    const name=bridgeSpecies(entry.genome,topology);
    if(!groups.has(name)) groups.set(name,{name,members:[]});
    groups.get(name).members.push(entry);
  }
  return [...groups.values()].sort((a,b)=>a.name.localeCompare(b.name));
}

export function recordSpeciesDebuts(firstSeen, evaluations, topology, generation) {
  for (const {name} of groupSpecies(evaluations, topology)) {
    if (!firstSeen.has(name)) firstSeen.set(name, generation);
  }
}

export function compareEvaluations(left, right) {
  const leftValid = left.result?.valid !== false;
  const rightValid = right.result?.valid !== false;
  if (leftValid !== rightValid) return leftValid ? -1 : 1;

  const fitnessDifference = loadFitness(right.result) - loadFitness(left.result);
  if (fitnessDifference !== 0) return fitnessDifference;

  const leftSticks = left.result?.stickCount ?? Number.MAX_SAFE_INTEGER;
  const rightSticks = right.result?.stickCount ?? Number.MAX_SAFE_INTEGER;
  if (leftSticks !== rightSticks) return leftSticks - rightSticks;
  return genomeKey(left.genome).localeCompare(genomeKey(right.genome));
}

export function evaluatePopulation(population, topology, evaluate = evaluateBridge, options = {}) {
  return population.map((genome, index) => ({
    index,
    genome: cloneGenome(genome),
    result: evaluate(genome, topology, options),
  }));
}

export function rankEvaluations(evaluations) {
  return evaluations.slice().sort(compareEvaluations);
}

export function createFirstGeneration(seed, topology, config = {}) {
  const populationSize = config.populationSize ?? DEFAULT_GA_CONFIG.populationSize;
  return createInitialPopulation(populationSize, seed, topology);
}

export function normalizeGenome(genome, topology) {
  if (!(genome instanceof Uint16Array) && !Array.isArray(genome)) {
    throw new TypeError('Genome must be a Uint16Array or an array of integer genes');
  }
  for (const gene of genome) {
    if (!Number.isInteger(gene) || gene < 0 || gene > GENE_MAX) {
      throw new RangeError('Genome genes must be integers between 0 and 65535');
    }
  }
  const normalized = cloneGenome(genome);
  const validation = validateBridge(normalized, topology);
  if (!validation.valid) throw new RangeError(`Invalid bridge geometry: ${validation.issues.join(', ')}`);
  return normalized;
}

function tournamentWinner(evaluations, random, tournamentSize, excludedIndex = -1) {
  const eligible = excludedIndex<0||evaluations.length===1 ? evaluations :
    evaluations.filter(candidate=>candidate.index!==excludedIndex);
  const draws=Math.min(eligible.length,tournamentSize), swap=new Map();
  let winner;
  for(let i=0;i<draws;i++){
    const pick=randomInt(random,i,eligible.length-1), entry=eligible[swap.get(pick)??pick];
    swap.set(pick,swap.get(i)??i);
    if(!winner||compareEvaluations(entry,winner)<0) winner=entry;
  }
  return winner;
}

/**
 * Produce the next population. The seed and generation number fully determine
 * parent selection, crossover, and mutation; rendering never consumes RNG.
 */
export function createNextGeneration(evaluations, topology, options = {}) {
  const populationSize = options.populationSize ?? evaluations.length;
  const eliteCount = options.eliteCount ?? DEFAULT_GA_CONFIG.eliteCount;
  const tournamentSize = options.tournamentSize ?? DEFAULT_GA_CONFIG.tournamentSize;
  const mutationRate = options.mutationRate ?? DEFAULT_GA_CONFIG.mutationRate;
  const mutationStrength = options.mutationStrength ?? DEFAULT_GA_CONFIG.mutationStrength;
  const seed = options.seed ?? 'bridge-lab';
  const generation = options.generation ?? 1;

  if (!Number.isInteger(populationSize) || populationSize < 1) {
    throw new RangeError('Population size must be a positive integer');
  }
  if (!Number.isInteger(eliteCount) || eliteCount < 0 || eliteCount > populationSize) {
    throw new RangeError('Elite count must be an integer between zero and the population size');
  }
  if (!Number.isInteger(tournamentSize) || tournamentSize < 1) {
    throw new RangeError('Tournament size must be a positive integer');
  }
  if (!Number.isFinite(mutationRate) || mutationRate < 0 || mutationRate > 1) {
    throw new RangeError('Mutation rate must be between zero and one');
  }
  if (!Number.isFinite(mutationStrength) || mutationStrength <= 0 || mutationStrength > 1) {
    throw new RangeError('Mutation strength must be greater than zero and at most one');
  }
  if (evaluations.length === 0) throw new RangeError('Cannot evolve an empty population');

  const viable=evaluations.filter(entry=>entry.result?.valid!==false);
  // A restored generation can legally contain only mechanisms. Start from
  // fresh deterministic candidates rather than declaring one the champion.
  if(!viable.length) return createInitialPopulation(populationSize,`${seed}:recovery:${generation}`,topology);
  const ranked = rankEvaluations(viable);
  const random = createRandom(`${seed}:generation:${generation}`);
  const next = ranked.slice(0, Math.min(eliteCount, populationSize)).map(item => cloneGenome(item.genome));
  const minimumNicheLoad = bestRawLoad(ranked) * SPECIES_MIN_LOAD_RATIO;
  const niches = groupSpecies(ranked, topology).filter(({name, members}) => {
    const debut = options.speciesFirstSeen?.get(name) ?? (options.speciesFirstSeen ? generation : 1);
    return generation - debut < SPECIES_GRACE_GENERATIONS || bestRawLoad(members) >= minimumNicheLoad;
  });
  const protectedMembers = new Set(niches.flatMap(({members}) => members));
  const kept=new Set(ranked.slice(0,eliteCount).map(e=>e.index));
  // Preserve the best raw-load bridge as a reference even if a lighter
  // candidate gets the top fitness rank.
  const strongest=ranked.reduce((best,e)=>!best||e.result.maxStableLoadN>best.result.maxStableLoadN?e:best,null);
  if(strongest&&!kept.has(strongest.index)&&next.length<populationSize){
    next.push(cloneGenome(strongest.genome));kept.add(strongest.index);
  }
  if(populationSize>=8){
    for(const {members:[champion]} of niches){
      if(!kept.has(champion.index)&&next.length<populationSize){
        next.push(cloneGenome(champion.genome));kept.add(champion.index);
      }
    }
  }
  // Keep an upper-braced exploration lane where exact cuts made many
  // coordinates immovable, without bypassing the species protection floor.
  const deep = populationSize >= 8
    ? ranked.filter(e => protectedMembers.has(e) && hasUpperBracing(e.genome))
    : [];
  let deepQuota=deep.length?Math.max(0,Math.min(12,Math.floor(populationSize/4))-next.filter(hasUpperBracing).length):0;
  let childNumber=0;
  const effectiveStrength=effectiveMutationStrength(mutationStrength,populationSize);
  while (next.length < populationSize) {
    const protectedDepth=deepQuota>0;
    const pool=protectedDepth?deep:niches.length&&childNumber%2===0?
      niches[Math.floor(childNumber/2)%niches.length].members:ranked;
    childNumber++;
    const parentA = tournamentWinner(pool, random, tournamentSize);
    const parentB = tournamentWinner(pool, random, tournamentSize, parentA.index);
    let child = crossoverGraphs(parentA.genome, parentB.genome, topology, random);
    for (let i = 0; i < 12; i++) if (random() < mutationRate)
      child = mutateGraph(child, topology, random, effectiveStrength * 2);
    if(protectedDepth){
      if(!hasUpperBracing(child)) child=cloneGenome(parentA.genome);
      deepQuota--;
    }
    next.push(child);
  }
  return next;
}

export function measurePopulationDiversity(population) {
  if (!population.length) return { uniqueCount: 0, uniquePercent: 0, meanGeneDistancePercent: 0 };
  const uniqueCount = new Set(population.map(genomeKey)).size;
  let totalDistance = 0;
  let pairCount = 0;
  for (let first = 0; first < population.length; first += 1) {
    for (let second = first + 1; second < population.length; second += 1) {
      const left = population[first];
      const right = population[second];
      const length = Math.min(left.length, right.length);
      let distance = 0;
      for (let gene = 0; gene < length; gene += 1) {
        distance += Math.abs(left[gene] - right[gene]) / GENE_MAX;
      }
      totalDistance += (distance + Math.abs(population[first].length - population[second].length)) / Math.max(1, population[first].length, population[second].length);
      pairCount += 1;
    }
  }
  const meanGeneDistance = pairCount ? totalDistance / pairCount : 0;
  return {
    uniqueCount,
    uniquePercent: uniqueCount / population.length * 100,
    meanGeneDistancePercent: meanGeneDistance * 100,
  };
}

export function evolveOneGeneration(population, topology, options = {}) {
  const evaluations = evaluatePopulation(population, topology);
  return {
    evaluations,
    ranked: rankEvaluations(evaluations),
    nextPopulation: createNextGeneration(evaluations, topology, options),
  };
}

export function countSticks(genome, topology) {
  return deriveBridge(genome, topology).members.length;
}

export function selectBest(evaluations) {
  return rankEvaluations(evaluations)[0] ?? null;
}
