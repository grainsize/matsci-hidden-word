const fs = require('node:fs');
const path = require('node:path');

const normalize = value => value.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, '');
const labels = word => [word.ko, word.en, ...word.aliases];
const glossary = new Map(require('./dictionary-supplement.json').map(([name, , , definition]) =>
  [normalize(name), {name, definition}]));
const conceptGroups = new Map();
fs.readFileSync(path.join(__dirname, 'concept-groups.txt'), 'utf8').trim().split('\n')
  .forEach((line, group) => {
    for (const label of line.split('|').map(normalize)) {
      if (!conceptGroups.has(label)) conceptGroups.set(label, []);
      conceptGroups.get(label).push(group);
    }
  });
const answerPool = new Set(fs.readFileSync(path.join(__dirname, 'answer-pool.txt'), 'utf8').trim().split(/[|\n]/));
const seed = fs.readFileSync(path.join(__dirname, 'vocabulary.txt'), 'utf8').trim().split('\n')
  .filter(line => line.trim())
  .reduce((result, line) => {
    if (line.startsWith('# ')) {
      result.field = line.slice(2);
    } else {
      const [ko, en, aliases = '', definition = '', difficulty = '2', related = ''] = line.split('|');
      result.words.push({
        id: en.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
        ko, en, aliases: aliases.split(',').filter(Boolean), field: result.field,
        definition, related: related.split(',').filter(Boolean), difficulty: Number(difficulty),
        eligible: Boolean(definition) && answerPool.has(ko), vectorRef: null
      });
    }
    return result;
  }, {field: '', words: []}).words;

// Accept both precipitation products as one game answer while retaining both definitions.
const precipitationProductIds = new Set(['precipitate', 'precipitated-phase']);

// Keep previously displayed practice concepts out of live games as well.
const practiceNames = [...require('./practice-examples.json'),
  '전위', '슬립', '확산', '공공', '결정립계'];
const practiceLabels = new Set(practiceNames.map(normalize));
for (const word of seed) {
  const aliases = labels(word).map(normalize);
  if (aliases.some(label => practiceLabels.has(label))) {
    aliases.forEach(label => practiceLabels.add(label));
  }
}
const isPracticeWord = word => precipitationProductIds.has(word.id) || labels(word).some(label => practiceLabels.has(normalize(label)));

function vocabulary(input) {
  if (!Array.isArray(input) || input.length > 700) throw new Error('용어는 배열로 최대 700개까지 등록할 수 있습니다.');
  const ids = new Set();
  const names = new Map();
  return input.map(item => {
    const {id, ko, en, field, definition, difficulty} = item;
    const aliases = item.aliases ?? [];
    const related = item.related ?? [];
    if (![id, ko, en, field, definition].every(s => typeof s === 'string' && s.trim() && s.length <= 350)
      || !/^[a-z0-9_-]{1,100}$/.test(id) || ids.has(id)
      || ![1, 2, 3].includes(difficulty)
      || ![aliases, related].every(list => Array.isArray(list) && list.length <= 12 &&
        list.every(s => typeof s === 'string' && s.trim() && s.length <= 100))) {
      throw new Error('용어 ID, 정의, 난이도 또는 별칭 형식을 확인하세요.');
    }
    ids.add(id);
    const clean = {id, ko, en, field, definition, difficulty, aliases, related, eligible: item.eligible !== false, vectorRef: null};
    for (const label of labels(clean)) {
      const key = normalize(label);
      if (names.has(key) && names.get(key) !== id) throw new Error(`별칭이 중복됩니다. ${label}`);
      names.set(key, id);
    }
    return clean;
  });
}

function concept(value, words) {
  const key = normalize(value);
  const free = value.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
  const matches = w => labels(w).some(label => normalize(label) === key);
  const match = words.find(matches) || seed.find(w => precipitationProductIds.has(w.id) && matches(w));
  const word = match && precipitationProductIds.has(match.id)
    ? words.find(w => w.id === 'precipitated-phase') || seed.find(w => w.id === 'precipitated-phase')
    : match;
  const supplement = glossary.get(key);
  return word
    ? {
      key: word.id,
      surface: normalize(word.ko),
      text: [word.ko, word.en, word.definition, ...word.related].filter(Boolean).join('. '),
      labels: labels(word).map(normalize),
      related: word.related.map(normalize),
      groups: conceptGroups.get(normalize(word.ko)) || []
    }
    : {
      key: `free:${free}`,
      surface: key,
      text: supplement ? `${supplement.name}. ${supplement.definition}` : free
    };
}

const candidatesPerTeam = 4;
const teamCount = 10;

function candidates(words, fields, levels, excluded) {
  const total = candidatesPerTeam * teamCount;
  const pool = words.filter(w => w.eligible && !isPracticeWord(w) && (!fields.length || fields.includes(w.field))
    && levels.includes(w.difficulty) && w.id !== excluded);
  if (pool.length < total) throw new Error(`선택한 분야와 난이도에 출제 가능 용어가 ${total}개 이상 필요합니다.`);
  const {randomInt} = require('node:crypto');
  const teams = Array.from({length: teamCount}, () => []);
  const buckets = levels.map(level => pool.filter(word => word.difficulty === level));
  const chosen = levels.map(() => []);
  for (let count = 0; count < total;) {
    for (let i = 0; i < buckets.length && count < total; i++) {
      const bucket = buckets[i];
      if (!bucket.length) continue;
      chosen[i].push(bucket.splice(randomInt(bucket.length), 1)[0]);
      count++;
    }
  }
  const offset = randomInt(teamCount);
  chosen.flat().forEach((word, index) => teams[(offset + index) % teamCount].push({
    id: word.id, ko: word.ko, en: word.en, difficulty: word.difficulty
  }));
  return teams;
}

function automaticHint(answer, words) {
  const identity = concept(answer, words).key;
  const equivalents = words.filter(word => word.id === identity ||
    precipitationProductIds.has(word.id) && precipitationProductIds.has(identity));
  const term = equivalents[0];
  if (term) {
    const aliases = equivalents.flatMap(labels).map(normalize);
    const safe = text => text && aliases.every(label => !normalize(text).includes(label));
    if (safe(term.definition)) return term.definition;
    if (safe(term.field)) return `분야 · ${term.field}`;
  }
  return `정답은 띄어쓰기를 빼고 ${[...normalize(answer)].length}글자입니다.`;
}

module.exports = {normalize, concept, seed, candidates, vocabulary, automaticHint};
