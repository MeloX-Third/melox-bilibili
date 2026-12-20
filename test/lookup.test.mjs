import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
const plugin=vm.runInNewContext(readFileSync(new URL('../src/index.js',import.meta.url),'utf8')+'\nglobalThis.meloxPlugin');
test('part title, version, artist and query order remain distinct without issuing any requests',async()=>{
  const quoted=await plugin.lyricLookup('【官方 MV】动画《主题曲》 - 「单曲」 Live','UP');
  assert.equal(quoted.items[0].title,'单曲 Live');
  assert.equal(quoted.items[1].artist,'UP');
  const slash=await plugin.lyricLookup('My Song / Singer','UP');
  assert.equal(slash.items[0].title,'My Song');assert.equal(slash.items[1].artist,'Singer');
});
