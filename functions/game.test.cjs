const {test} = require('node:test');
const assert = require('node:assert/strict');
const {defaults, fresh, startRound, scoreGuess, addHint, closeRound, scoreboard, startGuessing, recordAttemptGuess, resolveAttempt, startNextAttempt} = require('./game.cjs');
const {seed, vocabulary, concept, candidates, automaticHint} = require('./vocabulary.cjs');
const {calculate, domainScore, similarity, knownScore} = require('./engine.cjs');

test('registered Korean, English and acronym aliases resolve to one concept', () => {
  assert.equal(concept('전위', seed).key, concept('  Dislocation ', seed).key);
  assert.equal(concept('ＦＣＣ', seed).key, concept('면심입방구조', seed).key);
  assert.equal(concept('SEM', seed).key, concept('주사 전자 현미경', seed).key);
  assert.equal(concept('Quantum dot', seed).key, concept(' QUANTUM  DOT ', seed).key);
});

test('common materials translations and transliterations are equivalent', async () => {
  const answer = concept('적층결함', seed);
  for (const name of ['stacking fault', '스태킹폴트', '스태킹 폴트', '스택킹폴트']) {
    assert.equal(await similarity(null, answer, concept(name, seed)), 100);
  }
  assert.notEqual(answer.key, concept('적층결함에너지', seed).key);
  for (const [term, alias] of [
    ['쌍정', 'Twin'], ['쌍정', '트윈'], ['쌍정', '트위닝'],
    ['전위', 'dislocation'], ['전위', '디스로케이션'], ['전위', '디슬로케이션'],
    ['칼날전위', '엣지 디스로케이션'], ['나선전위', 'Screw Dislocation'],
    ['적층결함에너지', '스태킹 폴트 에너지'], ['담금질', '퀜칭'],
    ['가공경화', '워크 하드닝'], ['주사전자현미경', '에스이엠']
  ]) {
    assert.equal(await similarity(null, concept(term, seed), concept(alias, seed)), 100);
  }
  assert.notEqual(concept('전위', seed).key, concept('엣지 디스로케이션', seed).key);
  for (const word of seed.filter(word => word.eligible)) {
    const answer = concept(word.ko, seed);
    for (const label of [word.en, ...word.aliases]) {
      assert.equal(await similarity(null, answer, concept(label, seed)), 100, label);
    }
  }
  assert.notEqual(concept('트윈', seed).key, concept('쌍정계면', seed).key);
});

test('candidate allocation gives all teams four unique items at comparable difficulty', () => {
  assert.equal(vocabulary(seed).filter(word => word.eligible).length, 120);
  const examples = require('./practice-examples.json');
  const exampleIds = new Set(examples.map(name => concept(name, seed).key));
  assert(!seed.some(word => word.eligible && exampleIds.has(word.id)));
  const output = candidates(seed, [], [1, 2, 3], 'dislocation');
  assert(output.every(team => team.length === 4));
  assert.equal(new Set(output.flat().map(word => word.id)).size, 40);
  assert(!output.flat().some(word => word.id === 'dislocation'));
  for (const level of [1, 2, 3]) {
    const counts = output.map(items => items.filter(item => item.difficulty === level).length);
    assert(Math.max(...counts) - Math.min(...counts) <= 1);
  }
});

