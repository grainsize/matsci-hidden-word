const {readFileSync, writeFileSync} = require('node:fs');
const {join} = require('node:path');
const {createRequire} = require('node:module');

const root = join(__dirname, '..');
const core = readFileSync(join(root, 'functions/vocabulary.txt'), 'utf8').split(/\r?\n/u)
  .filter(line => line.trim() && !line.startsWith('#'))
  .map(line => {
    const [name, english, , definition] = line.split('|');
    return [name, english, definition];
  });
const supplement = require('../functions/dictionary-supplement.json')
  .map(([name, , , definition]) => [name, '', definition]);
const foundations = require('../src/similarity-foundations.json');
const normalize = name => name.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const terms = [...new Map([...foundations, ...supplement, ...core]
  .map(term => [normalize(term[0]), term])).entries()];

async function build() {
  const requireFunctions = createRequire(join(root, 'functions/package.json'));
  const {pipeline, env} = requireFunctions('@huggingface/transformers');
  env.localModelPath = process.env.EMBEDDING_CACHE_DIR || '/tmp/matsci-model';
  env.cacheDir = env.localModelPath;
  const embed = await pipeline('feature-extraction', 'Xenova/multilingual-e5-small', {
    revision: '761b726dd34fb83930e26aab4e9ac3899aa1fa78', dtype: 'q8', device: 'cpu'
  });
  const rows = [];
  for (let start = 0; start < terms.length; start += 16) {
    const batch = terms.slice(start, start + 16);
    const tensor = await embed(batch.map(([, [name, english, definition]]) =>
      `query: ${name} ${english} — ${definition}`), {pooling: 'mean', normalize: true});
    for (const [index, [key]] of batch.entries()) {
      const vector = tensor.data.slice(index * 384, (index + 1) * 384);
      const scale = Math.max(...Array.from(vector, Math.abs)) / 127;
      rows.push([key, Buffer.from(Array.from(vector, value => Math.round(value / scale) & 255)).toString('base64')]);
    }
  }
  writeFileSync(join(root, 'src/browser-vectors.json'), JSON.stringify(rows) + '\n');
  await embed.dispose();
  console.log(`Wrote ${rows.length} term vectors`);
}

build().catch(error => { console.error(error); process.exitCode = 1; });
