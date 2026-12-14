import test from 'node:test';
import assert from 'node:assert/strict';
import { formatLoad, renderPopulation } from '../src/ui.mjs';
import { createTopology } from '../src/bridge.mjs';

test('completed load formatting exposes hundredths without changing fitness precision', () => {
  assert.equal(formatLoad(1.41), '1.41 kg');
  assert.equal(formatLoad(1.44), '1.44 kg');
  assert.equal(formatLoad(Number.NaN), '—');
});

test('unrated candidates reserve a blank score while retaining their accessible status', () => {
  const priorDocument = globalThis.document;
  const element = () => ({
    children: [], dataset: {}, attributes: {},
    append(child) { this.children.push(child); },
    replaceChildren(child) { this.children = child.children; },
    setAttribute(key, value) { this.attributes[key] = value; },
  });
  globalThis.document = {createElement: element, createDocumentFragment: element};
  try {
    const topology = createTopology();
    const evaluations = [0, 1, 2].map(index => ({
      index, genome: topology.baselineGenome,
      result: {valid: true, maxStableLoadKg: 3.79, stickCount: 31},
    }));
    const grid = element(), leaderboard = element();
    renderPopulation(grid, leaderboard, evaluations, topology, {testedCount: 1, activeIndex: 1});
    const [rated, active, waiting] = grid.children;
    assert.match(rated.innerHTML, /candidate-score">3\.79 kg</);
    assert.match(rated.className, /is-elite/);
    for (const card of [active, waiting]) {
      assert.match(card.innerHTML, /candidate-score"><\/span>/);
      assert.doesNotMatch(card.innerHTML, /Queued|Testing/);
    }
    assert.match(active.attributes['aria-label'], /testing/);
    assert.match(waiting.attributes['aria-label'], /waiting/);
  } finally {
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  }
});
