const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const model = 'Xenova/multilingual-e5-small';
const revision = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
const version = 'e5-small-q8-v2';
const hash = input => createHash('sha256').update(input).digest('hex');
let pipeline;
const pending = new Map();
// Metallurgical relationships reviewed independently of embedding scores.
const reviewedScores = new Map([
  ['free:가공경화율:work-hardening', 97],
  ['grain-refinement:strength', 78],
  ['grain-refinement:yield-strength', 88],
  ['grain-refinement:hall-petch-relation', 92],
  ['precipitated-phase:precipitation', 90],
  // Aging conditions, precipitation during aging, and the resulting hardening.
  ['age-hardening:aging', 91],
  ['aging:artificial-aging', 90],
  ['aging:natural-aging', 88],
  ['aging:overaging', 89],
  ['aging:precipitation', 86],
  ['aging:precipitation-strengthening', 82],
  ['aging:solution-treatment', 75],
  ['aging:supersaturated-solid-solution', 77],
  ['aging:free:경화', 61],
  ['aging:free:열처리', 63]
]);

// Each line lists a parent concept followed by its narrower concepts.
const parents = new Map();
for (const line of readFileSync(join(__dirname, 'concept-hierarchy.txt'), 'utf8').trim().split(/\r?\n/u)) {
  const [parent, ...children] = line.split('|').map(label => label.replace(/\s+/gu, ''));
  for (const child of children) {
    if (!parents.has(child)) parents.set(child, []);
    parents.get(child).push(parent);
  }
}

// Each row links an anchor to its mechanisms, measurements, or characteristic structures.
const relatedPairs = new Set();
const pairKey = (a, b) => [a, b].sort().join('|');
for (const line of readFileSync(join(__dirname, 'concept-relations.txt'), 'utf8').trim().split(/\r?\n/u)) {
  const [anchor, ...related] = line.split('|').map(label => label.replace(/\s+/gu, ''));
  for (const term of related) relatedPairs.add(pairKey(anchor, term));
}

function ancestorScore(child, ancestor) {
  let level = parents.get(child) || [];
  const visited = new Set([child]);
  for (const score of [79, 68, 60]) {
    if (level.includes(ancestor)) return score;
    level = level.flatMap(term => {
      if (visited.has(term)) return [];
      visited.add(term);
      return parents.get(term) || [];
    });
  }
}

async function embed(text) {
  if (!pipeline) {
    pipeline = import('@huggingface/transformers').then(({pipeline, env}) => {
      env.cacheDir = process.env.EMBEDDING_CACHE_DIR || '/tmp/matsci-model';
      env.localModelPath = env.cacheDir;
      return pipeline('feature-extraction', model, {
        revision: revision, dtype: 'q8', device: 'cpu'
      });
    }).catch(error => {
      pipeline = undefined;
      throw error;
    });
  }
  const extractor = await pipeline;
  const tensor = await extractor(`query: ${text}`, {pooling: 'mean', normalize: true});
  return Array.from(tensor.data);
}

function calculate(a, b) {
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] ** 2;
    bb += b[i] ** 2;
  }
  if (!aa || !bb || a.length !== b.length) throw new Error('임베딩 벡터를 확인할 수 없습니다.');
  const cosine = dot / Math.sqrt(aa * bb);
  return Math.round(Math.max(0, Math.min(99.9, (cosine - 0.78) / 0.155 * 100)) * 10) / 10;
}

function domainScore(a, b, modelScore) {
  const directlyRelated = a.related?.some(label => b.labels?.includes(label))
    || b.related?.some(label => a.labels?.includes(label));
  if (directlyRelated) return Math.max(86, Math.min(95, modelScore));

  const sharedGroup = a.groups?.some(group => b.groups?.includes(group));
  if (sharedGroup) return Math.max(58, Math.min(95, modelScore));
  return Math.min(84.9, modelScore);
}

async function cached(ref, produce, field) {
  const key = ref.path;
  if (!pending.has(key)) {
    pending.set(key, (async () => {
      const existing = (await ref.get()).data()?.[field];
      if (existing !== undefined) return existing;
      const value = await produce();
      await ref.set({[field]: value});
      return value;
    })().finally(() => pending.delete(key)));
  }
  return pending.get(key);
}

function measuresConcept(base, term) {
  if (!term.surface) return false;
  return base.labels?.some(label => /^[가-힣]{2,}$/u.test(label) &&
    term.surface.startsWith(label) && /^(?:율|률|속도|계수|지수)$/u.test(term.surface.slice(label.length)));
}

function knownScore(a, b) {
  if (a.key === b.key) return 100;
  const reviewedKeys = [a, b].map(term => term.key.startsWith('free:') ? `free:${term.surface}` : term.key);
  const reviewed = reviewedScores.get(reviewedKeys.sort().join(':'));
  if (reviewed !== undefined) return reviewed;
  const hierarchy = ancestorScore(a.surface, b.surface) ?? ancestorScore(b.surface, a.surface);
  if (hierarchy !== undefined) return hierarchy;
  if (measuresConcept(a, b) || measuresConcept(b, a)) return 90;
  if (relatedPairs.has(pairKey(a.surface, b.surface))) return 78;
}

async function similarity(db, a, b) {
  const known = knownScore(a, b);
  if (known !== undefined) return known;
  const keys = [a.text, b.text].map(text => hash(`${version}:${text}`));
  const modelScore = await cached(db.collection('similarityCache').doc(keys.slice().sort().join('-')), async () => {
    const vectors = await Promise.all([a, b].map((term, i) =>
      cached(db.collection('embeddings').doc(keys[i]), () => embed(term.text), 'vector')));
    return calculate(...vectors);
  }, 'score');
  return domainScore(a, b, modelScore);
}

module.exports = {embed, calculate, similarity, knownScore, domainScore, version};
