import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const sandbox = vm.createContext({});
vm.runInContext(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'), sandbox);
const plugin = sandbox.meloxPlugin;
const bvid = 'BV1234567890';
const source = '0123456789abcdef'.repeat(4);
const mixin = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13];
const host = handler => ({ http: { async request({ url }) {
  const address = new URL(url);
  assert.equal(address.hostname, 'api.bilibili.com');
  if (address.pathname.endsWith('/nav')) {
    return { status: 200, body: JSON.stringify({ code: -101, data: { wbi_img: {
      img_url: `https://i0.hdslb.com/${source.slice(0, 32)}.png`, sub_url: `https://i0.hdslb.com/${source.slice(32)}.png`,
    } } }) };
  }
  if (address.pathname.includes('/wbi/')) {
    const [unsigned, signature] = address.search.slice(1).split('&w_rid=');
    assert.equal(signature, createHash('md5').update(unsigned + mixin.map(index => source[index]).join('')).digest('hex'));
  }
  return { status: 200, body: JSON.stringify(await handler(address)) };
} } });

test('guest search signs requests and preserves every upstream result across pages', async () => {
  const mock = host(url => {
    const page = Number(url.searchParams.get('page'));
    return { code: 0, data: { numPages: 2, result: Array.from({ length: 20 }, (_, i) => ({
      bvid, cid: (page - 1) * 20 + i + 1, title: '<em>名称</em>', duration: '2:00',
    })) } };
  });
  const ids = [];
  for (let page = 1; page <= 8; page++) {
    const result = await plugin.search('名称 🐈', page, 25, mock);
    assert.equal(result.hasMore, page < 8);
    ids.push(...result.items.map(item => item.id));
  }
  assert.deepEqual(ids, Array.from({ length: 40 }, (_, i) => `${bvid}:${i + 1}`));
});

test('playback chooses a permitted audio representation for the selected CID', async () => {
  const result = await plugin.resolvePlayback({ id: `${bvid}:42` }, 'high', host(url => {
    assert.equal(url.searchParams.get('cid'), '42');
    return { code: 0, data: { dash: { audio: [{ id: 30232, baseUrl: 'https://example.org/invalid', backupUrl: ['https://upos-sz-mirrorali.bilivideo.com/audio.m4s'] }] } } };
  }));
  assert.equal(result.type, 'playable');
  assert.equal(result.actualQuality, 'high');
  assert.equal(result.url, 'https://upos-sz-mirrorali.bilivideo.com/audio.m4s');
});

test('the parts page uses stable video and part identities', async () => {
  const page = await plugin.uiPage({ scope: { type: 'track', id: `${bvid}:4` }, index: 1 }, host(() => ({
    code: 0, data: { pages: [{ cid: 4, part: '第一段', duration: 60 }, { cid: 5, part: '第二段', duration: 90 }] },
  })));
  assert.deepEqual(Array.from(page.tracks, track => track.id), [`${bvid}:4`, `${bvid}:5`]);
});

test('account folders use an opaque credential and paginate owned and collected entries', async () => {
  const client = {
    account: { id: 'local-account' },
    http: { async request({ url, credential, headers }) {
      const address = new URL(url);
      assert.equal(address.origin, 'https://api.bilibili.com');
      assert.equal(credential, 'active');
      assert.equal(headers.Cookie, undefined);
      const data = address.pathname.endsWith('/nav') ? { mid: 42, uname: 'Listener' }
        : address.pathname.endsWith('/list-all') ? { list: [{ id: 7, title: 'Owned' }] }
        : { list: [{ id: 8, type: 21, mid: 9, title: 'Collected' }], has_more: false };
      return { status: 200, body: JSON.stringify({ code: 0, data }) };
    } },
  };
  assert.equal((await plugin.authenticationStatus(client)).type, 'signedIn');
  const first = await plugin.userPlaylists(1, 1, client);
  const second = await plugin.userPlaylists(2, 1, client);
  assert.equal(first.items[0].id, '7');
  assert.equal(first.hasMore, true);
  assert.equal(second.items[0].id, 'season:9:8');
  assert.equal(second.hasMore, false);
});


