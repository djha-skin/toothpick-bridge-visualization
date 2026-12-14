import { createTopology, DEFAULT_BRIDGE_CONFIG, MAX_GENOME_LENGTH, validateBridge } from './bridge.mjs';
import { DEFAULT_ADAPTIVE_PERCENT, MAX_POPULATION_SIZE, MIN_POPULATION_SIZE } from './genetics.mjs';

export const RUN_STORAGE_KEY = 'toothpick-bridge-lab:run:v1';
export const MAX_RUN_FILE_BYTES = 2 * 1024 * 1024;
export const RUN_SCHEMA_VERSION = 11;
export const RUN_MODEL_VERSION = 'freeform-buildable-mm-triangles-v8';

function integerInRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

export function createRunSnapshot(run, settings = {}, topology) {
  return {
    schemaVersion: RUN_SCHEMA_VERSION,
    modelVersion: RUN_MODEL_VERSION,
    topology: {
      span: topology.span,
      maxSticks: topology.maxSticks,
      toothpickMm: topology.toothpickMm,
    },
    seed: String(run.seed),
    generation: run.generation,
    populationSize: run.population.length,
    population: run.population.map(genome => Array.from(genome)),
    testedCount: run.testedCount,
    selectedIndex: run.selectedIndex,
    progress: run.progress,
    history: run.history.map(point => ({
      generation: point.generation,
      bestKg: point.bestKg,
      averageKg: point.averageKg,
      autoBrace: point.autoBrace,
    })),
    speciesFirstSeen: [...(run.speciesFirstSeen ?? [])],
    settings: {
      speed: Number(settings.speed ?? 2),
      mutationPercent: Number(settings.mutationPercent ?? 8),
      mutationStrengthPercent: Number(settings.mutationStrengthPercent ?? 18),
      selectionPressure: Number(settings.selectionPressure ?? 3),
      glueStrengthPercent: Number(settings.glueStrengthPercent ?? 44),
      adaptivePercent: Number(settings.adaptivePercent ?? DEFAULT_ADAPTIVE_PERCENT),
      autoBrace: topology.autoBrace,
      maxPopulationSize: Number(settings.maxPopulationSize ?? MAX_POPULATION_SIZE),
    },
  };
}

