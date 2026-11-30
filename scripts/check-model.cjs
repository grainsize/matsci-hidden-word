const assert = require('node:assert/strict');
const {embed, calculate} = require('../functions/engine.cjs');
const {concept, seed} = require('../functions/vocabulary.cjs');

async function run() {
  const examples = [
    ['전위', 'Dislocation'], ['FCC', '면심입방구조'],
    ['전위', '버거스 벡터'], ['전위', '슬립'], ['전위', '가공경화'],
    ['마르텐사이트', '오스테나이트'], ['석출강화', '시효경화'],
    ['피로', '균열전파'], ['SEM', 'TEM'], ['확산', '파괴인성'],
    ['결정립계', '고분자'], ['전위', '커피'], ['금속', '메타물질']
  ];
  const vectors = new Map();
  const scores = [];
  for (const [left, right] of examples) {
    const a = concept(left,seed), b = concept(right,seed);
    if (a.key === b.key) {
      scores.push(100);
      continue;
    }
    for (const term of [a,b]) {
      if (!vectors.has(term.text)) vectors.set(term.text, await embed(term.text));
    }
    const va = vectors.get(a.text), vb = vectors.get(b.text);
    assert.equal(va.length, 384);
    const score = calculate(va, vb);
    assert.equal(score, calculate(vb, va));
    scores.push(score);
  }
  assert(scores[2] > scores[11]);
  assert(scores[8] > scores[10]);
  console.table(examples.map(([term, other], index) => ({term, other, similarity: scores[index].toFixed(1)})));
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
