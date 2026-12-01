const teams = Array.from({length: 10}, (_, i) => String(i + 1));
const roundCount = 3;
const guessAttempts = 3;
const defaultHosts = teams.slice(0, roundCount);
const defaults = {
  stageSeconds: [180, 300, 180, 120, 540, 120],
  roundSeconds: 180,
  awards: [10, 7, 5, 2],
  wrong: 1,
  host: 10,
  maxHints: 10,
  minHints: 1,
  stop: 75,
  cooldown: 3,
  fields: [],
  levels: [1, 2, 3],
  codes: true
};
const blankScore = () => ({points: 0, correct: 0, wrong: 0});
const scoreboard = () => Object.fromEntries(teams.map(team => [team, blankScore()]));
const fresh = (deadline, demo) => ({
  stage: 0, deadline, paused: false, remaining: 0, round: null,
  scores: scoreboard(), completed: [], totalRounds: roundCount, demo
});

function startRound(number, key, rules, now, host = String(number), timedAttempts = false) {
  const round = {
    number, host, key, deadline: now + 1000 * (number ? rules.roundSeconds : rules.stageSeconds[2]),
    hints: [], limit: rules.maxHints, solved: [], hintClosed: false, closed: false
  };
  if (timedAttempts) Object.assign(round, {
    attempt: 1, phase: 'hint', hintStart: 0, submitted: [], hostPoints: 0, threshold: rules.stop,
    deadline: now + phaseLength(rules)
  });
  return round;
}

const phaseLength = rules => Math.ceil(rules.roundSeconds * 1000 / (guessAttempts * 2));
const multiplier = number => number === 2 ? 2 : 1;

function startGuessing(state, rules, now) {
  const round = state.round;
  round.phase = 'guess';
  round.hintClosed = true;
  round.deadline = now + phaseLength(rules);
  state.deadline = round.deadline;
  state.autoCloseAt = round.deadline;
  state.practiceLockUntil = round.deadline;
}

function recordAttemptGuess(state, history, team, guess, correct, now) {
  const round = state.round;
  history.guesses.push({team, guess, correct, points: 0, at: now, attempt: round.attempt});
  round.submitted.push(team);
}

function resolveAttempt(state, history, rules, now, forceEnd = false) {
  const round = state.round;
  const guesses = history.guesses.filter(guess => guess.attempt === round.attempt);
  const boost = multiplier(round.number);
  for (const guess of guesses) {
    guess.points = guess.correct ? boost : 0;
    const score = state.scores[guess.team];
    score.points += guess.points;
    score[guess.correct ? 'correct' : 'wrong']++;
    if (guess.correct) round.solved.push(guess.team);
  }
  if (!round.solved.length && !forceEnd && round.hints.length - round.hintStart >= Math.max(1, rules.minHints)) {
    const points = round.attempt * boost;
    round.hostPoints += points;
    state.scores[round.host].points += points;
  }
  if (forceEnd || round.solved.length || round.attempt >= guessAttempts) return true;
  round.attempt++;
  round.phase = 'hint';
  round.hintClosed = false;
  round.submitted = [];
  round.hintStart = round.hints.length;
  round.deadline = now + phaseLength(rules);
  state.deadline = round.deadline;
  state.autoCloseAt = round.deadline;
  state.practiceLockUntil = round.deadline;
  return false;
}

function scoreGuess(state, privateRound, rules, team, correct, guess, now) {
  const score = (state.stage === 2 ? privateRound.trial : state.scores)[team];
  const points = correct ? rules.awards[Math.min(state.round.solved.length, 3)] : -rules.wrong;
  score.points += points;
  score[correct ? 'correct' : 'wrong']++;
  if (correct) state.round.solved.push(team);
  privateRound.guesses.push({team, guess, correct, points, at: now});
  privateRound.last[team] = now;
  return {correct, points};
}

function addHint(round, rules, word, score) {
  round.hints.push({word, score});
  round.hintClosed = score >= rules.stop || round.hints.length - (round.hintStart ?? 0) >= round.limit;
}

function closeRound(state, privateRound, rules) {
  const round = state.round;
  if (round.closed) return;
  const hostAward = !round.phase && round.number && !round.solved.length && round.hints.length >= rules.minHints ? rules.host : 0;
  if (hostAward) state.scores[round.host].points += hostAward;
  const gains = Object.fromEntries(teams.map(team => [team, 0]));
  for (const {team, points} of privateRound.guesses) gains[team] += points;
  if (round.number) gains[round.host] += hostAward + (round.hostPoints ?? 0);
  round.closed = true;
  delete state.autoCloseAt;
  delete state.practiceLockUntil;
  round.gains = gains;
  if (round.number) state.completed.push({number: round.number, host: round.host, key: round.key, hints: round.hints, gains});
  else round.trial = privateRound.trial;
}

module.exports = {teams, roundCount, defaultHosts, defaults, fresh, scoreboard, startRound, scoreGuess, addHint, closeRound, startGuessing, recordAttemptGuess, resolveAttempt};
