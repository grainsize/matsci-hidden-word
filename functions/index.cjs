const {onCall, HttpsError} = require('firebase-functions/v2/https');
const {onSchedule} = require('firebase-functions/v2/scheduler');
const {cert, initializeApp} = require('firebase-admin/app');
const {getFirestore} = require('firebase-admin/firestore');
const {getAuth} = require('firebase-admin/auth');
const {existsSync, readFileSync} = require('node:fs');
const {join} = require('node:path');
const {randomUUID, randomBytes, randomInt, createHash} = require('node:crypto');
const {teams, roundCount, defaults, fresh, scoreboard, startRound, scoreGuess, addHint, closeRound, startGuessing, recordAttemptGuess, resolveAttempt} = require('./game.cjs');
const {normalize, concept, seed, candidates, vocabulary, automaticHint} = require('./vocabulary.cjs');
const {similarity, version} = require('./engine.cjs');
const guessThreshold = 65;

const credentialJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if (credentialJson) {
  let account;
  try {
    account = JSON.parse(credentialJson);
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON must be valid JSON.');
  }
  const projectId = process.env.GOOGLE_CLOUD_PROJECT;
  if (!projectId || account?.project_id !== projectId) {
    throw new Error('The service account must belong to GOOGLE_CLOUD_PROJECT.');
  }
  initializeApp({projectId, credential: cert(account)});
} else {
  initializeApp();
}
const db = getFirestore();
const entryRef = db.collection('_site').doc('studentEntry');
const rehearsalEntryRef = db.collection('_site').doc('rehearsalEntry');
const rehearsalLinkLifetime = 60 * 60 * 1000;
const local = process.env.FUNCTIONS_EMULATOR === 'true' && process.env.GCLOUD_PROJECT === 'demo-matsci';
const options = {region: 'asia-northeast3', memory: '1GiB', timeoutSeconds: 120, maxInstances: 4, concurrency: 12};
const reject = (message, code = 'failed-precondition') => { throw new HttpsError(code, message); };
const digest = value => createHash('sha256').update(value).digest('hex');
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const short = (value, max = 80) => {
  if (typeof value !== 'string' || !value.normalize('NFKC').trim() || value.length > max || /[\x00-\x1f]/.test(value))
    reject(`입력은 1~${max}자로 제한됩니다.`, 'invalid-argument');
  return value.normalize('NFKC').trim();
};
const adminOnly = req => {
  if (req.auth?.token.admin !== true) reject('교수자 인증이 필요합니다.', 'permission-denied');
};
const data = snapshot => snapshot.data();
const view = member => ({name: member.name, id: member.id, uid: member.uid || null, seen: member.seen || 0});
const teamView = (settings, roster, team, previous = {}) => ({
  ...previous, team, leader: settings.leaders[team] || null,
  roster: roster.filter(member => member.team === team).map(view)
});
const setupRound = (state, settings, number, answer, now) => {
  const key = randomUUID();
  const host = number ? settings.hostTeams?.[number - 1] || String(number) : "0";
  state.round = startRound(number, key, settings.rules, now, host, number > 0 && state.scoring === 'classroom');
  state.deadline = state.round.deadline;
  state.autoCloseAt = state.deadline;
  if (state.round.phase) state.practiceLockUntil = state.deadline;
  return {key, number, host, answer, guesses: [], last: {}, trial: scoreboard(), requests: {}};
};

function references(id) {
  const session = db.collection('sessions').doc(id);
  return {
    session, control: session.collection('private').doc('control'),
    roster: session.collection('private').doc('roster'),
    vocab: session.collection('private').doc('vocabulary'),
    live: session.collection('private').doc('live'),
    reveal: key => session.collection('reveals').doc(key),
    archive: key => session.collection('private').doc(`round-${key}`),
    team: team => session.collection('teams').doc(team),
    member: uid => session.collection('members').doc(uid)
  };
}

function finishRound(tx, r, state, config, live) {
  closeRound(state, live, config.rules);
  config.archive.push(state.round.key);
  tx.set(r.session, state);
  tx.set(r.control, config);
  tx.set(r.archive(state.round.key), live);
  if (state.round.solved.length) tx.set(r.reveal(state.round.key), {answer: live.answer});
}

async function expire(id, now = Date.now()) {
  const r = references(id);
  return db.runTransaction(async tx => {
    const [state, config, live] = (await tx.getAll(r.session, r.control, r.live)).map(data);
    if (!state || !config || state.paused || !state.round || state.round.closed || now < state.deadline) return;
    if (state.round.phase === 'hint') {
      startGuessing(state, config.rules, now);
      tx.set(r.session, state);
    } else if (state.round.phase === 'guess' && !resolveAttempt(state, live, config.rules, now)) {
      tx.set(r.session, state);
      tx.set(r.live, live);
    } else {
      if (state.round.phase) tx.set(r.live, live);
      finishRound(tx, r, state, config, live);
    }
  });
}

