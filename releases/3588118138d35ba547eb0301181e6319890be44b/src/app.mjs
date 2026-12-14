import { createInitialPopulation, createTopology, deriveBridge, makeCutList } from './bridge.mjs';
import {
  bestRawLoad,
  createNextGeneration,
  MAX_POPULATION_SIZE,
  MIN_POPULATION_SIZE,
  planPopulation,
  evaluatePopulation,
  effectiveMutationStrength,
  measurePopulationDiversity,
  rankEvaluations,
  recordSpeciesDebuts,
} from './genetics.mjs';
import { loadTestDurationMs, sampleLoadTest } from './playback.mjs';
import { drawBridge } from './renderer.mjs';
import { DEFAULT_MATERIAL } from './truss.mjs';
import { updateGenerationHistory, updateSummary, renderPopulation, renderSpecies, CANDIDATE_PAGE_SIZE } from './ui.mjs';
import { deleteSavedRun, hasSavedRun, loadRun, MAX_RUN_FILE_BYTES, parseRunFile, runFileName, saveRun, serializeRun } from './persistence.mjs';

const POPULATION_SIZE = 24;
const ELITE_COUNT = 2;
let topology = createTopology();
const stockInput = document.querySelector('#toothpick-mm');
const bridgeCanvas = document.querySelector('#bridge-canvas');
const historyCanvas = document.querySelector('#history-canvas');
const historyDescription = document.querySelector('#history-description');
const populationGrid = document.querySelector('#population-grid');
const leaderboard = document.querySelector('#leaderboard');
const speciesList = document.querySelector('#species-list');
const pages = document.querySelector('#candidate-pages');
const diversityCache = new WeakMap();
const seedInput = document.querySelector('#seed-input');
const speedControl = document.querySelector('#speed-control');
const mutationControl = document.querySelector('#mutation-control');
const mutationStrengthControl = document.querySelector('#mutation-strength-control');
const selectionPressureControl = document.querySelector('#selection-pressure-control');
const glueControl = document.querySelector('#glue-control');
const braceControl = document.querySelector('#brace-control');
const adaptiveControl = document.querySelector('#adaptive-control');
const capControl = document.querySelector('#population-cap');
const runFileInput = document.querySelector('#import-run-file');
const runFileStatus = document.querySelector('#run-file-status');
const surpriseControl = document.querySelector('#surprise-toggle');
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

let state;
let populationCap = MAX_POPULATION_SIZE;
let surpriseMode = false;
let animationId = null;
let generationTimer = null;
let evaluationWorker = null;
let nextEvaluationId = 1;
const pendingEvaluations = new Map();

function updateGlueReadout() {
  const ratio = Number(glueControl.value) / 100;
  const capacityN = Math.round(DEFAULT_MATERIAL.tensileStrengthN * ratio);
  document.querySelector('#glue-value').textContent = `${glueControl.value}% of wood tension (~${capacityN} N)`;
}

function placeholderEvaluations(population) {
  return population.map((genome, index) => ({
    index,
    genome,
    result: {
      valid: true,
      collapsed: false,
      maxStableLoadN: 0,
      maxStableLoadKg: 0,
      failureLoadN: 0,
      events: [],
      stickCount: deriveBridge(genome, topology).members.length,
    },
  }));
}

function makeGeneration(seed, generation, population) {
  return {
    seed,
    generation,
    population,
    evaluations: placeholderEvaluations(population),
    testedCount: 0,
    activeIndex: 0,
    selectedIndex: 0,
    progress: 0,
    replayProgress: 0,
    phase: 'preparing',
    autoRun: false,
    history: [],
    speciesFirstSeen: new Map(),
    resizeNote: '',
    cardPage: 0,
    lastTimestamp: null,
  };
}

function cancelPendingWork() {
  if (animationId !== null) cancelAnimationFrame(animationId);
  if (generationTimer !== null) clearTimeout(generationTimer);
  animationId = null;
  generationTimer = null;
}

function createEvaluationWorker() {
  if (evaluationWorker || typeof Worker === 'undefined') return evaluationWorker;
  try {
    evaluationWorker = new Worker(new URL('./evaluation-worker.mjs', import.meta.url), { type: 'module' });
    evaluationWorker.addEventListener('message', event => {
      const pending = pendingEvaluations.get(event.data.id);
      if (!pending) return;
      pendingEvaluations.delete(event.data.id);
      if (event.data.error) pending.reject(new Error(event.data.error));
      else pending.resolve(event.data.evaluations);
    });
    evaluationWorker.addEventListener('error', event => {
      for (const pending of pendingEvaluations.values()) pending.reject(event.error ?? new Error('Evaluation worker failed.'));
      pendingEvaluations.clear();
      evaluationWorker.terminate();
      evaluationWorker = null;
    });
  } catch {
    evaluationWorker = null;
  }
  return evaluationWorker;
}

