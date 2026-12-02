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
    const {answerPool, browserSimilarity: score} = await server.ssrLoadModule('/src/browserVocabulary.ts');
    const unrelated = score('고분자', '마르텐사이트');
    for (const term of ['원자', '탄소', '수소']) {
      const similarity = score('고분자', term);
      assert(similarity > unrelated && similarity < 65, `${term} scored ${similarity}`);
      assert.equal(similarity, score(term, '고분자'));
    }
    assert.equal(score('고분자', '폴리머'), 100);
    assert.equal(score('고분자', '열가소성수지'), 79);
    assert.equal(score('시효', '석출'), 86);
    const dictionary = readFileSync(join(__dirname, 'vocabulary.txt'), 'utf8').split('\n')
      .filter(line => line && !line.startsWith('#')).map(line => line.split('|')[0]);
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
