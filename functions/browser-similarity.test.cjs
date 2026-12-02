const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');

test('browser similarity covers semantic clues while retaining game thresholds', async () => {
  const {createServer} = await import('vite');
  const server = await createServer({
    root: join(__dirname, '..'), server: {middlewareMode: true, hmr: false}
  });
  try {
    const {answerPool, browserSimilarity: score, browserHintSimilarity: hint, browserRelatedClues: clues} = await server.ssrLoadModule('/src/browserVocabulary.ts');
    const unrelated = score('고분자', '마르텐사이트');
    for (const term of ['원자', '탄소', '수소']) {
      const similarity = score('고분자', term);
      assert(similarity > unrelated && similarity < 65, `${term} scored ${similarity}`);
      assert.equal(similarity, score(term, '고분자'));
    }
    assert.equal(score('고분자', '폴리머'), 100);
    for (const alias of ['α-철', 'α철', 'α-Fe', 'αFe', 'alpha iron']) {
      assert.equal(score('페라이트', alias), 100);
    }
    assert.notEqual(score('페라이트', '오스테나이트'), 100);
    assert.equal(hint('고분자', '폴리머'), 100);
    for (const term of ['단량체', '중합', '가교', '반복단위', '분자량', '점탄성', '분자사슬', '사슬']) {
      assert(hint('고분자', term) >= 65 && hint('고분자', term) < 100);
      assert(score('고분자', term) < 65);
    }
    assert.equal(score('고분자', '열가소성수지'), 79);
    assert.equal(score('시효', '석출'), 86);
    assert.equal(score('항복강도', '인장'), 62);
    assert.equal(score('tension', '항복강도'), 62);
    assert.equal(hint('항복강도', '인장'), 72);
    assert.equal(score('인장시험', '인장') < 100, true);
    assert.equal(score('압축강도', '압축'), 64);
    assert.equal(score('전단강도', '전단'), 64);
    const dictionary = readFileSync(join(__dirname, 'vocabulary.txt'), 'utf8').split('\n')
      .filter(line => line && !line.startsWith('#')).map(line => line.split('|')[0]);
    const practice = require('./practice-examples.json');
    for (const answer of [...answerPool, ...practice]) {
      const mapped = clues(answer);
      assert(mapped.length >= 5, `Only ${mapped.length} mapped clues for ${answer}`);
      assert.equal(new Set(mapped.map(clue => clue.word)).size, mapped.length);
      assert(mapped.every(clue => clue.score === hint(answer, clue.word) && score(answer, clue.word) < 100));
    }
    for (const answer of answerPool) {
      const validClues = dictionary.filter(term => {
        const similarity = score(answer, term);
        return similarity >= 65 && similarity < 100;
      });
      assert(validClues.length >= 2, `Missing usable clues for ${answer}`);
    }
  } finally {
    await server.close();
  }
});