function evaluatePopulationOffThread(population) {
  const material = { glueStrengthRatio: Number(glueControl.value) / 100 };
  const evaluationTopology = topology;
  const worker = createEvaluationWorker();
  if (!worker) {
    return new Promise(resolve => setTimeout(() => resolve(
      evaluatePopulation(population, evaluationTopology, undefined, { material }),
    ), 0));
  }
  const id = nextEvaluationId++;
  return new Promise((resolve, reject) => {
    pendingEvaluations.set(id, { resolve, reject });
    worker.postMessage({
      id,
      population: population.map(genome => Array.from(genome)),
      topology: {
        span: evaluationTopology.span, maxSticks: evaluationTopology.maxSticks,
        toothpickMm: evaluationTopology.toothpickMm, autoBrace: evaluationTopology.autoBrace,
      },
      material,
    });
  }).catch(() => new Promise(resolve => setTimeout(() => resolve(
    evaluatePopulation(population, evaluationTopology, undefined, { material }),
  ), 0)));
}

async function prepareGeneration(targetState, phaseAfter = 'ready') {
  render();
  try {
    const evaluations = await evaluatePopulationOffThread(targetState.population);
    if (state !== targetState) return;
    targetState.evaluations = evaluations;
    targetState.phase = phaseAfter;
    if (phaseAfter === 'generation-complete') recordGeneration(true);
    render();
    if (targetState.autoRun) {
      if (surpriseMode) fastCompleteGeneration();
      else startAnimation();
    }
  } catch (error) {
    if (state === targetState) {
      targetState.phase = 'ready';
      document.querySelector('#test-status').textContent = error.message || 'Bridge evaluation failed.';
      render();
    }
  }
}

function startNewRun(seed) {
  let nextTopology;
  try {
    nextTopology=createTopology({toothpickMm:stockInput.valueAsNumber,autoBrace:braceControl.checked});
  } catch(error) {
    document.querySelector('#test-status').textContent=error.message;
    stockInput.focus();
    return;
  }
  cancelPendingWork();
  topology=nextTopology;
  surpriseMode = false;
  const nextSeed = seed.trim() || 'toothpick-01';
  seedInput.value = nextSeed;
  const population = createInitialPopulation(POPULATION_SIZE, nextSeed, topology);
  state = makeGeneration(nextSeed, 1, population);
  state.history = [];
  void prepareGeneration(state);
}

function refreshBracing() {
  if (topology.autoBrace === braceControl.checked) return;
  cancelPendingWork();
  surpriseMode = false;
  topology = {...topology, autoBrace: braceControl.checked};
  const complete = state.testedCount >= state.population.length;
  const nextPhase = complete ? 'generation-complete' : state.testedCount ? 'paused' : 'ready';
  state = {
    ...state,
    evaluations: placeholderEvaluations(state.population),
    phase: 'preparing',
    autoRun: false,
    progress: complete ? 1 : 0,
    replayProgress: 0,
    lastTimestamp: null,
  };
  void prepareGeneration(state, nextPhase);
}

function testedEvaluations() {
  return state.phase === "preparing" ? [] : state.evaluations.filter(item => item.index < state.testedCount);
}

function generationStats() {
  const tested = testedEvaluations();
  if (!tested.length) return { bestKg: Number.NaN, averageKg: Number.NaN };
  const loads = tested.map(item => item.result.maxStableLoadKg).filter(Number.isFinite);
  return {
    bestKg: bestRawLoad(tested),
    averageKg: loads.length ? loads.reduce((sum, value) => sum + value, 0) / loads.length : 0,
  };
}

function selectedEvaluation() {
  return state.evaluations[state.selectedIndex] ?? state.evaluations[0];
}

function visibleProgress() {
  if (state.phase === 'running') return state.progress;
  if (state.phase === 'replay') return state.replayProgress;
  if (state.phase === 'paused' && state.selectedIndex === state.activeIndex && state.activeIndex >= state.testedCount) {
    return state.progress;
  }
  if (state.selectedIndex < state.testedCount) return 1;
  return 0;
}

function visibleFrame(evaluation) {
  const progress = visibleProgress();
  return sampleLoadTest(evaluation.result, progress);
}

