import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
const corpus = JSON.parse(readFileSync(new URL('./lookup-corpus.json', import.meta.url), 'utf8'));
const forbidden = new Proxy({}, {get() { throw new Error('lyricLookup must not access the host'); }});
const plugin = vm.runInNewContext(source + '\nglobalThis.meloxPlugin', {fetch: forbidden}, {
  contextCodeGeneration: {strings:false, wasm:false},
});
async function items(title, artist) {
  return JSON.parse(JSON.stringify((await plugin.lyricLookup(title, artist, forbidden)).items));
}

test('lookup runs locally and preserves legacy quote, part, version and uploader precedence', async () => {
  const first = corpus[0];
  assert.deepEqual((await items(first.title, first.artist)).slice(0, 2),
    [{title:'单曲 Live'}, {title:'单曲 Live', artist:'UP'}]);
  const second = corpus[1];
  assert.deepEqual((await items(second.title, second.artist)).slice(0, 2),
    [{title:'My Song'}, {title:'My Song', artist:'Singer'}]);
  for (let index of [3,4,5]) {
    const row = corpus[index];
    assert.equal((await items(row.title, row.artist))[0].title,
      ({3:'アイデン貞貞メルトダウン',4:'まなざしは光',5:'刹那芳华'})[index]);
  }
});

test('same normalized title/artist is deduplicated without clipping the kept text', async () => {
  const row = corpus[6];
  assert.deepEqual(await items(row.title, row.artist),
    [{title:'A B'}, {title:'A B', artist:'  ＵＰ  '}]);
  for (const row of corpus.slice(7,10)) {
    const entries = await items(row.title,row.artist);
    assert.ok(entries.length > 0);
    assert.ok(entries.every(({title}) => !/[\uFE0F\u200D\u200B]/u.test(title)));
  }
});

test('wire-ineligible lists choose complete host fallback instead of silently truncating', async () => {
  for (const row of corpus.filter(row => row.decline)) {
    assert.deepEqual(await items(row.title, row.artist), []);
  }
  await assert.rejects(items('A'.repeat(1025), ''), {code:'INVALID_ARGUMENT'});
  await assert.rejects(items('title', 'A'.repeat(513)), {code:'INVALID_ARGUMENT'});
});
