/* SPDX-License-Identifier: GPL-3.0-only */
(() => {
  const api = 'https://api.bilibili.com';
  const referer = 'https://www.bilibili.com/';
  const images = new Set(['i0.hdslb.com', 'i1.hdslb.com', 'i2.hdslb.com']);
  const media = new Set(['upos-sz-mirrorali.bilivideo.com', 'upos-sz-mirrorcos.bilivideo.com', 'upos-sz-mirrorhw.bilivideo.com', 'upos-sz-mirror08c.bilivideo.com']);
  const mixin = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13];
  const shifts = [[7,12,17,22], [5,9,14,20], [4,11,16,23], [6,10,15,21]];
  const constants = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));
  const bvidPattern = /^BV[A-Za-z0-9]{10}$/;
  const fail = code => { throw { code }; };

  // WBI hashes an ASCII percent-encoded query followed by the public mixin key.
  function md5Ascii(input) {
    const length = input.length;
    const words = new Uint32Array(Math.ceil((length + 9) / 64) * 16);
    for (let i = 0; i < length; i++) words[i >>> 2] |= input.charCodeAt(i) << ((i % 4) * 8);
    words[length >>> 2] |= 128 << ((length % 4) * 8);
    words[words.length - 2] = length * 8;
    let state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
    for (let offset = 0; offset < words.length; offset += 16) {
      let [a, b, c, d] = state;
      for (let i = 0; i < 64; i++) {
        const round = i >>> 4;
        let value, index;
        switch (round) {
          case 0: value = (b & c) | (~b & d); index = i; break;
          case 1: value = (d & b) | (~d & c); index = (5 * i + 1) % 16; break;
          case 2: value = b ^ c ^ d; index = (3 * i + 5) % 16; break;
          default: value = c ^ (b | ~d); index = (7 * i) % 16;
        }
        const sum = (a + value + constants[i] + words[offset + index]) | 0;
        const shift = shifts[round][i % 4];
        [a, b, c, d] = [d, (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0, b, c];
      }
      state = state.map((value, i) => (value + [a, b, c, d][i]) | 0);
    }
    return state.map(value => [0, 8, 16, 24].map(shift => ((value >>> shift) & 255).toString(16).padStart(2, '0')).join('')).join('');
  }
  const encode = value => encodeURIComponent(value).replace(/[!'()~]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%20/g, '+');
  const queryString = params => Object.keys(params).sort().map(key => `${encode(key)}=${encode(String(params[key]))}`).join('&');
  async function request(host, path, query = '') {
    const response = await host.http.request({ url: `${api}${path}${query ? '?' + query : ''}`, headers: { Referer: referer, Accept: 'application/json' } });
    if (response.status === 429) fail('RATE_LIMITED');
    if (response.status < 200 || response.status >= 300) fail('NETWORK_REQUEST_FAILED');
    return JSON.parse(response.body);
  }
  async function signedRequest(host, path, params) {
    const nav = await request(host, '/x/web-interface/nav');
    const keys = nav.data?.wbi_img;
    const stem = url => typeof url === 'string' ? (/\/([a-f0-9]{32})\.[a-z]+$/i.exec(url)?.[1] ?? '') : '';
    const source = stem(keys?.img_url) + stem(keys?.sub_url);
    if (source.length !== 64) fail('NETWORK_REQUEST_FAILED');
    const key = mixin.map(i => source[i]).join('');
    const sanitized = Object.fromEntries(Object.entries(params).map(([name, value]) => [name, String(value).replace(/[!'()*]/g, '')]));
    const query = queryString({ ...sanitized, web_location: '1550101', wts: Math.floor(Date.now() / 1000) });
    return request(host, path, `${query}&w_rid=${md5Ascii(query + key)}`);
  }
  function permittedUrl(raw, hosts) {
    if (typeof raw !== 'string') return undefined;
    const url = raw.replace(/^\/\//, 'https://').replace(/^http:\/\//, 'https://');
    const match = /^https:\/\/([a-z0-9.-]+)\/[^\s\\#]+$/i.exec(url);
    return match && hosts.has(match[1].toLowerCase()) && url.length <= 4096 ? url : undefined;
  }
  function track(bvid, cid, title, artist, picture, seconds) {
    if (!bvidPattern.test(bvid) || !Number.isSafeInteger(cid) || cid <= 0) return null;
    const artworkUrl = permittedUrl(picture, images);
    return {
      id: `${bvid}:${cid}`,
      title: (String(title ?? '').replace(/<\/?em\b[^>]*>/gi, '').trim() || 'Bilibili 视频').slice(0, 1024),
      artists: [{ name: (String(artist ?? '').trim() || '未知 UP 主').slice(0, 512) }],
      ...(artworkUrl ? { artworkUrl } : {}),
      ...(Number.isFinite(seconds) && seconds > 0 && seconds <= 86400 ? { durationMs: Math.round(seconds * 1000) } : {}),
    };
  }
  const identity = id => /^((?:BV)[A-Za-z0-9]{10}):([1-9][0-9]{0,15})$/.exec(id ?? '');
  async function view(host, bvid) {
    const result = await request(host, '/x/web-interface/view', queryString({ bvid }));
    if (result.code !== 0 || !result.data) fail('NOT_FOUND');
    return result.data;
  }
  const qualityOrder = {
    standard: [30216], high: [30232, 30216], lossless: [30280, 30232, 30216],
    hiResolution: [30280, 30232, 30216], master: [30280, 30232, 30216], immersive: [30250, 30280, 30232, 30216],
  };
  const tiers = { 30216: 'standard', 30232: 'high', 30280: 'lossless', 30250: 'immersive' };

  globalThis.meloxPlugin = {
    async search(keyword, page, pageSize, host) {
      const empty = { items: [], page, pageSize, hasMore: false };
      if (!keyword.trim()) return empty;
      const apiPageSize = 20;
      const batchSize = [5, 4, 2, 1].find(size => size <= pageSize);
      const offset = (page - 1) * batchSize;
      const apiPage = Math.floor(offset / apiPageSize) + 1;
      const start = offset % apiPageSize;
      const result = await signedRequest(host, '/x/web-interface/wbi/search/type', { keyword, search_type: 'video', page: apiPage, page_size: apiPageSize });
      if (result.code === -101 || result.code === -403) fail('LOGIN_REQUIRED');
      if (result.code !== 0) fail('NETWORK_REQUEST_FAILED');
      const results = Array.isArray(result.data?.result) ? result.data.result : [];
      const rows = results.slice(start, start + batchSize);
      const items = [];
      for (const row of rows) {
        if (!bvidPattern.test(row.bvid ?? '')) continue;
        const info = row.cid ? row : await view(host, row.bvid).catch(() => null);
        if (!info) continue;
        const seconds = typeof info.duration === 'number' ? info.duration : String(info.duration ?? '').split(':').reduce((total, value) => total * 60 + Number(value), 0);
        const item = track(row.bvid, info.cid, row.title, row.author, row.pic, seconds);
        if (item) items.push(item);
      }
      const pages = result.data?.numPages;
      return { ...empty, items, hasMore: start + batchSize < results.length || (Number.isSafeInteger(pages) && apiPage < pages) };
    },
    async resolvePlayback(item, quality, host) {
      const match = identity(item.id);
      if (!match || !Number.isSafeInteger(Number(match[2]))) return { type: 'unavailable' };
      const [, bvid, cid] = match;
      const result = await signedRequest(host, '/x/player/wbi/playurl', { bvid, cid, qn: 127, fnval: 4048, fnver: 0, fourk: 1 });
      if (result.code === -101 || result.code === -403) return { type: 'loginRequired' };
      if (result.code !== 0) return { type: 'unavailable' };
      const dash = result.data?.dash;
      const tracks = [...(dash?.audio ?? []), ...(dash?.flac?.audio ? [dash.flac.audio] : []), ...(dash?.dolby?.audio ?? [])];
      for (const id of qualityOrder[quality] ?? qualityOrder.high) {
        for (const audio of tracks.filter(entry => entry?.id === id)) {
          const options = [audio.baseUrl ?? audio.base_url, ...(audio.backupUrl ?? audio.backup_url ?? [])];
          const url = options.map(option => permittedUrl(option, media)).find(Boolean);
          if (url) return { type: 'playable', url, actualQuality: tiers[id], headers: { Referer: `${referer}video/${bvid}` }, format: 'audio/mp4' };
        }
      }
      return { type: 'unavailable' };
    },
    async uiPage({ scope, index }, host) {
      const match = identity(scope?.id);
      if (!match) return { title: '视频分 P', template: 'collection', controls: [], tracks: [] };
      const [, bvid] = match;
      const info = await view(host, bvid);
      const parts = Array.isArray(info.pages) ? info.pages : [];
      const start = (index - 1) * 30;
      return {
        title: '视频分 P', template: 'collection', controls: [], hasMore: index * 30 < parts.length,
        tracks: parts.slice(start, start + 30).map(part => track(bvid, part.cid, part.part || info.title, info.owner?.name, info.pic, part.duration)).filter(Boolean),
      };
    },
    async uiAction() { return { refresh: false }; },
  };
})();