function firstFailureDescription(result) {
  const failure = result.events?.flatMap(event => event.memberFailures ?? [])[0];
  if (!failure) return 'static stability';
  if (failure.cause === 'glue') return `glue joint at ${failure.endpointId}`;
  return `wood member ${failure.memberId}`;
}

function phaseText() {
  if (state.phase === 'preparing') return 'Calculating bridge strength';
  if (state.phase === 'running') return `Testing bridge ${state.activeIndex + 1} of ${state.population.length}`;
  if (state.phase === 'replay') return `Replaying bridge ${state.selectedIndex + 1}`;
  if (state.phase === 'generation-complete') return `Generation ${state.generation} complete`;
  if (state.phase === 'paused') return 'Evolution paused';
  return 'Ready to experiment';
}

const mmFormat=new Intl.NumberFormat(undefined,{maximumFractionDigits:3});
function renderCutList(evaluation) {
  const list=document.querySelector('#cut-lengths');
  const note=document.querySelector('#cut-note');
  try {
    const cuts=makeCutList(evaluation.genome,topology);
    const {braceCount}=deriveBridge(evaluation.genome,topology);
    list.replaceChildren(...cuts.map(({mm,count,full})=>{
      const item=document.createElement('li');
      item.textContent=`${count} × ${mmFormat.format(mm)} mm${full?' (leave whole)':''}`;
      return item;
    }));
    note.textContent=`Bridge ${evaluation.index+1} · One side only · ${mmFormat.format(topology.span*topology.toothpickMm)} mm between supports. ${braceCount ? `Includes ${braceCount} automatic triangle ${braceCount === 1 ? 'brace' : 'braces'}. ` : ''}Lengths are measured from joint center to joint center.`;
  } catch {
    list.replaceChildren();
    note.textContent='No cut list for this bridge.';
  }
}

function renderStage() {
  const evaluation = selectedEvaluation();
  if (!evaluation) return;
  const frame = visibleFrame(evaluation);
  if (!surpriseMode) drawBridge(bridgeCanvas, topology, evaluation.genome, frame);
  document.querySelector('#candidate-number').textContent = String(state.selectedIndex + 1).padStart(2, '0');
  document.querySelector('#load-value').textContent = frame.currentLoadKg.toFixed(1);
  document.querySelector('#stick-count').textContent = String(evaluation.result.stickCount);
  document.querySelector('#load-progress-fill').style.width = `${Math.round(frame.progress * 100)}%`;

  const isTested = state.phase !== 'preparing' && state.selectedIndex < state.testedCount;
  let description = `Bridge ${state.selectedIndex + 1} has ${evaluation.result.stickCount} toothpicks.`;
  if (isTested && evaluation.result.valid===false) description += ' It is unstable before any stick breaks.';
  else if (isTested) description += ` It held ${evaluation.result.maxStableLoadKg.toFixed(2)} kg-equivalent before ${firstFailureDescription(evaluation.result)} failed.`;
  else if (state.phase === 'running' && state.selectedIndex === state.activeIndex) description += ' Its center load is rising.';
  document.querySelector('#bridge-description').textContent = description;

  let status = 'Ready for the first load test';
  if (state.phase === 'preparing') status = 'Calculating structural responses…';
  else if (state.phase === 'running') status = `Loading bridge ${state.activeIndex + 1} · ${state.testedCount + 1}/${state.population.length}`;
  else if (state.phase === 'replay') status = `Replaying recorded failure · ${Math.round(frame.progress * 100)}%`;
  else if (isTested && evaluation.result.valid===false) status = 'Unstable at the start · excluded from ranking';
  else if (isTested) status = `Failed at ${evaluation.result.maxStableLoadKg.toFixed(2)} kg-equivalent · ${firstFailureDescription(evaluation.result)}`;
  else if (state.phase === 'generation-complete') status = 'Generation tested · ready to evolve';
  else if (state.phase === 'paused') status = 'Paused · choose a bridge or resume';
  document.querySelector('#test-status').textContent = status;
  const drawingNote = surpriseMode ? ' Bridge drawing is paused in Surprise mode.' : '';
  bridgeCanvas.setAttribute('aria-label', `Bridge ${state.selectedIndex + 1}. Applied load ${frame.currentLoadKg.toFixed(1)} kg-equivalent. ${description}${drawingNote}`);
}

