const {randomInt, randomUUID} = require('node:crypto');
const {HttpsError} = require('firebase-functions/v2/https');
const {teams, defaults, scoreboard, startRound, addHint, startGuessing, recordAttemptGuess, resolveAttempt, startNextAttempt} = require('./game.cjs');
const {seed, concept, automaticHint} = require('./vocabulary.cjs');
const {knownScore, similarity} = require('./engine.cjs');

const clueDictionary = [...new Map(seed.map(word => {
  const entry = concept(word.ko, seed);
  return [entry.key, {word: word.ko, concept: entry}];
})).values()];
const reject = message => { throw new HttpsError('failed-precondition', message); };

function newGame() {
  const pool = seed.filter(word => word.eligible).map(word => word.ko);
  const draw = () => pool.splice(randomInt(pool.length), 1)[0];
  return {
    candidates: Array.from({length: 4}, draw),
    schedule: teams.map(host => ({host, answer: draw(), solveAt: randomInt(1, 5)})),
    scores: {...scoreboard(), '0': {points: 0, correct: 0, wrong: 0}},
    round: null
  };
}

function open(game, entry, number, now) {
  const round = startRound(number, randomUUID(), defaults, now, entry.host, true);
  game.round = round;
  game.live = {...entry, guesses: []};
  if (entry.host === '0') return;
  const answer = concept(entry.answer, seed);
  const clues = clueDictionary.map(clue => ({
    word: clue.word, score: knownScore(answer, clue.concept)
  })).filter(clue => clue.score >= defaults.stop && clue.score < 100);
  if (clues.length) {
    const clue = clues[randomInt(clues.length)];
    addHint(round, clue.word, clue.score);
  } else round.automaticHint = automaticHint(entry.answer, seed);
  startGuessing(game, defaults, now);
}

function resolve(game, word, correct, now) {
  const {round, live} = game;
  if (word) recordAttemptGuess(game, live, '0', word, correct, now);
  const rivals = teams.filter(team => team !== round.host);
  const solveAt = round.host === '0' ? Math.max(2, live.solveAt) : live.solveAt;
  const winner = round.attempt === solveAt && !correct
    ? rivals[(round.number - 1) % rivals.length]
    : null;
  const answer = concept(live.answer, seed);
  const hints = round.hints.map(hint => concept(hint.word, seed));
  const used = new Set(live.guesses.map(guess => concept(guess.guess, seed).key));
  const options = clueDictionary.filter(clue => {
    const score = knownScore(answer, clue.concept);
    return clue.concept.key !== answer.key && !used.has(clue.concept.key) &&
      !hints.some(hint => hint.key === clue.concept.key) &&
      (score === undefined || score < defaults.stop);
  }).map(clue => ({
    ...clue,
    relevance: hints.reduce((best, hint) => {
      const related = clue.concept.groups?.some(group => hint.groups?.includes(group));
      return Math.max(best, knownScore(hint, clue.concept) ?? (related ? 58 : 0));
    }, 0)
  })).sort((a, b) => b.relevance - a.relevance);

  for (const team of rivals) {
    const guess = team === winner ? live.answer : options.splice(randomInt(Math.min(options.length, 15)), 1)[0].word;
    recordAttemptGuess(game, live, team, guess, team === winner, now);
  }
  round.closed = resolveAttempt(game, live, defaults, now);
  if (round.closed) delete game.practiceLockUntil;
}

function view(game, projector = false) {
  const {round, scores, candidates, live, finished} = game;
  return {
    round, scores, finished: !!finished,
    candidates: round || projector ? [] : candidates,
    guesses: live?.guesses ?? [],
    ...(round && ((!projector && round.host === '0') || round.closed && round.solved.length) ? {answer: live.answer} : {})
  };
}

async function soloCommand(db, uid, p) {
  const ref = db.collection('_solo').doc(uid);
  if (p.action === 'soloState' || p.action === 'soloProjector') {
    const game = (await ref.get()).data();
    if (!game) reject('학생 로그인에서 테스트 계정으로 입장하세요.');
    return view(game, p.action === 'soloProjector');
  }
  return db.runTransaction(async tx => {
    let game = (await tx.get(ref)).data();
    if (p.action === 'soloJoin' || p.action === 'soloRestart') {
      if (p.action === 'soloRestart' && !game) reject('먼저 로그인하세요.');
      if (!game || p.action === 'soloRestart') {
        game = newGame();
        tx.set(ref, game);
      }
      return view(game);
    }
    if (!game || game.finished) reject('진행 중인 테스트 게임을 확인하세요.');
    const now = Date.now();
    const round = game.round;
    if (p.action === 'soloChoose') {
      if (round || !game.candidates.includes(p.word)) reject('출제 후보를 선택하세요.');
      open(game, {host: '0', answer: p.word, solveAt: randomInt(2, 5)}, 1, now);
    } else if (!round || round.key !== p.round || round.attempt !== p.attempt) {
      return view(game, p.action === 'soloProjectorNextAttempt');
    } else if (p.action === 'soloNext' && round.closed) {
      const next = game.schedule[round.number - 1];
      if (next) open(game, next, round.number + 1, now);
      else game.finished = true;
    } else if (p.action === 'soloNextAttempt' || p.action === 'soloProjectorNextAttempt') {
      if (!startNextAttempt(game, defaults, now)) return view(game, p.action === 'soloProjectorNextAttempt');
    } else if (p.action === 'soloBots' && round.host === '0' && round.phase === 'guess' && !round.closed) {
      if (round.awaitingNext) startNextAttempt(game, defaults, now);
      resolve(game, null, false, now);
    } else if (round.closed || round.awaitingNext) {
      return view(game);
    } else if (now >= round.deadline) {
      if (round.phase === 'hint') startGuessing(game, defaults, now);
      else resolve(game, null, false, now);
    } else if (p.action === 'soloTick') {
      return view(game);
    } else if (p.action === 'soloWord') {
      if (typeof p.word !== 'string' || !p.word.trim() || p.word.length > 80) reject('한 단어를 입력하세요.');
      const word = p.word.trim();
      const input = concept(word, seed);
      const answer = concept(game.live.answer, seed);
      if (round.hints.some(hint => concept(hint.word, seed).key === input.key)) reject('이미 공개된 힌트입니다.');
      if (round.host === '0' && round.phase === 'hint') {
        if (input.key === answer.key) reject('정답과 같은 용어는 힌트로 사용할 수 없습니다.');
        addHint(round, word, await similarity(db, answer, input));
        if (round.hintClosed) {
          if (round.hints.length >= round.limit && round.hints.every(hint => hint.score < defaults.stop))
            round.automaticHint = automaticHint(game.live.answer, seed);
          startGuessing(game, defaults, Date.now());
        }
      } else if (round.host !== '0' && round.phase === 'guess') {
        resolve(game, word, await similarity(db, answer, input) >= defaults.stop, Date.now());
      } else reject('현재 단계에서 단어를 제출할 수 없습니다.');
    } else reject('현재 단계에 맞는 버튼을 선택하세요.');
    tx.set(ref, game);
    return view(game, p.action === 'soloProjectorNextAttempt');
  });
}

module.exports = {soloCommand};