test('folder details preserve read-only collection metadata and the cover fallback', async () => {
  const detail = await plugin.playlistDetail('7', 1, 5, host(url => {
    assert.equal(url.searchParams.get('media_id'), '7');
    return { code: 0, data: {
      info: { title: 'Favorites', intro: 'Album notes', upper: { name: 'Listener' }, media_count: 7 },
      medias: [{ bvid, cid: 42, title: 'Track', cover: '//i0.hdslb.com/cover.jpg' }],
    } };
  }));
  assert.equal(detail.summary.id, '7');
  assert.equal(detail.summary.creatorName, 'Listener');
  assert.equal(detail.summary.description, 'Album notes');
  assert.equal(detail.summary.artworkUrl, 'https://i0.hdslb.com/cover.jpg');
  assert.equal(detail.summary.trackCount, 7);
  assert.equal(detail.summary.isEditable, false);
  assert.equal(detail.tracks.hasMore, true);
  assert.equal(detail.tracks.items[0].id, `${bvid}:42`);
});


test('folder list preserves the legacy window and does not report an incomplete total', async () => {
  const requests = [];
  const client = { account: { id: 'local-account' }, http: { async request({ url }) {
    const address = new URL(url);
    const page = Number(address.searchParams.get('pn'));
    if (page) requests.push([page, Number(address.searchParams.get('ps'))]);
    const data = address.pathname.endsWith('/nav') ? { mid: 42 }
      : page ? { list: Array.from({ length: 40 }, (_, i) => ({ id: (page - 1) * 40 + i + 1 })), has_more: true }
      : { list: [] };
    return { status: 200, body: JSON.stringify({ code: 0, data }) };
  } } };
  const result = await plugin.userPlaylists(4, 50, client);
  assert.deepEqual(requests, [[1, 40], [2, 40], [3, 40], [4, 40], [5, 40]]);
  assert.equal(result.items[0].id, '151');
  assert.equal(result.items[49].id, '200');
  assert.equal(result.total, undefined);
  assert.equal(result.hasMore, true);
  await assert.rejects(plugin.userPlaylists(5, 50, client), { code: 'UNSUPPORTED_OPERATION' });
});


test('a multipart favorite cannot hide later videos on the same page', async () => {
  const second = 'BVabcdefghij';
  const read = partCount => plugin.playlistDetail('7', 2, 5, host(url => {
    if (url.pathname.endsWith('/view')) {
      assert.equal(url.searchParams.get('bvid'), bvid);
      return { code: 0, data: { pages: Array.from({ length: partCount }, (_, i) => ({ cid: i + 1 })) } };
    }
    assert.equal(url.searchParams.get('pn'), '2');
    assert.equal(url.searchParams.get('ps'), '5');
    return { code: 0, data: { has_more: false, medias: [
      { bvid, page: partCount }, { bvid: second, cid: 42 },
      { bvid: 'BV0123456789', cid: 77, type: 12 },
    ] } };
  }));
  const detail = await read(4);
  assert.deepEqual(Array.from(detail.tracks.items, track => track.id),
    [`${bvid}:1`, `${bvid}:2`, `${bvid}:3`, `${bvid}:4`, `${second}:42`]);
  assert.equal(detail.tracks.hasMore, false);
  // The next upstream page advances by video, not by part. Returning a clipped
  // list as terminal would silently lose the remaining four parts.
  await assert.rejects(read(8), { code: 'UNSUPPORTED_OPERATION' });
});


test('a full legacy folder window reports overflow instead of returning partial parts', async () => {
  const client = host(url => url.pathname.endsWith('/view')
    ? { code: 0, data: { pages: Array.from({ length: 101 }, (_, i) => ({ cid: i + 1 })) } }
    : { code: 0, data: { medias: [{ bvid, page: 101 }] } });
  await assert.rejects(plugin.playlistDetail('7', 1, 100, client), { code: 'UNSUPPORTED_OPERATION' });
});

test('account summary includes only an avatar on the declared image domains', async () => {
  for (const face of ['http://i0.hdslb.com/user.png', 'https://unlisted.example/avatar.png']) {
    const client = {account:{id:'local-account'}, http:{async request() {
      return {status:200,body:JSON.stringify({code:0,data:{mid:42,uname:'Listener',face}})};
    }}};
    const account = await plugin.accountSummary(client);
    assert.equal(account.id, '42');
    assert.equal(account.avatarUrl, face.includes('hdslb') ? 'https://i0.hdslb.com/user.png' : undefined);
  }
});