function render() {
  const stats = generationStats();
  const completedCount = state.phase === 'preparing' ? 0 : state.testedCount;
  const stateText = phaseText();
  updateSummary({
    generation: state.generation,
    bestKg: stats.bestKg,
    averageKg: stats.averageKg,
    testedCount: completedCount,
    populationSize: state.population.length,
    runState: stateText,
  });
  if(!diversityCache.has(state.population)) diversityCache.set(state.population,measurePopulationDiversity(state.population));
  const diversity=diversityCache.get(state.population);
  document.querySelector('#diversity-note').textContent =
    `Diversity: ${diversity.uniqueCount}/${state.population.length} unique · ${diversity.meanGeneDistancePercent.toFixed(1)}% gene spread`;
  surpriseControl.setAttribute('aria-pressed', String(surpriseMode));
  surpriseControl.textContent = surpriseMode ? 'Surprise! On · Stop' : 'Surprise!';
  document.querySelector('#best-load-caption').textContent = completedCount
    ? `Generation ${state.generation} · best result so far`
    : 'Waiting for first test';
  document.querySelector('#population-note').textContent =
    `${completedCount} of ${state.population.length} bridges tested`;
  updateGenerationHistory(historyCanvas, historyDescription, state.history);
  const maxPage=Math.ceil(state.population.length/CANDIDATE_PAGE_SIZE)-1;
  const page=state.cardPage??Math.floor(state.selectedIndex/CANDIDATE_PAGE_SIZE);
  pages.hidden=maxPage===0;
  document.querySelector('#candidate-prev').disabled=page===0;
  document.querySelector('#candidate-next').disabled=page>=maxPage;
  document.querySelector('#candidate-page-status').textContent=`Bridges ${page*CANDIDATE_PAGE_SIZE+1}–${Math.min((page+1)*CANDIDATE_PAGE_SIZE,state.population.length)} of ${state.population.length}`;
  const growth=planPopulation(state.population.length,state.history,Number(adaptiveControl.value),populationCap);
  const growthWords={improvement:'Average load improved',decline:'Average load fell',cap:'Population cap applied'};
  document.querySelector('#growth-note').textContent=state.phase==='generation-complete'&&growth.reason
    ? `${growthWords[growth.reason]}: next generation has ${growth.size} bridges`
    : state.resizeNote || (state.population.length===populationCap?`Population capped at ${populationCap}`:'');
  updateMutationReadout();
  renderSpecies(speciesList, state.evaluations, topology, completedCount);
  renderPopulation(populationGrid, leaderboard, state.evaluations, topology, {
    page,
    selectedIndex: state.selectedIndex,
    activeIndex: state.phase === 'running' ? state.activeIndex : -1,
    testedCount: completedCount,
    eliteCount: ELITE_COUNT,
  });
  renderStage();
  if(selectedEvaluation()) renderCutList(selectedEvaluation());

  const runButton = document.querySelector('#run-toggle');
  const running = state.phase === 'running';
  const preparing = state.phase === 'preparing';
  runButton.innerHTML = preparing
    ? '<span aria-hidden="true">…</span> Calculating bridges'
    : running || (state.phase === 'generation-complete' && state.autoRun)
      ? '<span aria-hidden="true">Ⅱ</span> Pause evolution'
      : state.phase === 'generation-complete'
        ? '<span aria-hidden="true">▶</span> Next generation'
        : '<span aria-hidden="true">▶</span> Start evolving';
  runButton.disabled = preparing;
  runButton.setAttribute('aria-pressed', String(running || (state.phase === 'generation-complete' && state.autoRun)));
  document.querySelector('#status-light').classList.toggle('is-running', running || state.phase === 'replay');
  document.querySelector('#status-light').classList.toggle('is-preparing', preparing);
  document.querySelector('#step-button').disabled = preparing || state.phase === 'replay' || surpriseMode;
  document.querySelector('#replay-test').disabled = preparing || selectedEvaluation()?.result.valid===false || state.selectedIndex >= state.testedCount || state.phase === 'running' || surpriseMode;
  document.querySelector('#fast-forward').disabled = preparing || state.phase === 'generation-complete' || surpriseMode;
  document.querySelector('#save-run').disabled = preparing;
  if (preparing) {
    document.querySelector('#restore-run').disabled = true;
    document.querySelector('#delete-saved-run').disabled = true;
  } else updateRestoreAvailability();
}

function drawAnimationFrame() {
  const evaluation = selectedEvaluation();
  if (!evaluation) return;
  const frame = visibleFrame(evaluation);
  if (!surpriseMode) drawBridge(bridgeCanvas, topology, evaluation.genome, frame);
  document.querySelector('#load-value').textContent = frame.currentLoadKg.toFixed(1);
  document.querySelector('#load-progress-fill').style.width = `${Math.round(frame.progress * 100)}%`;
}

