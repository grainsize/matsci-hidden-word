const {test} = require('node:test');
const assert = require('node:assert/strict');
const {defaults, fresh, startRound, scoreGuess, addHint, closeRound, scoreboard} = require('./game.cjs');
const {seed, vocabulary, concept, candidates} = require('./vocabulary.cjs');
const {calculate} = require('./engine.cjs');

test('registered Korean, English and acronym aliases resolve to one concept', () => {
  assert.equal(concept('전위', seed).key, concept('  Dislocation ', seed).key);
  assert.equal(concept('ＦＣＣ', seed).key, concept('면심입방구조', seed).key);
  assert.equal(concept('SEM', seed).key, concept('주사 전자 현미경', seed).key);
  assert.equal(concept('Quantum dot', seed).key, concept(' QUANTUM  DOT ', seed).key);
});

test('candidate allocation gives all teams six unique items at comparable difficulty', () => {
  assert.equal(vocabulary(seed).filter(word => word.eligible).length, 180);
  const examples = require('../src/training-data.json');
  const exampleIds = new Set(examples.names.map(name => concept(name, seed).key));
  assert(!seed.some(word => word.eligible && exampleIds.has(word.id)));
  const output = candidates(seed, [], [1, 2, 3], 'dislocation');
  assert(output.every(team => team.length === 6));
  assert.equal(new Set(output.flat().map(word => word.id)).size, 60);
  assert(!output.flat().some(word => word.id === 'dislocation'));
  for (const level of [1, 2, 3]) {
    const counts = output.map(items => items.filter(item => item.difficulty === level).length);
    assert(Math.max(...counts) - Math.min(...counts) <= 1);
  }
});

test('awards follow server submission order, apply wrong penalties and accumulate only once', () => {
  const now = Date.now();
  const state = fresh(now, true);
  state.stage = 4;
  state.round = startRound(1, 'round', defaults, now);
  const live = {answer: 'FCC', guesses: [], last: {}, trial: scoreboard()};
  assert.deepEqual(scoreGuess(state, live, defaults, '3', false, 'BCC', now), {correct: false, points: -1});
  assert.deepEqual(scoreGuess(state, live, defaults, '2', true, 'FCC', now), {correct: true, points: 10});
  scoreGuess(state, live, defaults, '3', true, 'FCC', now);
  scoreGuess(state, live, defaults, '4', true, 'FCC', now);
  scoreGuess(state, live, defaults, '5', true, 'FCC', now);
  closeRound(state, live, defaults);
  closeRound(state, live, defaults);
  assert.deepEqual(['1','2','3','4','5'].map(team => state.scores[team].points), [0,10,6,5,2]);
  assert.equal(state.completed.length, 1);
  assert.equal(state.completed[0].key, 'round');
  assert.equal(state.completed[0].answer, undefined);
});

test('a host must meet the minimum hint count to score on an unsolved round', () => {
  const state = fresh(0, true);
  state.stage = 4;
  state.round = startRound(1, 'round', defaults, 0);
  const live = {answer: 'FCC', guesses: [], last: {}, trial: scoreboard()};
  closeRound(state, live, defaults);
  assert.equal(state.scores['1'].points, 0);
  state.round = startRound(2, 'round2', defaults, 0);
  state.round.hints.push({word:'입방정', score: 68});
  closeRound(state, live, defaults);
  assert.equal(state.scores['2'].points, 10);
});

test('calibration is symmetric and reserves 100 for equivalent concepts', () => {
  assert.equal(calculate([1,2], [2,4]), 99.9);
  assert.equal(calculate([0,1], [1,0]), 0);
  assert.equal(calculate([0.88,0.47], [1,0]), calculate([1,0], [0.88,0.47]));
});

test('95% and the tenth hint close hints while leaving guesses open', () => {
  const round = startRound(1, 'round', defaults, 0);
  addHint(round, defaults, 'near', 95);
  assert(round.hintClosed);
  assert(!round.closed);
  const another = startRound(1, 'next', defaults, 0);
  for (let i=0;i<9;i++) addHint(another,defaults,`hint ${i}`,94.9);
  assert(!another.hintClosed);
  addHint(another,defaults,'hint 10',20);
  assert(another.hintClosed);
  assert(!another.closed);
});