test('all 500 student dictionary terms have a definition', () => {
  const supplement = require('./dictionary-supplement.json');
  const entries = [
    ...seed.map(word => [word.ko, word.definition]),
    ...supplement.map(([name, , , definition]) => [name, definition])
  ];
  assert.equal(entries.length, 500);
  assert.equal(new Set(entries.map(([name]) => name.replace(/\s+/gu, ''))).size, 500);
  assert(entries.every(([, definition]) => definition.trim()));
  assert.match(concept('입계부식', seed).text, /결정립계/);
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

test('precipitation and its products score highly without becoming equivalent', async () => {
  const score = (a, b) => similarity(null, concept(a, seed), concept(b, seed));
  assert.equal(await score('석출상', '석출'), 90);
  assert.equal(await score('Precipitation', '석출상'), 90);
  assert.equal(await score('석출', '석출물'), 90);
  assert.equal(await score('석출상', '석출물'), 100);
  assert.equal(await score('석출상', '프리시피테이트'), 100);
  assert.equal(await score('Precipitate', '석출상'), 100);
  assert.equal(await score('프리시피테이트', '석출'), 90);
  assert.equal(concept('프리시피테이트', seed.filter(word => word.eligible)).key, concept('석출상', seed).key);
  assert.equal(await score('석출상', 'Precipitated phase'), 100);
  assert.notEqual(concept('석출', seed).key, concept('석출상', seed).key);
});

test('aging has usable clues tied to its conditions and mechanisms', async () => {
  const score = (a, b) => similarity(null, concept(a, seed), concept(b, seed));
  for (const clue of ['석출', '과시효', '석출강화', '용체화처리', '인공시효', '자연시효', '시효경화']) {
    const points = await score('시효', clue);
    assert(points >= defaults.stop && points < 100, clue);
    assert.equal(await score(clue, 'Aging'), points);
  }
  assert.equal(await score('시효', '오버에이징'), await score('시효', '과시효'));
  assert.equal(await score('시효', '에이징'), 100);
  for (const clue of ['경화', '열처리']) assert(await score('시효', clue) < 65, clue);
});

test('grain refinement is related to strength, especially yield strength', async () => {
  const score = (a, b) => similarity(null, concept(a, seed), concept(b, seed));
  assert.equal(await score('결정립미세화', '강도'), 78);
  assert.equal(await score('Strength', '결정립 미세화'), 78);
  assert.equal(await score('결정립미세화', '항복강도'), 88);
  assert.equal(await score('결정립미세화', '홀페치 관계'), 92);
  assert.equal(await score('결정립미세화', 'Grain refinement'), 100);
});

test('a measured quantity is close to its registered base concept', async () => {
  const score = (a, b, db = null) => similarity(db, concept(a, seed), concept(b, seed));
  for (const [base, quantity] of [
    ['가공경화', '가공경화지수'],
    ['소성변형', '소성변형률'],
    ['확산', '확산계수']
  ]) {
    assert.equal(await score(base, quantity), 90);
    assert.equal(await score(quantity, base), 90);
  }
  assert.equal(await score('가공경화', '가공경화율'), 97);
  assert.equal(await score('가공 경화율', 'Work hardening'), 97);
  const cachedScore = {collection: () => ({
    doc: path => ({path, get: async () => ({data: () => ({score: 31})})})
  })};
  assert.equal(await score('가공경화', '가공', cachedScore), 31);
  assert.equal(await score('피로', '피로시험', cachedScore), 78);
  assert.equal(await score('가공경화', '변형경화'), 100);
});

test('broader concepts get less credit than immediate categories', async () => {
  const score = (a, b) => similarity(null, concept(a, seed), concept(b, seed));
  assert.equal(await score('적층결함', '면결함'), 79);
  assert.equal(await score('결함', 'stacking fault'), 68);
  assert.equal(await score('적층결함', '결함'), 68);
  assert.equal(await score('결함', '나선전위'), 60);
  assert.equal(await score('부식', '공식'), 79);
  assert.equal(await score('담금질', '열처리'), 79);
  assert.equal(await score('강도', '항복강도'), 79);
  assert.equal(await score('적층결함', '스태킹폴트'), 100);
});

test('all 120 answers have domain context and require evidence for an 85% hint', () => {
  const pool = seed.filter(word => word.eligible);
  assert.equal(pool.length, 120);
  const concepts = seed.map(word => concept(word.ko, seed));
  const unrelated = concept('커피', seed);
  for (const word of pool) {
    const answer = concept(word.ko, seed);
    const neighbors = concepts.filter(term => term.key !== answer.key &&
      term.groups.some(group => answer.groups.includes(group)));
    assert(neighbors.length, word.ko);
    assert(domainScore(answer, neighbors[0], 0) >= 58);
    assert.equal(domainScore(answer, unrelated, 94), 84.9);
  }
  const diffusion = concept('확산', seed);
  const vacancy = concept('공공', seed);
  assert.equal(domainScore(diffusion, vacancy, 40), domainScore(vacancy, diffusion, 40));
});

test('every live answer has at least two distinct dictionary clues that reach 70%', () => {
  const concepts = seed.map(word => concept(word.ko, seed));
  for (const word of seed.filter(word => word.eligible)) {
    const answer = concept(word.ko, seed);
    const qualifyingClues = new Set();
    for (const clue of concepts) {
      const score = knownScore(answer, clue);
      if (score >= 70 && score < 100) {
        qualifyingClues.add(clue.key);
        assert.equal(knownScore(clue, answer), score);
      }
    }
    assert(qualifyingClues.size >= 2, word.ko);
  }
});

test('65% and the tenth hint close hints while leaving guesses open', () => {
  const round = startRound(1, 'round', defaults, 0);
  addHint(round, 'near', 65);
  assert(round.hintClosed);
  assert(!round.closed);
  const another = startRound(1, 'next', defaults, 0);
  for (let i=0;i<9;i++) addHint(another,`hint ${i}`,64.9);
  assert(!another.hintClosed);
  addHint(another,'hint 10',20);
  assert(another.hintClosed);
  assert(!another.closed);
});


test('classroom points stay private and second attempts award two points', () => {
  const state = fresh(0, true);
  state.stage = 4;
  state.round = startRound(2, 'key', defaults, 0, '6', true);
  const live = {guesses: []};
  addHint(state.round, '금속', 85);
  startGuessing(state, defaults, 0);
  recordAttemptGuess(state, live, '1', '가짜정답', false, 2);
  assert.equal(resolveAttempt(state, live, defaults, 3), false);
  assert.equal(state.scores['6'].points, 1);
  assert.equal(state.round.attempt, 1);
  assert.equal(state.round.awaitingNext, true);
  assert(!Object.hasOwn(state, 'autoCloseAt'));
  assert(startNextAttempt(state, defaults, 4));
  assert(!startNextAttempt(state, defaults, 4));
  assert.equal(state.round.attempt, 2);
  assert.equal(state.round.phase, 'guess');
  assert.equal(state.round.hintClosed, true);
  assert.deepEqual(state.round.submitted, []);
  recordAttemptGuess(state, live, '1', '응력', true, 5);
  recordAttemptGuess(state, live, '3', '응력', true, 5);
  assert.deepEqual(state.round.solved, []);
  assert.equal(resolveAttempt(state, live, defaults, 6), true);
  closeRound(state, live, defaults);
  assert.equal(state.round.gains['6'], 1);
  assert.equal(state.round.gains['1'], 2);
  assert.equal(state.round.gains['3'], 2);
});

test('a host collects one, two and three points for three misses with valid hints', () => {
  const state = fresh(0, true);
  state.stage = 4;
  state.round = startRound(3, 'key', defaults, 0, '9', true);
  const live = {guesses: []};
  addHint(state.round, '힌트', defaults.stop);
  startGuessing(state, defaults, 0);
  for (let i=1;i<=3;i++) {
    assert.equal(state.round.phase, 'guess');
    assert.equal(state.round.attempt, i);
    assert.equal(state.round.hints.length, 1);
    recordAttemptGuess(state, live, '1', '오답', false, i);
    assert.equal(resolveAttempt(state, live, defaults, i), i === 3);
    if (i < 3) assert(startNextAttempt(state, defaults, i));
  }
  closeRound(state, live, defaults);
  assert.equal(state.round.gains['9'], 6);
  assert.equal(state.round.gains['1'], 0);
});

test('each phase gets two minutes and correct guesses earn points by attempt', () => {
  for (const [index, points] of [3, 2, 1].entries()) {
    const state = fresh(0, true);
    state.stage = 4;
    state.round = startRound(1, 'key', defaults, 0, '1', true);
    assert.equal(state.round.deadline, 120000);
    addHint(state.round, '힌트', defaults.stop);
    startGuessing(state, defaults, 1000);
    assert.equal(state.round.deadline, 121000);
    const live = {guesses: []};
    for (let miss = 0; miss < index; miss++) {
      assert.equal(resolveAttempt(state, live, defaults, 2000), false);
      assert(startNextAttempt(state, defaults, 2100));
      assert.equal(state.round.deadline, 122100);
    }
    recordAttemptGuess(state, live, '2', '정답', true, 3000);
    assert.equal(resolveAttempt(state, live, defaults, 4000), true);
    closeRound(state, live, defaults);
    assert.equal(state.round.gains['2'], points);
  }
});

test('automatic hints use safe definitions and fall back when the definition reveals the answer', () => {
  const aging = seed.find(word => word.id === 'aging');
  assert.equal(automaticHint('시효', seed), aging.definition);
  assert.equal(automaticHint('시효', [{...aging, definition: 'Aging으로 성질이 변함'}]), `분야 · ${aging.field}`);
});