function requestNextFrame() {
  if (animationId === null) animationId = requestAnimationFrame(advanceAnimation);
}

function advanceAnimation(timestamp) {
  animationId = null;
  if (state.phase !== 'running' && state.phase !== 'replay') return;
  if (state.lastTimestamp === null) state.lastTimestamp = timestamp;
  const elapsed = Math.max(0, timestamp - state.lastTimestamp);
  state.lastTimestamp = timestamp;
  const duration = loadTestDurationMs(Number(speedControl.value), reducedMotion);

  if (state.phase === 'running') {
    state.progress = Math.min(1, state.progress + elapsed / duration);
    drawAnimationFrame();
    if (state.progress >= 1) {
      completeCurrentCandidate(true);
      return;
    }
  } else {
    state.replayProgress = Math.min(1, state.replayProgress + elapsed / duration);
    drawAnimationFrame();
    if (state.replayProgress >= 1) {
      state.phase = state.testedCount >= state.population.length ? 'generation-complete' : 'paused';
      state.lastTimestamp = null;
      render();
      return;
    }
  }
  requestNextFrame();
}

function startAnimation() {
  state.phase = 'running';
  state.autoRun = true;
  state.selectedIndex = state.activeIndex;
  state.cardPage = Math.floor(state.selectedIndex/CANDIDATE_PAGE_SIZE);
  state.lastTimestamp = null;
  render();
  requestNextFrame();
}

function pauseAnimation() {
  if (animationId !== null) cancelAnimationFrame(animationId);
  animationId = null;
  state.autoRun = false;
  state.phase = 'paused';
  state.lastTimestamp = null;
  render();
}

function recordGeneration(replace = false) {
  const latest = state.history.at(-1);
  if (latest?.generation === state.generation && !replace) return;
  const bestKg=bestRawLoad(state.evaluations);
  const loads=state.evaluations.map(item=>item.result.maxStableLoadKg).filter(Number.isFinite);
  const averageKg=loads.length?loads.reduce((sum,load)=>sum+load,0)/loads.length:0;
  const point = {generation: state.generation, bestKg, averageKg, autoBrace: topology.autoBrace};
  if (latest?.generation === state.generation) state.history[state.history.length - 1] = point;
  else state.history.push(point);
  if(state.history.length>1000) state.history.shift();
}

function finishGeneration() {
  cancelAnimationFrame(animationId);
  animationId = null;
  state.testedCount = state.population.length;
  state.activeIndex = -1;
  state.progress = 1;
  state.phase = 'generation-complete';
  recordGeneration();
  const champion = rankEvaluations(state.evaluations.filter(e=>e.result.valid!==false))[0];
  if (champion) {state.selectedIndex=champion.index;state.cardPage=Math.floor(champion.index/CANDIDATE_PAGE_SIZE);}
  state.lastTimestamp = null;
  render();

  if (state.autoRun) {
    generationTimer = setTimeout(() => {
      generationTimer = null;
      if (state.autoRun && state.phase === 'generation-complete') advanceGenerationAndRun();
    }, surpriseMode ? 24 : 900);
  }
}

function completeCurrentCandidate(fromAnimation = false) {
  if (state.phase === 'replay' || state.phase === 'generation-complete') return;
  if (state.activeIndex < 0) state.activeIndex = state.testedCount;
  state.testedCount = Math.max(state.testedCount, state.activeIndex + 1);
  state.progress = 1;
  if (state.testedCount >= state.population.length) {
    state.autoRun = fromAnimation && state.autoRun;
    finishGeneration();
    return;
  }
  state.activeIndex = state.testedCount;
  state.selectedIndex = state.activeIndex;
  state.cardPage = Math.floor(state.selectedIndex/CANDIDATE_PAGE_SIZE);
  state.progress = 0;
  state.lastTimestamp = null;
  if (fromAnimation && state.autoRun) {
    state.phase = 'running';
    render();
    requestNextFrame();
  } else {
    state.autoRun = false;
    state.phase = 'paused';
    render();
  }
}