async function limit(scope, key, interval, count = 1) {
  const ref = db.collection('_limits').doc(digest(`${scope}:${key}`));
  const now = Date.now();
  await db.runTransaction(async tx => {
    const previous = (await tx.get(ref)).data();
    const active = previous && previous.until > now;
    if (active && previous.count >= count) reject('요청이 많습니다. 잠시 후 다시 시도하세요.', 'resource-exhausted');
    tx.set(ref, active ? {until: previous.until, count: previous.count + 1}
      : {until: now + interval, count: 1});
  });
}

const studentNumber = value => typeof value === 'string' ? value.normalize('NFKC').trim() : '';
const validStudentNumber = value => /^[0-9]{8}$/u.test(value);
const hasStudentNumbers = members => !!members?.length && members.every(member => typeof member.studentNumberHash === 'string');

function readRoster(input, demo = false) {
  if (!Array.isArray(input?.groups) || input.groups.length !== 10) reject('groups에 10개 조가 필요합니다.');
  const seen = new Set();
  const numbers = new Set();
  return input.groups.flatMap((group, index) => {
    if (!Array.isArray(group) || group.length < 1 || group.length > 12) reject('각 조에 1~12명을 등록하세요.');
    return group.map(item => {
      const name = short(typeof item === 'string' ? item : item?.name, 40);
      const key = normalize(name);
      if (seen.has(key)) reject('같은 이름이 두 번 등록되어 있습니다.');
      seen.add(key);
      const student = {id: randomUUID(), name, key, team: String(index + 1)};
      if (demo) return student;
      const number = studentNumber(item?.studentNumber);
      if (!validStudentNumber(number) || numbers.has(number)) reject('모든 학생에게 서로 다른 8자리 학번이 필요합니다.');
      numbers.add(number);
      return {...student, studentNumberHash: digest(`${student.id}:${number}`)};
    });
  });
}

async function existingClass(preferred) {
  const current = (await entryRef.get()).data()?.id;
  for (const id of new Set([current, preferred])) {
    if (!validId(id)) continue;
    const state = (await references(id).session.get()).data();
    if (state?.demo === false) return {id, stage: state.stage};
  }
  const snapshot = await db.collection('sessions').where('demo', '==', false).limit(1).get();
  const session = snapshot.docs[0];
  return session ? {id: session.id, stage: session.data().stage} : null;
}

function readLocalRoster() {
  const downloads = process.env.MATSCI_MAC_DOWNLOADS_ROSTER;
  if (!downloads || local) return null;
  for (const file of [downloads, join(__dirname, '../.firebase/materials_teams.json')]) {
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (parsed?.groups?.length === 10 && Array.isArray(parsed.groups) &&
          parsed.groups.every(group => Array.isArray(group) && group.length &&
            group.every(item => validStudentNumber(studentNumber(item?.studentNumber)))))
        return parsed;
    } catch {
      continue;
    }
  }
  return null;
}

const rehearsalLeaders = {'1': {name: '성효경', pin: '11111111'}, '2': {name: '최현주', pin: '22222222'}};
const isRehearsalTeam = team => Number(team) > 2;
const isVirtualHost = (req, state, config) => state.pairedRehearsal && req.auth.token.admin === true &&
  isRehearsalTeam(state.round?.host) && !config.leaders[state.round.host];

async function create(req) {
  adminOnly(req);
  const pairedRehearsal = req.data.pairedRehearsal === true;
  const demo = pairedRehearsal || req.data.demo === true;
  const demoName = pairedRehearsal ? rehearsalLeaders['1'].name : demo && req.data.demoStudentName ? short(req.data.demoStudentName, 40) : '테스트 1-1';
  let groupFile = demo ? {groups: teams.map(team =>
    Array.from({length: Number(team) < 8 ? 7 : 6}, (_, index) =>
      index === 0 && team === '1' ? demoName
        : index === 0 && pairedRehearsal && rehearsalLeaders[team] ? rehearsalLeaders[team].name
        : `테스트 ${team}-${index + 1}`))} : req.data.roster;
  if (local && !demo) reject('로컬 테스트 환경에서는 가상 학생만 사용할 수 있습니다.');
  const source = !demo && req.data.reuseRoster === true ? await existingClass(req.data.preferred) : null;
  const previous = source ? (await references(source.id).roster.get()).data()?.members : null;
  const reuse = hasStudentNumbers(previous);
  if (!demo && req.data.reuseRoster === true && !reuse) {
    groupFile = readLocalRoster();
    if (!groupFile) reject('학번이 포함된 materials_teams.json을 맥의 다운로드 폴더에 저장한 뒤 다시 시도하세요.');
  }
  let roster = reuse ? previous.map(({id, name, key, team, studentNumberHash}) =>
    ({id, name, key, team, studentNumberHash})) : readRoster(groupFile, demo);
  if (pairedRehearsal) roster = roster.map(student => {
    const leader = rehearsalLeaders[student.team];
    const pin = leader?.name === student.name ? leader.pin : '11111111';
    return {...student, studentNumberHash: digest(`${student.id}:${pin}`)};
  });
  const id = randomBytes(8).toString('hex');
  const r = references(id);
  const settings = {rules: {...defaults}, selected: {}, leaders: {}, archive: [], engine: version};
  const batch = db.batch();
  batch.create(r.session, {...fresh(Date.now() + 1000 * defaults.stageSeconds[0], demo),
    ...(pairedRehearsal ? {pairedRehearsal: true} : {})
  });
  if (!demo) batch.set(entryRef, {id});
  if (pairedRehearsal) batch.set(rehearsalEntryRef, {id, expiresAt: Date.now() + rehearsalLinkLifetime});
  batch.create(r.control, settings);
  batch.create(r.roster, {members: roster});
  for (const team of teams) batch.create(r.team(team), teamView(settings, roster, team));
  await batch.commit();
  return {id};
}