export function validateRunSnapshot(snapshot, topology) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new TypeError('Saved run is not a valid object.');
  }
  if(snapshot.schemaVersion!==RUN_SCHEMA_VERSION||snapshot.modelVersion!==RUN_MODEL_VERSION) {
    throw new Error('This saved run is incompatible with measured cut lengths. Start a new run to make buildable bridges.');
  }
  topology??=createTopology({toothpickMm:snapshot.topology?.toothpickMm});
  const expectedTopology = {
    span: topology.span ?? DEFAULT_BRIDGE_CONFIG.span,
    maxSticks: topology.maxSticks ?? DEFAULT_BRIDGE_CONFIG.maxSticks,
    toothpickMm: topology.toothpickMm,
  };
  if (!snapshot.topology || Object.keys(expectedTopology).some(key => snapshot.topology[key] !== expectedTopology[key])) {
    throw new Error('Saved run settings do not match this bridge model.');
  }
  if (typeof snapshot.seed !== 'string' || !snapshot.seed.trim() || snapshot.seed.length > 48) {
    throw new Error('Saved run has an invalid seed.');
  }
  if (!integerInRange(snapshot.generation, 1, 1_000_000)) {
    throw new Error('Saved run has an invalid generation number.');
  }
  if (!Array.isArray(snapshot.population) || snapshot.population.length < 1 || snapshot.population.length > MAX_POPULATION_SIZE
    || snapshot.populationSize !== snapshot.population.length) {
    throw new Error('Saved run has an invalid population.');
  }
  const population = snapshot.population.map((genes, index) => {
    if (!Array.isArray(genes) || genes.length > MAX_GENOME_LENGTH
      || genes.some(gene => !Number.isInteger(gene) || gene < 0 || gene > 0xffff)) {
      throw new Error(`Saved bridge ${index + 1} has an invalid genome.`);
    }
    const genome = new Uint16Array(genes);
    const validation = validateBridge(genome, topology);
    if (!validation.valid) throw new Error(`Saved bridge ${index + 1} is invalid: ${validation.issues.join(', ')}.`);
    return genome;
  });
  if (!integerInRange(snapshot.testedCount, 0, population.length)) {
    throw new Error('Saved run has an invalid test count.');
  }
  if (!integerInRange(snapshot.selectedIndex, 0, population.length - 1)) {
    throw new Error('Saved run has an invalid selected bridge.');
  }
  if (typeof snapshot.progress !== 'number' || !Number.isFinite(snapshot.progress)
    || snapshot.progress < 0 || snapshot.progress > 1) {
    throw new Error('Saved run has an invalid load-test position.');
  }
  if (!Array.isArray(snapshot.history) || snapshot.history.length > 1000) {
    throw new Error('Saved run has invalid generation history.');
  }
  let preceding=0;
  const history = snapshot.history.map(point => {
    if (!point || !integerInRange(point.generation, 1, 1_000_000)
      || !Number.isFinite(point.bestKg) || point.bestKg < 0
      || !Number.isFinite(point.averageKg) || point.averageKg < 0) {
      throw new Error('Saved run contains an invalid history entry.');
    }
    if(point.generation<=preceding||point.generation>snapshot.generation)
      throw new Error('Saved run contains misordered generation history.');
    preceding=point.generation;
    if (point.autoBrace !== undefined && typeof point.autoBrace !== 'boolean')
      throw new Error('Saved run contains an invalid bracing history entry.');
    return {generation:point.generation,bestKg:point.bestKg,averageKg:point.averageKg,
      ...(point.autoBrace === undefined ? {} : {autoBrace:point.autoBrace})};
  });
  // Optional in existing buildable saves. Their shape groups get one initial grace period.
  const debuts = snapshot.speciesFirstSeen === undefined ? [] : snapshot.speciesFirstSeen;
  if (!Array.isArray(debuts) || debuts.length > 9) {
    throw new Error('Saved run has invalid species history.');
  }
  const speciesFirstSeen = new Map();
  for (const entry of debuts) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string'
      || !entry[0].trim() || entry[0].length > 48 || speciesFirstSeen.has(entry[0])
      || !integerInRange(entry[1], 1, snapshot.generation)) {
      throw new Error('Saved run contains an invalid species debut.');
    }
    speciesFirstSeen.set(...entry);
  }
  const settings = snapshot.settings;
  const mutationStrengthPercent = settings?.mutationStrengthPercent ?? 18;
  const selectionPressure = settings?.selectionPressure ?? 3;
  const adaptivePercent = settings?.adaptivePercent ?? DEFAULT_ADAPTIVE_PERCENT;
  const autoBrace = settings?.autoBrace === undefined ? DEFAULT_BRIDGE_CONFIG.autoBrace : settings.autoBrace;
  const maxPopulationSize = settings?.maxPopulationSize === undefined ? MAX_POPULATION_SIZE : settings.maxPopulationSize;
  if (!settings || typeof autoBrace !== 'boolean' || !integerInRange(settings.speed, 1, 8)
    || !integerInRange(settings.mutationPercent, 1, 30)
    || !integerInRange(mutationStrengthPercent, 5, 30)
    || !integerInRange(selectionPressure, 1, 8)
    || !integerInRange(adaptivePercent, 0, 100)
    || !integerInRange(maxPopulationSize, MIN_POPULATION_SIZE, MAX_POPULATION_SIZE)
    || !integerInRange(settings.glueStrengthPercent, 44, 144)) {
    throw new Error('Saved run has invalid evolution settings.');
  }
  const activeIndex = snapshot.testedCount < population.length ? snapshot.testedCount : -1;
  return {
    seed: snapshot.seed,
    toothpickMm: topology.toothpickMm,
    generation: snapshot.generation,
    population,
    testedCount: snapshot.testedCount,
    activeIndex,
    selectedIndex: snapshot.selectedIndex,
    progress: activeIndex < 0 ? 1 : snapshot.progress,
    history,
    speciesFirstSeen,
    settings: {
      speed: settings.speed,
      mutationPercent: settings.mutationPercent,
      mutationStrengthPercent,
      selectionPressure,
      adaptivePercent,
      autoBrace,
      maxPopulationSize,
      glueStrengthPercent: settings.glueStrengthPercent,
    },
    phase: activeIndex < 0 ? 'generation-complete'
      : snapshot.testedCount > 0 || snapshot.progress > 0 ? 'paused' : 'ready',
  };
}

export function serializeRun(run, settings, topology) {
  return JSON.stringify(createRunSnapshot(run, settings, topology));
}

export function parseRunFile(serialized) {
  if (typeof serialized !== 'string') throw new TypeError('Expected a Bridge Lab JSON file.');
  if (serialized.length > MAX_RUN_FILE_BYTES) throw new Error('Run file is larger than 2 MB.');
  let snapshot;
  try {
    snapshot = JSON.parse(serialized.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('This file is not readable JSON.');
  }
  return validateRunSnapshot(snapshot);
}

export function runFileName(run) {
  const seed = String(run.seed).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  return `bridge-lab-${seed || 'run'}-gen-${run.generation}.json`;
}

export function saveRun(storage, run, settings, topology) {
  storage.setItem(RUN_STORAGE_KEY, serializeRun(run, settings, topology));
}

export function loadRun(storage, topology) {
  const serialized = storage.getItem(RUN_STORAGE_KEY);
  if (!serialized) throw new Error('There is no saved run in this browser yet.');
  let snapshot;
  try {
    snapshot = JSON.parse(serialized);
  } catch {
    throw new Error('The saved run is damaged and could not be read.');
  }
  return validateRunSnapshot(snapshot, topology);
}

export function deleteSavedRun(storage) {
  storage.removeItem(RUN_STORAGE_KEY);
}

export function hasSavedRun(storage) {
  try {
    return Boolean(storage.getItem(RUN_STORAGE_KEY));
  } catch {
    return false;
  }
}