function advanceGenerationAndRun(autoRun = state.autoRun) {
  if (generationTimer !== null) clearTimeout(generationTimer);
  generationTimer = null;
  const mutationRate = Number(mutationControl.value) / 100;
  const mutationStrength = Number(mutationStrengthControl.value) / 100;
  const {size,reason}=planPopulation(state.population.length,state.history,Number(adaptiveControl.value),populationCap);
  recordSpeciesDebuts(state.speciesFirstSeen, state.evaluations, topology, state.generation);
  const population = createNextGeneration(state.evaluations, topology, {
    populationSize: size,
    eliteCount: ELITE_COUNT,
    tournamentSize: Number(selectionPressureControl.value),
    mutationRate,
    mutationStrength,
    seed: state.seed,
    generation: state.generation,
    speciesFirstSeen: state.speciesFirstSeen,
  });
  const next = makeGeneration(state.seed, state.generation + 1, population);
  next.history = state.history;
  next.speciesFirstSeen = state.speciesFirstSeen;
  if(reason) next.resizeNote=`Population ${size>state.population.length?'grew':'shrank'} to ${size} after generation ${state.generation}`;
  next.autoRun = autoRun;
  state = next;
  void prepareGeneration(next, 'ready');
}

function handleRunToggle() {
  if (state.phase === 'running') {
    pauseAnimation();
  } else if (state.phase === 'replay') {
    if (animationId !== null) cancelAnimationFrame(animationId);
    animationId = null;
    state.phase = state.testedCount >= state.population.length ? 'generation-complete' : 'paused';
    state.lastTimestamp = null;
    render();
  } else if (state.phase === 'generation-complete') {
    if (state.autoRun) {
      state.autoRun = false;
      if (generationTimer !== null) clearTimeout(generationTimer);
      generationTimer = null;
      render();
    } else {
      if (surpriseMode) {
        state.autoRun = true;
        fastCompleteGeneration();
      } else {
        state.autoRun = true;
        advanceGenerationAndRun();
      }
    }
  } else if (surpriseMode) {
    state.autoRun = true;
    fastCompleteGeneration();
  } else {
    startAnimation();
  }
}

function handleStep() {
  if (state.phase === 'running') {
    if (animationId !== null) cancelAnimationFrame(animationId);
    animationId = null;
    state.autoRun = false;
    state.phase = 'paused';
  } else if (state.phase === 'generation-complete') {
    advanceGenerationAndRun(false);
    return;
  }
  completeCurrentCandidate(false);
}

function handleFastForward() {
  if (state.phase === 'generation-complete') return;
  cancelAnimationFrame(animationId);
  animationId = null;
  state.autoRun = false;
  state.testedCount = state.population.length;
  state.progress = 1;
  finishGeneration();
}

function fastCompleteGeneration() {
  if (state.phase === 'preparing') {
    state.autoRun = true;
    render();
    return;
  }
  if (state.phase === 'generation-complete') {
    state.autoRun = true;
    advanceGenerationAndRun(true);
    return;
  }
  if (state.phase === 'replay') {
    if (animationId !== null) cancelAnimationFrame(animationId);
    animationId = null;
    state.phase = state.testedCount >= state.population.length ? 'generation-complete' : 'paused';
  }
  cancelAnimationFrame(animationId);
  animationId = null;
  state.autoRun = true;
  state.testedCount = state.population.length;
  state.activeIndex = -1;
  state.progress = 1;
  finishGeneration();
}

function toggleSurpriseMode() {
  surpriseMode = !surpriseMode;
  if (surpriseMode) {
    if (generationTimer !== null) clearTimeout(generationTimer);
    generationTimer = null;
    state.autoRun = true;
    render();
    fastCompleteGeneration();
    return;
  }

  if (generationTimer !== null) clearTimeout(generationTimer);
  generationTimer = null;
  if (animationId !== null) cancelAnimationFrame(animationId);
  animationId = null;
  state.autoRun = false;
  if (state.phase === 'running' || state.phase === 'replay') {
    state.phase = state.testedCount >= state.population.length ? 'generation-complete' : 'paused';
    state.lastTimestamp = null;
  }
  render();
}

function handleReplay() {
  if (state.selectedIndex >= state.testedCount) return;
  if (animationId !== null) cancelAnimationFrame(animationId);
  if (generationTimer !== null) clearTimeout(generationTimer);
  animationId = null;
  generationTimer = null;
  state.autoRun = false;
  state.replayProgress = 0;
  state.phase = 'replay';
  state.lastTimestamp = null;
  render();
  requestNextFrame();
}

function runSettings() {
  return {
    speed: Number(speedControl.value),
    mutationPercent: Number(mutationControl.value),
    mutationStrengthPercent: Number(mutationStrengthControl.value),
    selectionPressure: Number(selectionPressureControl.value),
    glueStrengthPercent: Number(glueControl.value),
    adaptivePercent: Number(adaptiveControl.value),
    maxPopulationSize: populationCap,
  };
}

