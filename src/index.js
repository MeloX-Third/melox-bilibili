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
  async function request(host, path, query = '', authenticated = Boolean(host.account)) {
    const response = await host.http.request({ url: `${api}${path}${query ? '?' + query : ''}`, headers: { Referer: referer, Accept: 'application/json' }, ...(authenticated ? { credential: 'active' } : {}) });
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
  async function readAccount(host) {
    if (!host.account) return null;
    const result = await request(host, '/x/web-interface/nav');
    if (result.code === -101) return null;
    if (result.code !== 0 || !Number.isSafeInteger(result.data?.mid) || result.data.mid <= 0) fail('NETWORK_REQUEST_FAILED');
    const avatarUrl = permittedUrl(result.data.face, images);
    return { id: String(result.data.mid), displayName: String(result.data.uname || 'Bilibili').slice(0, 120),
      ...(avatarUrl ? { avatarUrl } : {}) };
  }
  const numeric = value => /^[1-9][0-9]{0,15}$/.test(String(value ?? ''));
  function folderSummary(id, item, { cover, count } = {}) {
    const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
    const artworkUrl = permittedUrl(item.cover, images) ?? permittedUrl(cover, images);
    const creatorName = text(item.upper?.name, 4096);
    const description = text(item.intro, 4096) || text(item.description, 4096);
    const trackCount = count ?? item.media_count;
    return {
      id, title: text(item.title, 1024) || text(item.name, 1024) || '收藏夹',
      ...(artworkUrl ? { artworkUrl } : {}),
      ...(creatorName ? { creatorName } : {}),
      ...(description ? { description } : {}),
      ...(Number.isInteger(trackCount) && trackCount >= 0 && trackCount <= 2147483647 ? { trackCount } : {}),
      isEditable: false,
    };
  }
  function folder(item) {
    const owner = item.mid || item.upper?.mid;
    if (!numeric(item.id) || (item.type === 21 && !numeric(owner))) return null;
    return folderSummary(item.type === 21 ? `season:${owner}:${item.id}` : String(item.id), item);
  }
  async function folderPage(query, page, pageSize, host) {
    const account = await readAccount(host);
    const empty = { items: [], page, pageSize, hasMore: false };
    if (!account) return empty;
    const created = await request(host, '/x/v3/fav/folder/created/list-all', queryString({ up_mid: account.id, type: 2 }));
    if (created.code !== 0) fail('NETWORK_REQUEST_FAILED');
    const files = Array.isArray(created.data?.list) ? [...created.data.list] : [];
    const collectedPageSize = 40;
    let complete = false;
    for (let pn = 1; pn <= 5; pn++) {
      const result = await request(host, '/x/v3/fav/folder/collected/list', queryString({ up_mid: account.id, pn, ps: collectedPageSize, platform: 'web' }));
      if (result.code !== 0) fail('NETWORK_REQUEST_FAILED');
      const rows = result.data?.list;
      if (!Array.isArray(rows)) fail('NETWORK_REQUEST_FAILED');
      files.push(...rows);
      if (!rows.length || result.data?.has_more === false ||
          (result.data?.has_more !== true && rows.length < collectedPageSize)) {
        complete = true;
        break;
      }
    }
    const unique = new Map();
    for (const file of files) {
      const mapped = folder(file);
      if (mapped && mapped.title.toLowerCase().includes(query.toLowerCase())) unique.set(mapped.id, mapped);
    }
    const offset = (page - 1) * pageSize;
    const end = offset + pageSize;
    if (!complete && end > unique.size) fail('UNSUPPORTED_OPERATION');
    return {
      ...empty, items: [...unique.values()].slice(offset, end),
      ...(complete ? { total: unique.size } : {}),
      hasMore: !complete || end < unique.size,
    };
  }

  async function readFolder(id, page, pageSize, host) {
    const season = /^season:([1-9][0-9]{0,15}):([1-9][0-9]{0,15})$/.exec(id);
    if (!season && !numeric(id)) fail('INVALID_ARGUMENT');
    const size = Math.min(pageSize, 5);
    const result = season
      ? await request(host, '/x/polymer/web-space/seasons_archives_list', queryString({ mid: season[1], season_id: season[2], page_num: page, page_size: size, sort_reverse: false }))
      : await request(host, '/x/v3/fav/resource/list', queryString({ media_id: id, pn: page, ps: size, platform: 'web' }));
    if (result.code === -101) fail('LOGIN_REQUIRED');
    if (result.code !== 0) fail('NETWORK_REQUEST_FAILED');
    const data = result.data ?? {};
    const records = season ? data.archives : data.medias;
    const metadata = season ? data.meta : data.info;
    const differentId = (actual, expected) => actual != null && (!numeric(actual) || String(actual) !== expected);
    if (season ? differentId(metadata?.season_id, season[2]) : differentId(metadata?.id, id)) fail('CONFLICT');
    const rows = records ?? (data.has_more === false ? [] : null);
    if (!Array.isArray(rows) || rows.length > size || (!rows.length && data.has_more === true)) fail('CONFLICT');
    const items = [];
    for (const row of rows) {
      if (!season && row.type != null && row.type !== 2) continue;
      const bvid = row.bvid || row.bv_id;
      if (!bvidPattern.test(bvid ?? '')) continue;
      const multiPart = Number.isSafeInteger(row.page) && row.page > 1;
      const detail = (multiPart || !(row.cid || row.ugc?.first_cid)) ? await view(host, bvid) : null;
      if (detail?.bvid != null && detail.bvid !== bvid) fail('CONFLICT');
      const parts = Array.isArray(detail?.pages) && detail.pages.length ? detail.pages : [
        { cid: detail?.cid || row.cid || row.ugc?.first_cid, duration: row.duration },
      ];
      if (multiPart && parts.length !== row.page) fail('CONFLICT');
      for (const part of parts) {
        const title = part.part && part.part !== row.title ? `${row.title ?? ''} - ${part.part}` : row.title;
        const item = track(bvid, part.cid, title, row.upper?.name || detail?.owner?.name, row.pic || row.cover, part.duration);
        if (!item) fail('CONFLICT');
        if (items.length === pageSize) fail('UNSUPPORTED_OPERATION');
        items.push(item);
      }
    }
    const total = season ? (data.page?.total ?? metadata?.total) : metadata?.media_count;
    const hasMore = typeof data.has_more === 'boolean' ? data.has_more
      : Number.isSafeInteger(total) ? page * size < total : rows.length >= size;
    return { summary: folderSummary(id, metadata ?? {}, { cover: rows[0]?.cover || rows[0]?.pic, count: total }),
      tracks: { items, page, pageSize, hasMore } };
  }

  const qualityOrder = {
    standard: [30216], high: [30232, 30216], lossless: [30251, 30280, 30232, 30216],
    hiResolution: [30251, 30280, 30232, 30216], master: [30251, 30280, 30232, 30216], immersive: [30250, 30280, 30232, 30216],
  };
  const tiers = { 30216: 'standard', 30232: 'high', 30280: 'high', 30251: 'lossless', 30250: 'immersive' };

  const qrTitle='哔哩哔哩扫码登录',qrCookie='SESSDATA',qrHeaders={Referer:'https://passport.bilibili.com/login'};
  const qrUrl=/^https:\/\/(?:passport|www)\.bilibili\.com\/[^\s\\]+$/;
  const qrEndpoint='https://passport.bilibili.com/x/passport-login/web/qrcode/';
  async function qrStart(host) {
    const root=await qrRequest(host,qrEndpoint+'generate');
    if(root.code!==0) fail('NETWORK_REQUEST_FAILED');
    return {url:root.data.url,key:root.data.qrcode_key};
  }
  async function qrPoll(host,state) {
    const result=await qrRequest(host,qrEndpoint+'poll?qrcode_key='+encodeURIComponent(state.key));
    if(result.rateLimited) return 'limited';
    if(result.code!==0) return 'error';
    return ({86101:'waiting',86090:'scanned',86038:'expired',0:'confirmed'})[result.data?.code];
  }
  // The challenge dies with the runtime. Only a user click can start or commit a login.
  async function qrState(host) {
    if (!host.auth?.pendingLogin) return null;
    const state=JSON.parse(await host.auth.pendingLogin() || 'null');
    return state && state.until>Date.now() && state.until<=Date.now()+300000 ? state : null;
  }
  async function qrPage(host) {
    const state=await qrState(host);
    const controls=[];
    const page={template:'connection',title:qrTitle,controls};
    if(!host.auth?.pendingLogin) {
      controls.push({type:'status',id:'upgrade',label:'扫码登录',value:'请更新宿主后再使用扫码登录'});
    } else if(!state) {
      controls.push({type:'button',id:'begin',label:host.account?'扫码添加另一个账号':'生成登录二维码'});
    } else {
      if(state.confirmed) controls.push({type:'button',id:'confirm',label:'保存并切换至已确认的插件账号'});
      else {
        controls.push({type:'qr',id:'scan',label:state.scanned?'请在手机上确认':'请使用官方客户端扫码',value:state.url});
        page.pollIntervalMs=3000;page.pollControl='poll';
      }
      controls.push({type:'button',id:'cancel',label:'取消本次登录'});
    }
    return page;
  }
  async function qrAction(control,host) {
    const auth=host.auth;
    if(!auth?.pendingLogin || !auth.loginReady) fail('UNSUPPORTED_OPERATION');
    if(control==='cancel') {await auth.clearJar();return {refresh:true};}
    if(control==='begin') {
      await auth.clearJar();
      const data=await qrStart(host);
      if(typeof data.key!=='string'||!data.key||data.key.length>1024||typeof data.url!=='string'||data.url.length>512||!qrUrl.test(data.url)) fail('PLUGIN_ERROR');
      await auth.setPendingLogin(JSON.stringify({...data,until:Date.now()+180000}));
      return {refresh:true};
    }
    const state=await qrState(host);
    if(!state) {await auth.clearJar();return {message:'二维码已过期',refresh:true};}
    if(control==='confirm' && state.confirmed && await auth.loginReady()) {
      await auth.commitSession({displayName:qrTitle,jarFields:{token:qrCookie}});
      return {message:'已添加插件账号',refresh:true};
    }
    if(control!=='poll'||state.confirmed) fail('INVALID_ARGUMENT');
    let result;
    try {result=await qrPoll(host,state);} catch (_) {result='error';}
    if(result==='waiting') return {refresh:false};
    if(result==='scanned'||result==='confirmed' && await auth.loginReady()) {
      if(result==='scanned'&&state.scanned) return {refresh:false};
      await auth.setPendingLogin(JSON.stringify({...state,scanned:true,confirmed:result==='confirmed'}));
      return {refresh:true};
    }
    await auth.clearJar();
    return {message:({expired:'二维码已过期',blocked:'请在官方客户端完成验证',limited:'请求受限，请稍后再试'})[result]||'登录未确认，请重新扫码',refresh:true};
  }
  async function qrRequest(host,url,body) {
    const result=await host.http.request({url,jar:'login',headers:{Accept:'application/json',...qrHeaders,
      ...(body?{'Content-Type':'application/x-www-form-urlencoded'}:{})},...(body?{method:'POST',body}:{})});
    if(result.status===429) return {rateLimited:true};
    if(result.status!==200) fail('NETWORK_REQUEST_FAILED');
    return JSON.parse(result.body);
  }
  globalThis.meloxPlugin = {
    async lyricLookup(raw, uploader) {
      if (typeof raw !== 'string' || raw.length > 1024 || typeof uploader !== 'string' || uploader.length > 512) {
        throw {code:'INVALID_ARGUMENT'};
      }
      // Follow the legacy ordered candidates; this hook cannot select media or call the host.
      const noise = /(?:官方(?:完整版)?|official(?:[ \t\n\r\f\v]+(?:music[ \t\n\r\f\v]+)?video)?|mv|4k|8k|hi-res|动态歌词|歌词版|完整版|高清|无损|杜比|纯享版|单曲循环)/giu;
      const versions = /\b(?:live|remix|dj|mix|acoustic|instrumental)\b|现场版?|重混|混音版?|电音版?|伴奏版?/gi;
      const kotlinSpace = /^[\u0009-\u000d\u001c-\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/u;
      const thinTrim = text => text.replace(/^[\u0009-\u000d\u001c-\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu, '');
      const collapse = value => value.replace(/[ \t\n\r\f\v]+/g, ' ');
      const identity = value => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      const normalized = collapse(thinTrim(raw.replace(/<\/?em[^>]*>/gi, '')).replace(/[|｜]/g, ' ')
        .replace(/[\uFE0F\u200D\u200B]/g, '').replace(noise, ' ')).replace(/^[ \-_·:：!！?？]+|[ \-_·:：!！?？]+$/g, '');
      if (kotlinSpace.test(normalized)) return {items:[]};
      const tags = [...new Set(normalized.match(versions) ?? [])];
      const retain = rawValue => {
        let value = collapse(rawValue.replace(/[【\[（(]([^】\]）)]+)[】\]）)]/g, (_, tag) => tag.match(versions) ? tag : ''))
          .replace(/^[ \-_·:：]+|[ \-_·:：]+$/g, '');
        if (kotlinSpace.test(value)) return value;
        for (const tag of tags) {
          if (!value.toLowerCase().includes(tag.toLowerCase())) value += ' ' + tag;
        }
        return thinTrim(value);
      };
      const items = [], seen = new Set();
      const add = (title, artist) => {
        if (kotlinSpace.test(title)) return;
        const key = JSON.stringify([identity(title), identity(artist ?? '')]);
        if (seen.has(key)) return;
        seen.add(key);
        items.push({title, ...(artist != null && !kotlinSpace.test(artist) ? {artist} : {})});
      };
      const quoted = [...normalized.matchAll(/《([^》]{1,100})》/gu), ...normalized.matchAll(/「([^」]{1,100})」/gu)];
      for (const match of quoted.reverse()) {
        const title = retain(match[1]);
        add(title);
        add(title, uploader);
      }
      for (const pattern of [/[ \t\n\r\f\v]*[/／\\][ \t\n\r\f\v]*/, /[ \t\n\r\f\v]+(?:feat\.?|ft\.?|with)[ \t\n\r\f\v]+/i]) {
        const parts = normalized.split(pattern).map(retain).filter(part => !kotlinSpace.test(part));
        if (parts.length > 1) {
          add(parts[0]);
          add(parts[0], parts.slice(1).join(' '));
        }
      }
      for (const separator of [' - ', ' – ', ' — ', '_', '－']) {
        const at = normalized.indexOf(separator);
        if (at < 0) continue;
        const left = retain(normalized.slice(0, at)), right = retain(normalized.slice(at + separator.length));
        if (!kotlinSpace.test(left) && !kotlinSpace.test(right)) {
          add(right);
          add(right, left);
          add(left, right);
        }
        break;
      }
      const title = retain(normalized.replace(/《[^》]+》|「[^」]+」/g, ' '));
      add(title);
      add(title, uploader);
      // An empty plugin result selects the original native candidate list, not a truncated copy.
      if (items.length > 24 || items.some(item => !identity(item.title) || [...item.title].length > 512 ||
        (item.artist != null && [...item.artist].length > 512))) return {items:[]};
      return {items};
    },
    async resolveDownload(item, quality, host) {
      if (item?.availability === 'previewOnly' || item?.availability === 'unavailable') return { type: 'unavailable' };
      const result = await globalThis.meloxPlugin.resolvePlayback(item, quality, host);
      if (result.type === 'preview') return { type: 'unavailable', reason: '试听片段不能作为完整曲目保存' };
      return result;
    },
    accountSummary: readAccount,
    async authenticationStatus(host) {
      const account = await readAccount(host);
      if (account) return { type: 'signedIn', account };
      return host.account ? { type: 'expired', accountId: host.account.id } : { type: 'signedOut' };
    },
    playlists: (page, size, host) => folderPage('', page, size, host),
    searchPlaylists: folderPage,
    userPlaylists: (page, size, host) => folderPage('', page, size, host),
    playlistDetail: readFolder,
    async savedAlbums() { fail('UNSUPPORTED_OPERATION'); },
    async followedArtists() { fail('UNSUPPORTED_OPERATION'); },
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
      if (result.data?.v_voucher) fail('VERIFICATION_REQUIRED');
      const results = result.data?.result;
      if (!Array.isArray(results)) {
        if (results == null && result.data?.numResults === 0) return empty;
        fail('NETWORK_REQUEST_FAILED');
      }
      const rows = results.slice(start, start + batchSize);
      const items = [];
      for (const row of rows) {
        if (!bvidPattern.test(row.bvid ?? '')) continue;
        let info = row;
        if (!row.cid) {
          // Search only needs the first part. The full video detail may exceed the broker limit.
          const pages = await request(host, '/x/player/pagelist', queryString({ bvid: row.bvid }));
          if (pages.code !== 0 || !Array.isArray(pages.data)) continue;
          info = pages.data.find(part => part?.page === 1);
        }
        if (!info) continue;
        const seconds = typeof info.duration === 'number' ? info.duration : String(info.duration ?? '').split(':').reduce((total, value) => total * 60 + Number(value), 0);
        const item = track(row.bvid, info.cid, row.title, row.author, row.pic, seconds);
        if (item) items.push(item);
      }
      if (rows.length && !items.length) fail('NETWORK_REQUEST_FAILED');
      const pages = result.data?.numPages;
      return { ...empty, items, hasMore: start + batchSize < results.length || (Number.isSafeInteger(pages) && apiPage < pages) };
    },
    async resolvePlayback(item, quality, host) {
      const original = identity(item.id);
      const target = item.bilibiliMediaTarget;
      const match = target == null ? original : identity(target.id);
      if (!original || !match || !Number.isSafeInteger(Number(match[2]))) return { type: 'unavailable' };
      const [, bvid, cid] = match;
      const targetDuration = target?.durationMs ?? (target == null ? item.durationMs : undefined);
      const result = await signedRequest(host, '/x/player/wbi/playurl', { bvid, cid, qn: 127, fnval: 4048, fnver: 0, fourk: 1 });
      if (result.code === -101 || result.code === -403) return { type: 'loginRequired' };
      if (result.code !== 0) return { type: 'unavailable' };
      const dash = result.data?.dash;
      const durationMs = Number(result.data?.timelength);
      const preview = item.availability === 'previewOnly' || Number(result.data?.is_preview) === 1 ||
        (durationMs > 0 && durationMs + 5000 < targetDuration);
      const tracks = [...(dash?.audio ?? []), ...(dash?.flac?.audio ? [dash.flac.audio] : []), ...(dash?.dolby?.audio ?? [])];
      for (const id of qualityOrder[quality] ?? qualityOrder.high) {
        const eligible = tracks.filter(entry => entry?.id === id).flatMap(audio => {
          const options = [audio.baseUrl ?? audio.base_url, ...(audio.backupUrl ?? audio.backup_url ?? [])];
          return options.map(option => permittedUrl(option, media)).filter(Boolean).map(url => ({audio,url}));
        });
        if (target?.preferOfficial === true) {
          const hosts = [...media];
          eligible.sort((left,right) => hosts.indexOf(left.url.split('/')[2].toLowerCase()) - hosts.indexOf(right.url.split('/')[2].toLowerCase()));
        }
        for (const {audio,url} of eligible) {
          if (url && preview) return { type: 'preview', url,
            ...(Number.isInteger(durationMs) && durationMs > 0 && durationMs <= 86400000 ? {durationMs} : {}) };
          const bitrate = Number(audio.bandwidth);
          if (url) return { type: 'playable', url, actualQuality: tiers[id],
            ...(Number.isSafeInteger(bitrate) && bitrate > 0 && bitrate <= 2147483647 ? {bitrate} : {}), headers: { Referer: `${referer}video/${bvid}` }, format: 'audio/mp4' };
        }
      }
      return { type: 'unavailable' };
    },
    async uiPage({ scope, index, entry }, host) {
      if(entry==='login') return qrPage(host);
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
    async uiAction(req,host) { return req?.entry==='login'?qrAction(req.control,host):{refresh:false}; },
  };
})();