test('a pinned replacement uses its own duration and only reorders supplied same-quality CDN addresses', async () => {
  const replacement = 'BVabcdefghij';
  const cdn = 'https://upos-sz-mirrorali.bilivideo.com/provided.m4s?deadline=1900000000&value=original';
  const first = 'https://upos-sz-mirrorcos.bilivideo.com/first.m4s';
  const mock = host(url => {
    assert.equal(url.searchParams.get('bvid'), replacement);
    assert.equal(url.searchParams.get('cid'), '24');
    return {code:0,data:{timelength:230000,dash:{audio:[{id:30232,baseUrl:first,backupUrl:[cdn]},
      {id:30216,baseUrl:'https://upos-sz-mirrorali.bilivideo.com/lower.m4s'}]}}};
  });
  const target = {id:`${replacement}:24`,durationMs:231000,preferOfficial:true};
  const original = {id:`${bvid}:12`,durationMs:900000,bilibiliMediaTarget:target};
  const result = await plugin.resolvePlayback(original,'high',mock);
  assert.equal(result.type,'playable');
  assert.equal(result.url,cdn);
  assert.equal(result.actualQuality,'high');
  assert.equal(original.id,`${bvid}:12`);
  assert.equal((await plugin.resolvePlayback({...original,bilibiliMediaTarget:{...target,preferOfficial:false}},'high',mock)).url,first);
});


test('folder detail preserves video parts or rejects the window as a whole', async () => {
  const client = host(url => url.pathname.endsWith('/view')
    ? { code: 0, data: { bvid, pages: [{ cid: 41 }, { cid: 42 }] } }
    : { code: 0, data: { info: { id: 7, media_count: 1 }, medias: [{ bvid, page: 2 }] } });
  const value = await plugin.playlistDetail('7', 1, 5, client);
  assert.deepEqual(Array.from(value.tracks.items, row => row.id), [`${bvid}:41`, `${bvid}:42`]);
  assert.equal(value.summary.trackCount, 1);
  assert.equal(value.tracks.total, undefined);
  await assert.rejects(plugin.playlistDetail('7', 1, 1, client), { code: 'UNSUPPORTED_OPERATION' });
  const incomplete = host(url => url.pathname.endsWith('/view')
    ? { code: 0, data: { bvid, pages: [{ cid: 41 }] } }
    : { code: 0, data: { medias: [{ bvid, page: 2, cid: 41 }] } });
  await assert.rejects(plugin.playlistDetail('7', 1, 5, incomplete), { code: 'CONFLICT' });
  const other = host(() => ({ code: 0, data: { info: { id: 8 }, medias: [] } }));
  await assert.rejects(plugin.playlistDetail('7', 1, 5, other), { code: 'CONFLICT' });
});

test('guest search reads the first part without downloading full video detail', async () => {
  const page = await plugin.search('video', 1, 1, host(url => {
    if (url.pathname.includes('/wbi/')) return {code:0, data:{result:[{bvid, title:'Guest'}]}};
    assert.equal(url.pathname, '/x/player/pagelist');
    assert.equal(url.searchParams.get('bvid'), bvid);
    return {code:0, data:[{page:2,cid:111},{page:1,cid:222,duration:90}]};
  }));
  assert.equal(page.items[0].id, bvid + ':222');
  assert.equal(page.items[0].durationMs, 90000);
});

test('an incomplete search envelope must not look like an empty result page', async () => {
  await assert.rejects(plugin.search('video', 1, 1, host(() => ({code:0, data:{}}))), {code:'NETWORK_REQUEST_FAILED'});
  const empty = await plugin.search('video', 1, 1, host(() => ({code:0, data:{numResults:0}})));
  assert.equal(empty.items.length, 0);
});

test('a verification challenge is neither a network failure nor an empty page', async () => {
  const mock = host(() => ({code:0, data:{v_voucher:'fixture'}}));
  await assert.rejects(plugin.search('video', 1, 5, mock), {code:'VERIFICATION_REQUIRED'});
});