function saveCurrentRun() {
  try {
    saveRun(window.localStorage, state, runSettings(), topology);
    updateRestoreAvailability();
    document.querySelector('#test-status').textContent = 'Run saved in this browser';
  } catch (error) {
    document.querySelector('#test-status').textContent = error.message || 'Could not save this run in the browser.';
  }
}

async function applyRestoredRun(restored) {
  cancelPendingWork();
  topology=createTopology({toothpickMm:restored.toothpickMm,autoBrace:restored.settings.autoBrace});
  braceControl.checked = topology.autoBrace;
  stockInput.value=String(topology.toothpickMm);
  surpriseMode = false;
  speedControl.value = String(restored.settings.speed);
  mutationControl.value = String(restored.settings.mutationPercent);
  mutationStrengthControl.value = String(restored.settings.mutationStrengthPercent);
  selectionPressureControl.value = String(restored.settings.selectionPressure);
  glueControl.value = String(restored.settings.glueStrengthPercent);
  adaptiveControl.value=String(restored.settings.adaptivePercent);
  populationCap=restored.settings.maxPopulationSize;
  capControl.value=String(populationCap);
  updateAdaptiveReadout();
  document.querySelector('#speed-value').textContent = `${speedControl.value}×`;
  document.querySelector('#mutation-value').textContent = `${mutationControl.value}%`;
  document.querySelector('#mutation-strength-value').textContent = `${mutationStrengthControl.value}%`;
  document.querySelector('#selection-pressure-value').textContent = selectionPressureControl.value;
  updateGlueReadout();
  seedInput.value = restored.seed;
  const restoredPhase = restored.phase;
  state = {
    ...restored,
    evaluations: placeholderEvaluations(restored.population),
    phase: 'preparing',
    replayProgress: 0,
    cardPage: Math.floor(restored.selectedIndex / CANDIDATE_PAGE_SIZE),
    autoRun: false,
    lastTimestamp: null,
  };
  const targetState = state;
  render();
  targetState.evaluations = await evaluatePopulationOffThread(restored.population);
  if (state !== targetState) return false;
  targetState.phase = restoredPhase;
  if (restoredPhase === 'generation-complete') recordGeneration(true);
  render();
  return true;
}

async function restoreSavedRun() {
  try {
    if (await applyRestoredRun(loadRun(window.localStorage))) {
      document.querySelector('#test-status').textContent = 'Saved run restored';
    }
  } catch (error) {
    document.querySelector('#test-status').textContent = error.message || 'Could not restore the saved run.';
  }
}

function exportCurrentRun() {
  try {
    const file = new Blob([serializeRun(state, runSettings(), topology)], {type:'application/json'});
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = runFileName(state);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    runFileStatus.textContent = `Download requested: ${link.download}`;
  } catch (error) {
    runFileStatus.textContent = error.message || 'Could not export this run.';
  }
}

async function importRunFile() {
  const file = runFileInput.files?.[0];
  runFileInput.value = '';
  if (!file) return;
  const button = document.querySelector('#import-run');
  button.disabled = true;
  try {
    if (file.size > MAX_RUN_FILE_BYTES) throw new Error('Run file is larger than 2 MB.');
    const restored = parseRunFile(await file.text());
    if (await applyRestoredRun(restored)) {
      runFileStatus.textContent = `Imported generation ${restored.generation} from ${file.name}.`;
    }
  } catch (error) {
    runFileStatus.textContent = error.message || 'Could not import this run.';
  } finally {
    button.disabled = false;
  }
}

function deleteCurrentSavedRun() {
  try {
    deleteSavedRun(window.localStorage);
    updateRestoreAvailability();
    document.querySelector('#test-status').textContent = 'Saved run deleted from this browser';
  } catch (error) {
    document.querySelector('#test-status').textContent = error.message || 'Could not delete the saved run.';
  }
}

function updateRestoreAvailability() {
  const isSaved = (() => {
    try { return hasSavedRun(window.localStorage); }
    catch { return false; }
  })();
  document.querySelector('#restore-run').disabled = !isSaved;
  document.querySelector('#delete-saved-run').disabled = !isSaved;
}

