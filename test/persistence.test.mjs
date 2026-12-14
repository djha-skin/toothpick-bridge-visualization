import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPopulation, createTopology } from '../src/bridge.mjs';
import { deleteSavedRun, hasSavedRun, loadRun, RUN_STORAGE_KEY, saveRun, validateRunSnapshot, serializeRun, parseRunFile, runFileName } from '../src/persistence.mjs';

function memoryStorage() {
  const data = new Map();
  return {
    getItem(key) { return data.get(key) ?? null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); },
  };
}

function makeRun(topology) {
  return {
    seed: 'save-me',
    generation: 3,
    population: createInitialPopulation(24, 'save-me', topology),
    testedCount: 5,
    selectedIndex: 4,
    progress: 0.42,
    history: [{ generation: 1, bestKg: 1.2, averageKg: 0.8 }, { generation: 2, bestKg: 1.8, averageKg: 1.1 }],
  };
}

test('saved runs round-trip genomes, paused progress, history, and settings locally', () => {
  const storage = memoryStorage();
  const topology = createTopology();
  const run = makeRun(topology);
  saveRun(storage, run, { speed: 8, mutationPercent: 15, mutationStrengthPercent: 24, selectionPressure: 6, glueStrengthPercent: 122 }, topology);

  assert.equal(hasSavedRun(storage), true);
  const restored = loadRun(storage, topology);
  assert.equal(restored.seed, run.seed);
  assert.equal(restored.generation, run.generation);
  assert.deepEqual(restored.population, run.population);
  assert.equal(restored.testedCount, run.testedCount);
  assert.equal(restored.activeIndex, 5);
  assert.equal(restored.selectedIndex, run.selectedIndex);
  assert.equal(restored.progress, run.progress);
  assert.equal(restored.phase, 'paused');
  assert.deepEqual(restored.history,run.history);
  assert.deepEqual(restored.settings, {
    speed: 8,
    mutationPercent: 15,
    mutationStrengthPercent: 24,
    selectionPressure: 6,
    adaptivePercent: 25,
    autoBrace: false,
    maxPopulationSize: 192,
    glueStrengthPercent: 122,
  });

  deleteSavedRun(storage);
  assert.equal(hasSavedRun(storage), false);
  assert.throws(() => loadRun(storage, topology), /no saved run/i);
});

test('saved-run loader rejects damaged, incompatible, and malformed snapshots', () => {
  const storage = memoryStorage();
  const topology = createTopology();
  assert.equal(hasSavedRun(storage), false);
  assert.throws(() => loadRun(storage, topology), /no saved run/i);

  storage.setItem(RUN_STORAGE_KEY, '{not-json');
  assert.throws(() => loadRun(storage, topology), /damaged/i);

  storage.setItem(RUN_STORAGE_KEY, JSON.stringify({ schemaVersion: 0 }));
  assert.throws(() => loadRun(storage, topology), /incompatible/i);

  const run = makeRun(topology);
  saveRun(storage, run, { speed: 2, mutationPercent: 8 }, topology);
  const snapshot = JSON.parse(storage.getItem(RUN_STORAGE_KEY));
  snapshot.population[0][0] = 65_536;
  assert.throws(() => validateRunSnapshot(snapshot, topology), /invalid genome/i);

  const legacySettings = JSON.parse(storage.getItem(RUN_STORAGE_KEY));
  delete legacySettings.settings.mutationStrengthPercent;
  delete legacySettings.settings.selectionPressure;
  assert.deepEqual(validateRunSnapshot(legacySettings, topology).settings, {
    speed: 2,
    mutationPercent: 8,
    mutationStrengthPercent: 18,
    selectionPressure: 3,
    adaptivePercent: 25,
    autoBrace: false,
    maxPopulationSize: 192,
    glueStrengthPercent: 44,
  });

  const invalidGlue = JSON.parse(storage.getItem(RUN_STORAGE_KEY));
  invalidGlue.settings.glueStrengthPercent = 200;
  assert.throws(() => validateRunSnapshot(invalidGlue, topology), /invalid evolution settings/i);
  const invalidSpeed = JSON.parse(storage.getItem(RUN_STORAGE_KEY));
  invalidSpeed.settings.speed = 9;
  assert.throws(() => validateRunSnapshot(invalidSpeed, topology), /invalid evolution settings/i);

  const previousGeometry = JSON.parse(storage.getItem(RUN_STORAGE_KEY));
  previousGeometry.modelVersion = 'variable-truss-v2';
  assert.throws(() => validateRunSnapshot(previousGeometry, topology), /incompatible/i);

  snapshot.schemaVersion = 1;
  snapshot.modelVersion = 'triangular-truss-v1';
  assert.throws(() => validateRunSnapshot(snapshot, topology), /incompatible/i);
});

