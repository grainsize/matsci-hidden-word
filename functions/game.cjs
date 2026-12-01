const teams = Array.from({length: 10}, (_, i) => String(i + 1));
const roundCount = 3;
const defaultHosts = teams.slice(0, roundCount);
const defaults = {
  stageSeconds: [180, 300, 180, 120, 540, 120],
  roundSeconds: 180,
  awards: [10, 7, 5, 2],
  wrong: 1,
  host: 10,
  maxHints: 10,
  minHints: 1,
  stop: 95,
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

function startRound(number, key, rules, now, host = String(number)) {
  return {
    number, host, key, deadline: now + 1000 * (number ? rules.roundSeconds : rules.stageSeconds[2]),
    hints: [], limit: rules.maxHints, solved: [], hintClosed: false, closed: false
  };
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
  round.hintClosed = score >= rules.stop || round.hints.length >= round.limit;
}

function closeRound(state, privateRound, rules) {
  const round = state.round;
  if (round.closed) return;
  const hostAward = round.number && !round.solved.length && round.hints.length >= rules.minHints ? rules.host : 0;
  if (hostAward) state.scores[round.host].points += hostAward;
  const gains = Object.fromEntries(teams.map(team => [team, 0]));
  for (const {team, points} of privateRound.guesses) gains[team] += points;
  if (round.number) gains[round.host] += hostAward;
  round.closed = true;
  delete state.autoCloseAt;
  round.gains = gains;
  if (round.number) state.completed.push({number: round.number, host: round.host, key: round.key, hints: round.hints, gains});
  else round.trial = privateRound.trial;
}

module.exports = {teams, roundCount, defaultHosts, defaults, fresh, scoreboard, startRound, scoreGuess, addHint, closeRound};