function settingsFrom(input) {
  if (!input || typeof input !== 'object') reject('설정 형식을 확인하세요.');
  const number = (n, min, max) => {
    if (!Number.isInteger(n) || n < min || n > max) reject('설정 범위를 확인하세요.');
    return n;
  };
  const array = (n, size, min, max) => {
    if (!Array.isArray(n) || n.length !== size) reject('설정 배열 길이를 확인하세요.');
    return n.map(value => number(value, min, max));
  };
  const maxHints = number(input.maxHints, 1, 10);
  if (!Array.isArray(input.fields) || input.fields.length > 64 || !Array.isArray(input.levels)
    || !input.levels.length || input.levels.length > 3) reject('출제 분야와 난이도를 확인하세요.');
  const stageSeconds = array(input.stageSeconds, 6, 10, 7200);
  const roundSeconds = number(input.roundSeconds, 10, 600);
  stageSeconds[4] = roundSeconds * roundCount;
  return {
    stageSeconds, roundSeconds, awards: array(input.awards, 4, 0, 100),
    wrong: number(input.wrong, 0, 100), host: number(input.host, 0, 100),
    maxHints, minHints: number(input.minHints, 0, maxHints), stop: number(input.stop, 1, 100),
    cooldown: number(input.cooldown, 1, 60),
    fields: [...new Set(input.fields.map(value => short(value, 100)))],
    levels: [...new Set(input.levels.map(value => number(value, 1, 3)))].sort()
  };
}