function selectCandidate(index) {
  if (!Number.isInteger(index) || index < 0 || index >= state.population.length) return;
  if (surpriseMode) {
    surpriseMode = false;
    state.autoRun = false;
    if (generationTimer !== null) clearTimeout(generationTimer);
    generationTimer = null;
  }
  if (state.phase === 'generation-complete' && state.autoRun) {
    state.autoRun = false;
    if (generationTimer !== null) clearTimeout(generationTimer);
    generationTimer = null;
  }
  if (state.phase === 'running') {
    if (animationId !== null) cancelAnimationFrame(animationId);
    animationId = null;
    state.phase = 'paused';
    state.autoRun = false;
  }
  if (state.phase === 'replay') {
    if (animationId !== null) cancelAnimationFrame(animationId);
    animationId = null;
    state.phase = state.testedCount >= state.population.length ? 'generation-complete' : 'paused';
  }
  state.selectedIndex = index;
  state.cardPage = Math.floor(index/CANDIDATE_PAGE_SIZE);
  render();
}

function updateMutationReadout() {
  const base=Number(mutationStrengthControl.value);
  const actual=effectiveMutationStrength(base,state?.population.length??POPULATION_SIZE);
  document.querySelector('#mutation-strength-value').textContent=Math.abs(actual-base)<.05
    ? `${base}%`:`${base}% · ${actual.toFixed(1)}% effective`;
}

function updateAdaptiveReadout() {
  document.querySelector('#adaptive-value').textContent=adaptiveControl.value==='0'?'Off':`${adaptiveControl.value}%`;
}

function bindControls() {
  document.querySelector('#run-toggle').addEventListener('click', handleRunToggle);
  document.querySelector('#step-button').addEventListener('click', handleStep);
  document.querySelector('#fast-forward').addEventListener('click', handleFastForward);
  document.querySelector('#replay-test').addEventListener('click', handleReplay);
  document.querySelector('#new-run').addEventListener('click', () => startNewRun(seedInput.value));
  document.querySelector('#save-run').addEventListener('click', saveCurrentRun);
  document.querySelector('#restore-run').addEventListener('click', restoreSavedRun);
  document.querySelector('#export-run').addEventListener('click', exportCurrentRun);
  document.querySelector('#import-run').addEventListener('click', () => runFileInput.click());
  runFileInput.addEventListener('change', importRunFile);
  document.querySelector('#delete-saved-run').addEventListener('click', deleteCurrentSavedRun);
  document.querySelector('#candidate-prev').addEventListener('click',()=>{state.cardPage=Math.max(0,(state.cardPage??0)-1);render();});
  document.querySelector('#candidate-next').addEventListener('click',()=>{state.cardPage=Math.min(Math.ceil(state.population.length/CANDIDATE_PAGE_SIZE)-1,(state.cardPage??0)+1);render();});
  for (const container of [populationGrid, leaderboard, speciesList]) {
    container.addEventListener('click', event => {
      const button = event.target.closest('[data-select-index]');
      if (button) selectCandidate(Number(button.dataset.selectIndex));
    });
  }
  adaptiveControl.addEventListener('input',()=>{updateAdaptiveReadout();render();});
  capControl.addEventListener('change', () => {
    const value = capControl.valueAsNumber;
    if (Number.isFinite(value)) populationCap = Math.max(MIN_POPULATION_SIZE, Math.min(MAX_POPULATION_SIZE, Math.round(value)));
    capControl.value = String(populationCap);
    render();
  });
  speedControl.addEventListener('input', () => {
    document.querySelector('#speed-value').textContent = `${speedControl.value}×`;
  });
  mutationControl.addEventListener('input', () => {
    document.querySelector('#mutation-value').textContent = `${mutationControl.value}%`;
  });
  mutationStrengthControl.addEventListener('input',updateMutationReadout);
  selectionPressureControl.addEventListener('input', () => {
    document.querySelector('#selection-pressure-value').textContent = selectionPressureControl.value;
  });
  surpriseControl.addEventListener('click', toggleSurpriseMode);
  braceControl.addEventListener('change', refreshBracing);
  glueControl.addEventListener('input', updateGlueReadout);
  glueControl.addEventListener('change', () => startNewRun(seedInput.value));
}

export function bootApp() {
  bindControls();
  braceControl.checked = topology.autoBrace;
  capControl.value = String(populationCap);
  state = makeGeneration(seedInput.value, 1, createInitialPopulation(POPULATION_SIZE, seedInput.value, topology));
  state.history = [];
  updateRestoreAvailability();
  void prepareGeneration(state);
  const resizeObserver = new ResizeObserver(() => {
    const evaluation = selectedEvaluation();
    if (evaluation && !surpriseMode) drawBridge(bridgeCanvas, topology, evaluation.genome, visibleFrame(evaluation));
    updateGenerationHistory(historyCanvas, historyDescription, state.history);
  });
  resizeObserver.observe(bridgeCanvas);
  resizeObserver.observe(historyCanvas);
}