test('restoring a completed generation returns it ready to inspect/evolve', () => {
  const topology = createTopology();
  const run = {
    ...makeRun(topology),
    testedCount: 24,
    selectedIndex: 2,
    progress: 1,
  };
  const storage = memoryStorage();
  saveRun(storage, run, { speed: 2, mutationPercent: 8 }, topology);
  const restored = loadRun(storage, topology);

  assert.equal(restored.phase, 'generation-complete');
  assert.equal(restored.activeIndex, -1);
  assert.equal(restored.selectedIndex, 2);
});

test('fractional measured stock persists; older untuned geometry cannot be restored',()=>{
  const t=createTopology({toothpickMm:63.5}), storage=memoryStorage();
  const run=makeRun(t);run.population=Array(48).fill(t.baselineGenome);
  saveRun(storage,run,{adaptivePercent:40},t);
  const current=loadRun(storage);
  assert.equal(current.toothpickMm,63.5);
  assert.equal(current.population.length,48);
  assert.equal(current.settings.adaptivePercent,40);
  assert.throws(()=>loadRun(storage,createTopology()),/do not match/);
  const legacy=JSON.parse(storage.getItem(RUN_STORAGE_KEY));
  legacy.schemaVersion=10;legacy.modelVersion='freeform-three-four-cells-v7';
  assert.throws(()=>validateRunSnapshot(legacy),/incompatible with measured cut lengths/);
});

test('species debuts survive a restore and buildable saves without them still load', () => {
  const topology = createTopology(), storage = memoryStorage();
  const run = makeRun(topology);
  run.speciesFirstSeen = new Map([['Low truss', 1], ['Central crown', 3]]);
  saveRun(storage, run, {}, topology);
  assert.deepEqual(loadRun(storage).speciesFirstSeen, run.speciesFirstSeen);
  const existing = JSON.parse(storage.getItem(RUN_STORAGE_KEY));
  delete existing.speciesFirstSeen;
  assert.deepEqual(validateRunSnapshot(existing).speciesFirstSeen, new Map());
  existing.speciesFirstSeen = [['Low truss', 4]];
  assert.throws(() => validateRunSnapshot(existing), /invalid species debut/i);
});

test('the bracing setting and scoring mode survive restore, and legacy saves default to off', () => {
  const t=createTopology({autoBrace:true}), storage=memoryStorage();
  const run=makeRun(t);
  run.history[0].autoBrace=false;
  run.history[1].autoBrace=true;
  saveRun(storage,run,{},t);
  const current=loadRun(storage);
  assert.equal(current.settings.autoBrace,true);
  assert.deepEqual(current.history,run.history);
  const legacy=JSON.parse(storage.getItem(RUN_STORAGE_KEY));
  delete legacy.settings.autoBrace;
  assert.equal(validateRunSnapshot(legacy).settings.autoBrace,false);
  legacy.settings.autoBrace='true';
  assert.throws(()=>validateRunSnapshot(legacy),/invalid evolution settings/);
});

test('portable JSON round-trips the complete run and validates invalid imports', () => {
  const t=createTopology({autoBrace:true,toothpickMm:63.5}), run=makeRun(t);
  run.seed='Pine Creek / West';
  run.speciesFirstSeen=new Map([['Low truss',1]]);
  const payload=serializeRun(run,{maxPopulationSize:32},t);
  const imported=parseRunFile(payload);
  assert.equal(runFileName(run),'bridge-lab-pine-creek-west-gen-3.json');
  assert.equal(imported.toothpickMm,63.5);
  assert.deepEqual(imported.population,run.population);
  assert.equal(imported.settings.maxPopulationSize,32);
  assert.equal(imported.settings.autoBrace,true);
  assert.equal(imported.progress,run.progress);
  assert.deepEqual(imported.speciesFirstSeen,run.speciesFirstSeen);
  assert.throws(()=>parseRunFile('not json'),/not readable JSON/);
  assert.throws(()=>parseRunFile(' '.repeat(2*1024*1024+1)),/larger than 2 MB/);
  const bad=JSON.parse(payload); bad.settings.maxPopulationSize=193;
  assert.throws(()=>parseRunFile(JSON.stringify(bad)),/invalid evolution settings/);
});