async function command(req) {
  if (req.data?.action === 'clock') return {time: Date.now()};
  if (req.data?.action === 'studentEntry') {
    const id = (await entryRef.get()).data()?.id;
    const state = validId(id) ? (await references(id).session.get()).data() : undefined;
    return {id: state && state.stage < 5 ? id : null};
  }
  const uid = req.auth?.uid;
  if (!uid) reject('인증이 필요합니다.', 'unauthenticated');
  const p = req.data || {};
  const {action} = p;
  let {id} = p;
  let rehearsalShortcut = false;
  if (action === 'join' && p.defaultEntry === true && typeof p.name === 'string' &&
      Object.values(rehearsalLeaders).some(leader => normalize(p.name) === normalize(leader.name) &&
        studentNumber(p.studentNumber) === leader.pin)) {
    const entry = (await rehearsalEntryRef.get()).data();
    if (!validId(entry?.id) || !(entry.expiresAt > Date.now()))
      reject('전광판에서 동반 테스트 수업을 열어 주세요. 기본 주소 연결은 한 시간 동안 유효합니다.');
    id = entry.id;
    rehearsalShortcut = true;
  }
  if (action === 'personalPractice') {
    const base = concept(short(p.base, 40), seed);
    const compare = concept(short(p.word, 40), seed);
    await limit('personal-practice', uid, 10000, 3);
    const [activeRounds, locked] = await Promise.all([
      db.collection('sessions').where('autoCloseAt', '>', Date.now()).get(),
      db.collection('sessions').where('practiceLockUntil', '>', Date.now()).limit(1).get()
    ]);
    if (!locked.empty || activeRounds.docs.some(snapshot => snapshot.data().stage === 4))
      reject('실전 라운드 중에는 개인 연습이 잠시 중지됩니다.');
    return {score: await similarity(db, base, compare)};
  }
  if (action === 'demoAdmin') {
    if (!local) reject('로컬 에뮬레이터 전용입니다.', 'permission-denied');
    await getAuth().setCustomUserClaims(uid, {admin: true});
    return {ok: true};
  }
  if (action === 'existingClass') {
    adminOnly(req);
    const session = local ? null : await existingClass(p.preferred);
    const roster = session ? (await references(session.id).roster.get()).data()?.members : null;
    const ready = hasStudentNumbers(roster);
    return {session: ready ? session : null, localRoster: !ready && !!readLocalRoster()};
  }
  if (action === 'create') return create(req);
  if (!validId(id)) reject('세션 주소를 확인하세요.', 'invalid-argument');
  const r = references(id);
  const now = Date.now();
  if (action === 'tick') {
    await limit('tick', uid, 3500);
    await expire(id, now);
    return {ok: true};
  }
  if (['delete','vocab','export','manageRoster'].includes(action)) {
    adminOnly(req);
    if (action === 'delete') {
      await r.session.delete();
      await db.recursiveDelete(r.session);
      return {ok: true};
    }
    if (action === 'export') {
      const [state, settings, active, ...rooms] = (await db.getAll(r.session, r.control, r.live, ...teams.map(r.team))).map(data);
      if (!state) reject('세션을 찾을 수 없습니다.', 'not-found');
      const archive = settings.archive.length
        ? (await db.getAll(...settings.archive.map(r.archive))).map(data).filter(Boolean) : [];
      if (state.round && !state.round.closed && active) archive.push(active);
      return {state, rules: settings.rules, roster: rooms.flatMap(room => room.roster.map(member => ({...member, team: room.team}))), rounds: archive};
    }
    if (action === 'manageRoster') {
      if (local) reject('로컬 테스트 환경에서는 가상 학생만 사용할 수 있습니다.');
      const roster = readRoster(p.roster);
      await db.runTransaction(async tx => {
        const [state, settings, ...rooms] = (await tx.getAll(r.session, r.control, ...teams.map(r.team))).map(data);
        if (state?.stage !== 0) reject('대기실에서만 명단을 변경할 수 있습니다.');
        rooms.flatMap(room => room.roster).filter(member => member.uid).forEach(member => tx.delete(r.member(member.uid)));
        settings.leaders = {};
        tx.update(r.session, {readyTeams: []});
        tx.set(r.control, settings);
        tx.set(r.roster, {members: roster});
        teams.forEach(team => tx.set(r.team(team), teamView(settings, roster, team)));
      });
      return {ok: true};
    }
    if (p.words == null) return {words: (await r.vocab.get()).data()?.words || seed};
    let words;
    try { words = vocabulary(p.words); } catch (error) { reject(error.message, 'invalid-argument'); }
    if (Buffer.byteLength(JSON.stringify(words)) > 600000) reject('용어집을 UTF-8 기준 600KB 이내로 줄이세요.');
    await db.runTransaction(async tx => {
      if ((await tx.get(r.session)).data()?.stage !== 0) reject('대기실에서만 용어를 변경할 수 있습니다.');
      tx.set(r.vocab, {words});
    });
    return {ok: true};
  }
  if (action === 'results') {
    const [state, config, member] = (await db.getAll(r.session, r.control, r.member(uid))).map(data);
    if (state?.stage !== 5 || (!member && req.auth.token.admin !== true))
      reject('최종 결과는 참가자에게 제공됩니다.', 'permission-denied');
    const archive = (await db.getAll(...config.archive.map(r.archive))).map(data);
    return {rounds: archive.filter(round => round.number > 0).map(({number, answer, guesses}) => ({
      number, guesses, ...(req.auth.token.admin === true || guesses.some(guess => guess.correct) ? {answer} : {})
    }))};
  }
  if (action === 'join') {
    const shard = digest(uid).slice(0, 1);
    await limit('join-ip', `${req.rawRequest.ip || 'unknown'}:${shard}`, 60000, 20);
    await limit('join-user', uid, 60000, 10);
  }
  if (action === 'ping') await limit('ping', uid, 15000);
  if (action === 'suggest' || action === 'vote') await limit('team-action', uid, 1000, 1);

  let computed;
  if (['hint', 'practice'].includes(action)) {
    const [state, settings, live, member, dictionary] =
      (await db.getAll(r.session, r.control, r.live, r.member(uid), r.vocab)).map(data);
    if (!state || !settings || state.paused || (state.stage !== 0 || action !== 'practice') && now >= state.deadline) reject('현재 스테이지의 시간이 종료되었습니다.');
    if (settings.engine !== version) reject('세션 생성 시점의 유사도 엔진이 필요합니다. 교수자에게 문의하세요.');
    const words = dictionary?.words || seed;
    if (action === 'practice') {
      if (!member || ![0, 1, 2].includes(state.stage)) reject('실전 준비 전까지만 개인 연습을 할 수 있습니다.', 'permission-denied');
      const base = concept(short(p.base), words);
      const compare = concept(short(p.word), words);
      await limit('similarity-' + action, uid, 2500);
      const score = await similarity(db, base, compare);
      const [latest, access] = (await db.getAll(r.session, r.member(uid))).map(data);
      if (!access || latest?.stage !== state.stage || latest.paused || latest.stage !== 0 && Date.now() >= latest.deadline)
        reject('자유 연습이 종료되었습니다.');
      return {score};
    }
    const round = state.round;
    if (!round || p.round !== round.key || round.closed || round.hintClosed) reject('힌트를 제출할 수 없습니다.');
    if (state.stage === 2) adminOnly(req);
    else if (!isVirtualHost(req, state, settings) && (state.stage !== 4 || !member || round.host !== member.team || settings.leaders[member.team] !== uid))
      reject('출제 조장만 힌트를 제출할 수 있습니다.', 'permission-denied');
    const answer = concept(live.answer, words);
    const hint = concept(short(p.word), words);
    if (answer.key === hint.key || answer.key.startsWith('free:') && normalize(live.answer) === normalize(p.word))
      reject('정답과 동일한 용어·동의어·약어는 힌트로 제출할 수 없습니다.');
    if (round.hints.some(entry => concept(entry.word, words).key === hint.key)) reject('이미 사용한 힌트입니다.');
    await limit('similarity-' + action, uid, 2500);
    computed = {key: round.key, attempt: round.attempt, identity: hint.key, score: await similarity(db, answer, hint)};
  }

  let evaluatedGuess;
  if (action === 'guess') {
    const [state, config, live, member, dict] =
      (await db.getAll(r.session, r.control, r.live, r.member(uid), r.vocab)).map(data);
    const round = state?.round;
    if (round?.phase === 'guess' && !round.closed && !state.paused && now < state.deadline &&
        round.key === p.round && round.attempt === p.attempt && member && member.team !== round.host &&
        config.leaders[member.team] === uid && !round.submitted.includes(member.team) && validId(p.requestId)) {
      const words = dict?.words || seed;
      const guess = concept(short(p.word), words);
      if (round.hints.some(hint => concept(hint.word, words).key === guess.key))
        reject('공개된 힌트와 같은 단어는 답안으로 제출할 수 없습니다.');
      const answer = concept(live.answer, words);
      evaluatedGuess = {key: round.key, answer: live.answer, correct: await similarity(db, answer, guess) >= guessThreshold};
    }
  }

  const controls = new Set(['stage','next','pause','close','settings','leader','resetMember','points','reset','extendSelection','startGuessing','publishEntry','backStage','restartRehearsal','startMain']);
  if (controls.has(action)) adminOnly(req);
  if (!controls.has(action) && !['join','leave','ping','ready','vote','choose','suggest','guess','hint'].includes(action))
    reject('지원하지 않는 요청입니다.', 'invalid-argument');
  return db.runTransaction(async tx => {
    const [state, config, roster, live, member, dict] = (await tx.getAll(
      r.session, r.control, r.roster, r.live, r.member(uid), r.vocab)).map(data);
    if (!state || !config || !roster) reject('세션을 찾을 수 없습니다.', 'not-found');
    const words = dict?.words || seed;
    const time = Date.now();
    const team = member?.team;
    const isLeader = team && config.leaders[team] === uid;
    const currentRound = state.round;
    const activeRound = currentRound && !currentRound.closed && !state.paused && time < state.deadline;
    const finish = () => finishRound(tx, r, state, config, live);
    const open = (number, answer) => {
      tx.set(r.live, setupRound(state, config, number, answer, time));
      tx.set(r.session, state);
    };
    if (action === 'publishEntry') {
      if (state.stage === 5) reject('이미 종료된 세션입니다.');
      if (state.pairedRehearsal) reject('동반 테스트는 세션별 학생 링크를 사용하세요.');
      tx.set(entryRef, {id});
      return {ok: true};
    }
    if (action === 'join' || action === 'ping') {
      if (rehearsalShortcut && (!state.pairedRehearsal || state.stage === 5))
        reject('동반 테스트 수업을 다시 열어 주세요.');
      const student = member
        ? roster.members.find(entry => entry.id === member.id)
        : action === 'join' && roster.members.find(entry => entry.key === normalize(short(p.name, 40)));
      const number = studentNumber(p.studentNumber);
      if (!student || !member && (state.stage === 5 ||
        (state.pairedRehearsal || !state.demo) &&
        (!validStudentNumber(number) ||
          student.studentNumberHash !== digest(`${student.id}:${number}`))))
        reject('명단에 등록된 이름과 학번을 확인하세요.', 'permission-denied');
      const room = (await tx.get(r.team(student.team))).data();
      const profile = room.roster.find(entry => entry.id === student.id);
      if (!member) {
        if (profile.uid) reject('이 이름으로 이미 접속했습니다. 교수자에게 문의하세요.', 'permission-denied');
        tx.set(r.member(uid), {id: student.id, name: student.name, team: student.team});
      }
      profile.uid = uid;
      profile.seen = time;
      if (!room.leader && (!state.pairedRehearsal || !rehearsalLeaders[student.team] || student.name === rehearsalLeaders[student.team].name)) {
        config.leaders[student.team] = uid;
        room.leader = uid;
        tx.set(r.control, config);
      }
      tx.set(r.team(student.team), room);
      return {ok: true, ...(rehearsalShortcut ? {sessionId: id} : {})};
    }
    if (action === 'ready') {
      if (!isLeader) reject('조장만 준비 상태를 변경할 수 있습니다.', 'permission-denied');
      if (state.stage > 1) reject('대기실과 개인 연습에서 준비 상태를 변경할 수 있습니다.');
      if (typeof p.ready !== 'boolean') reject('준비 상태를 지정하세요.', 'invalid-argument');
      const readyTeams = new Set(state.readyTeams);
      if (p.ready) readyTeams.add(team);
      else readyTeams.delete(team);
      tx.update(r.session, {readyTeams: [...readyTeams]});
      return {ok: true};
    }
    if (action === 'leader' || action === 'resetMember' || action === 'leave') {
      if (action === 'leave' && !member) return {ok: true};
      const student = roster.members.find(entry => entry.id === (action === 'leave' ? member.id : p.student));
      if (!student) reject('접속한 학생을 선택하세요.');
      const room = (await tx.get(r.team(student.team))).data();
      const profile = room.roster.find(entry => entry.id === student.id);
      if (!profile?.uid) {
        if (action !== 'leader') return {ok: true};
        reject('접속한 학생을 선택하세요.');
      }
      if (action === 'leave' && profile.uid !== uid) reject('본인 접속만 종료할 수 있습니다.', 'permission-denied');
      if (action === 'leader') room.leader = profile.uid;
      else {
        tx.delete(r.member(profile.uid));
        if (room.votes) delete room.votes[profile.uid];
        if (room.leader === profile.uid) {
          const reserved = state.pairedRehearsal && rehearsalLeaders[student.team];
          room.leader = room.roster.find(other =>
            other.uid && other.uid !== profile.uid && (!reserved || other.name === reserved.name))?.uid || null;
        }
        profile.uid = null;
        profile.seen = 0;
      }
      if (config.leaders[student.team] !== room.leader && state.readyTeams?.includes(student.team))
        tx.update(r.session, {readyTeams: state.readyTeams.filter(group => group !== student.team)});
      config.leaders[student.team] = room.leader;
      tx.set(r.control, config);
      tx.set(r.team(student.team), room);
      return {ok: true};
    }
    if (action === 'settings') {
      const next = settingsFrom(p.rules);
      if (state.stage >= 3 && (JSON.stringify(next.fields) !== JSON.stringify(config.rules.fields)
        || JSON.stringify(next.levels) !== JSON.stringify(config.rules.levels))) reject('출제 후보가 이미 배정되었습니다.');
      if (activeRound || state.paused && currentRound && !currentRound.closed) reject('라운드 종료 후 설정을 변경하세요.');
      config.rules = next;
      tx.set(r.control, config);
      return {ok: true};
    }
    function assignRoom(room, candidates) {
      const selected = state.pairedRehearsal && isRehearsalTeam(room.team) && !room.leader ? candidates[0] : null;
      if (selected) config.selected[room.team] = selected;
      tx.set(r.team(room.team), {
        team: room.team, roster: room.roster, leader: room.leader, candidates, votes: {},
        ...(selected ? {selected} : {})
      });
    }
    if (action === 'reset' || action === 'backStage' || action === 'restartRehearsal') {
      if (action === 'backStage' && (p.stage !== state.stage || ![3, 4].includes(state.stage)))
        reject('출제 단어 선택 또는 본게임에서만 이전 단계로 돌아갈 수 있습니다.');
      const restart = action === 'restartRehearsal';
      if (restart && !state.pairedRehearsal) reject('동반 테스트 수업에서만 사용할 수 있습니다.');
      const target = action !== 'backStage' ? 0 : state.stage === 4 ? 3 : 1;
      const rooms = (await tx.getAll(...teams.map(r.team))).map(data);
      if (restart) {
        config.leaders = {};
        for (const room of rooms) {
          for (const profile of room.roster) {
            if (profile.uid) tx.delete(r.member(profile.uid));
            profile.uid = null;
            profile.seen = 0;
          }
          room.leader = null;
        }
        tx.set(rehearsalEntryRef, {id, expiresAt: time + rehearsalLinkLifetime});
      }
      const oldArchive = [...config.archive, ...(config.practiceArchive ?? [])];
      delete config.practiceArchive;
      delete config.practiceAnswers;
      config.selected = {};
      config.archive = [];
      tx.set(r.session, {...fresh(time + config.rules.stageSeconds[target] * 1000, state.demo), stage: target,
        ...(state.pairedRehearsal ? {pairedRehearsal: true} : {})
      });
      tx.delete(r.live);
      oldArchive.forEach(key => {tx.delete(r.archive(key));tx.delete(r.reveal(key));});
      rooms.forEach(room => {
        if (target === 3) assignRoom(room, room.candidates);
        else tx.set(r.team(room.team), {team: room.team, roster: room.roster, leader: room.leader});
      });
      tx.set(r.control, config);
      return {ok: true};
    }
    if (action === 'extendSelection') {
      if (state.stage !== 3 || state.paused) reject('출제 단어 선택 시간에만 연장할 수 있습니다.');
      state.deadline = Math.max(time, state.deadline) + 60000;
      tx.set(r.session, state);
      return {ok: true};
    }
    if (action === 'points') {
      const points = Number(p.points);
      if (!teams.includes(p.team) || !Number.isInteger(points) || Math.abs(points) > 10000) reject('조와 점수를 확인하세요.');
      state.scores[p.team].points = points;
      tx.set(r.session, state);
      return {ok: true};
    }
    if (action === 'pause') {
      if (currentRound?.closed || state.stage === 5) reject('진행 중인 스테이지가 없습니다.');
      if (state.paused) {
        state.deadline = time + state.remaining;
        if (currentRound) {
          currentRound.deadline = state.deadline;
          state.autoCloseAt = state.deadline;
          if (currentRound.phase) state.practiceLockUntil = state.deadline;
        }
        state.paused = false;
        state.remaining = 0;
      } else {
        if (time >= state.deadline) reject('이미 시간이 끝났습니다.');
        state.remaining = state.deadline - time;
        state.paused = true;
        delete state.autoCloseAt;
        if (currentRound?.phase) state.practiceLockUntil = time + 6 * 60 * 60000;
      }
      tx.set(r.session, state);
      return {ok: true};
    }
    if (action === 'startGuessing') {
      if (!activeRound || currentRound.phase !== 'hint') reject('힌트를 제출하는 단계에서만 진행할 수 있습니다.');
      startGuessing(state, config.rules, time);
      tx.set(r.session, state);
      return {ok: true};
    }
    if (action === 'close') {
      if (!currentRound || currentRound.closed) reject('진행 중인 라운드가 없습니다.');
      state.paused = false;
      if (currentRound.phase === 'guess') {
        resolveAttempt(state, live, config.rules, time, true);
        tx.set(r.live, live);
      }
      finish();
      return {ok: true};
    }
    if (action === 'next') {
      if (state.stage !== 4 || !currentRound?.closed || currentRound.number >= (state.totalRounds || 10)) reject('다음 라운드를 시작할 수 없습니다.');
      const number = currentRound.number + 1;
      const host = config.hostTeams?.[number - 1] || String(number);
      const answers = state.gameMode === 'practice' ? config.practiceAnswers : config.selected;
      open(number, answers[host].ko);
      return {ok: true};
    }
    if (action === 'startMain') {
      if (state.stage !== 4 || state.gameMode !== 'practice' || !currentRound?.closed || currentRound.number !== roundCount)
        reject('연습 게임에서 모든 조의 출제를 완료하세요.');
      const hosts = [...teams];
      for (let i = hosts.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [hosts[i], hosts[j]] = [hosts[j], hosts[i]];
      }
      config.hostTeams = hosts;
      config.practiceArchive = config.archive;
      config.archive = [];
      state.gameMode = 'main';
      state.scores = scoreboard();
      state.completed = [];
      state.paused = false;
      state.remaining = 0;
      tx.set(r.control, config);
      open(1, config.selected[hosts[0]].ko);
      return {ok: true};
    }
    if (action === 'stage') {
      const target = p.stage;
      if (target > 5 || (target !== state.stage + 1 && !(state.stage < 3 && target === 3))) reject('다음 스테이지만 시작할 수 있습니다.');
      if (currentRound && !currentRound.closed) reject('현재 라운드를 먼저 종료하세요.');
      if (target === 4 && teams.some(key => !config.selected[key])) reject('모든 조가 출제 단어를 확정해야 합니다.');
      if (target === 5 && (state.gameMode === 'practice' || currentRound?.number !== (state.totalRounds || 10))) reject('모든 라운드를 완료하세요.');
      state.stage = target;
      state.paused = false;
      state.remaining = 0;
      state.deadline = time + config.rules.stageSeconds[target] * 1000;
      if (target === 2 && p.word) {
        const answer = short(p.word);
        config.tutorial = concept(answer, words).key;
        tx.set(r.control, config);
        open(0, answer);
      } else if (target === 3) {
        let assigned;
        try { assigned = candidates(words, config.rules.fields, config.rules.levels, config.tutorial); }
        catch (error) { reject(error.message); }
        const rooms = (await tx.getAll(...teams.map(r.team))).map(data);
        rooms.forEach((room, i) => assignRoom(room, assigned[i]));
        if (state.pairedRehearsal) tx.set(r.control, config);
        state.round = null;
        tx.set(r.session, state);
      } else if (target === 4) {
        const rooms = (await tx.getAll(...teams.map(r.team))).map(data);
        config.practiceAnswers = {};
        for (const room of rooms) {
          const selectedId = config.selected[room.team].id;
          const practiceAnswer = room.candidates.find(word => word.id !== selectedId);
          if (!practiceAnswer) reject('연습 게임에 사용할 다른 출제 후보가 필요합니다.');
          config.practiceAnswers[room.team] = practiceAnswer;
          tx.update(r.team(room.team), {practiceAnswer});
        }
        state.totalRounds = roundCount;
        state.scoring = 'classroom';
        state.gameMode = 'practice';
        config.hostTeams = teams;
        tx.set(r.control, config);
        open(1, config.practiceAnswers[teams[0]].ko);
      }
      else tx.set(r.session, state);
      return {ok: true};
    }
    if (action === 'vote' || action === 'choose') {
      if (!team || state.stage !== 3 || state.paused || time >= state.deadline || config.selected[team])
        reject('단어를 선택할 수 없습니다.');
      const room = (await tx.get(r.team(team))).data();
      const choice = room.candidates.find(word => word.id === p.word);
      if (!choice) reject('우리 조의 후보를 선택하세요.');
      if (action === 'vote') room.votes[uid] = choice.id;
      else {
        if (!isLeader) reject('조장만 확정할 수 있습니다.', 'permission-denied');
        room.selected = choice;
        config.selected[team] = choice;
        tx.set(r.control, config);
      }
      tx.set(r.team(team), room);
      return {ok: true};
    }
    if (!activeRound || p.round !== currentRound.key) reject('해당 라운드의 제출 시간이 종료되었습니다.');
    if (action === 'hint') {
      if (state.stage === 2) adminOnly(req);
      else if (!isVirtualHost(req, state, config) && (!isLeader || team !== currentRound.host)) reject('출제 조장만 제출할 수 있습니다.', 'permission-denied');
      if (computed.key !== currentRound.key || computed.attempt !== currentRound.attempt || currentRound.hintClosed || currentRound.hints.length - (currentRound.hintStart ?? 0) >= currentRound.limit
        || currentRound.hints.some(item => concept(item.word, words).key === computed.identity)) reject('힌트를 추가할 수 없습니다.');
      addHint(currentRound, config.rules, short(p.word), computed.score);
      if (currentRound.phase === 'hint' && currentRound.hintClosed) {
        if (currentRound.hints.length >= currentRound.limit &&
            currentRound.hints.every(hint => hint.score < guessThreshold)) {
          currentRound.automaticHint = automaticHint(live.answer, words);
        }
        startGuessing(state, config.rules, time);
      }
      tx.set(r.session, state);
      return {score: computed.score};
    }
    if (!team || team === currentRound.host && action === 'guess' || currentRound.solved.includes(team))
      reject('이 조는 제출할 수 없습니다.', 'permission-denied');
    const input = short(p.word);
    if (action === 'suggest') {
      if (currentRound.phase) reject('찾은 단어는 조장에게 말로 공유하세요.', 'permission-denied');
      const room = (await tx.get(r.team(team))).data();
      if (team === currentRound.host && currentRound.hintClosed) reject('힌트 제출이 끝났습니다.');
      const prior = room.proposals?.round === currentRound.key ? room.proposals.entries : [];
      room.proposals = {round: currentRound.key, entries: [...prior.slice(-29), {name: member.name, word: input}]};
      tx.set(r.team(team), room);
      return {ok: true};
    }
    if (!isLeader) reject('조장만 정답을 제출할 수 있습니다.', 'permission-denied');
    if (!validId(p.requestId)) reject('제출 요청 ID가 필요합니다.');
    const requestId = `${team}:${p.requestId}`;
    if (live.requests[requestId]) return live.requests[requestId];
    if (currentRound.phase) {
      if (currentRound.phase !== 'guess' || currentRound.attempt !== p.attempt)
        reject('현재 추리 차수에서만 답을 제출할 수 있습니다.');
      if (currentRound.submitted.includes(team)) reject('이번 차수에는 이미 제출했습니다.');
      if (evaluatedGuess?.key !== currentRound.key || evaluatedGuess.answer !== live.answer)
        reject('라운드 상태가 바뀌었습니다. 답안을 다시 제출해 주세요.');
      recordAttemptGuess(state, live, team, input, evaluatedGuess.correct, time);
      const result = {received: true};
      live.requests[requestId] = result;
      if (state.pairedRehearsal) {
        const others = teams.filter(key => key !== currentRound.host);
        const virtual = others.filter(key => isRehearsalTeam(key) && !config.leaders[key]);
        if (others.every(key => virtual.includes(key) || currentRound.submitted.includes(key))) {
          for (const key of virtual) {
            if (currentRound.submitted.includes(key)) continue;
            const word = (state.gameMode === 'practice' ? config.practiceAnswers : config.selected)[key].ko;
            recordAttemptGuess(state, live, key, word, concept(word, words).key === concept(live.answer, words).key, time);
          }
        }
      }
      if (currentRound.submitted.length === teams.length - 1 && resolveAttempt(state, live, config.rules, time))
        finish();
      else tx.set(r.session, state);
      tx.set(r.live, live);
      return result;
    }
    if (time - (live.last[team] || 0) < config.rules.cooldown * 1000) reject('제출 대기 시간이 남아 있습니다.');
    if (live.guesses.length >= 1200) reject('라운드 제출 기록이 가득 찼습니다.');
    const correct = concept(input, words).key === concept(live.answer, words).key;
    const result = scoreGuess(state, live, config.rules, team, correct, input, time);
    live.requests[requestId] = result;
    if (state.stage === 2) currentRound.trial = live.trial;
    tx.set(r.live, live);
    tx.set(r.session, state);
    if (currentRound.solved.length === (state.stage === 2 ? 10 : 9)) finish();
    return result;
  }, {maxAttempts: 8});
}

exports.command = onCall(options, async req => {
  try { return await command(req); }
  catch (error) {
    if (error instanceof HttpsError) throw error;
    console.error('Command error', error.code || error.name);
    throw new HttpsError('internal', '서버 처리 중 오류가 발생했습니다. 잠시 후 다시 시도하세요.');
  }
});

exports.closeExpired = onSchedule({region: options.region, schedule: 'every 1 minutes', maxInstances: 1}, async () => {
  const due = await db.collection('sessions').where('autoCloseAt', '<=', Date.now()).get();
  for (const doc of due.docs) {
    const state = doc.data();
    if (state.round && !state.round.closed && !state.paused) await expire(doc.id);
  }
});
