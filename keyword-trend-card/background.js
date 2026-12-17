// 키워드 트렌드 카드 - background service worker
// 우클릭 메뉴 "트렌드 보기"를 누르면 구글 트렌드(비공식)와 네이버 검색광고 API(공식)를 조회한다.

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 트렌드는 주 단위 데이터라 하루 캐시면 충분하다
const CACHE_MAX = 300;
// 429를 받으면 쿠키를 새로 받고 한 번 재시도한다. 그래도 막히면 2분부터 시작해 연속으로 막힐 때마다 두 배로 쉰다(최대 16분).
const GOOGLE_COOLDOWN_BASE_MIN = 2;
const GOOGLE_COOLDOWN_MAX_MIN = 16;
const GOOGLE_GAP_MS = 1200; // 구글 요청 사이 간격
const MENU_ID = 'kw-trend';

const enc = (s) => new TextEncoder().encode(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stripXssi = (t) => JSON.parse(t.replace(/^\)\]\}',?\s*/, ''));

class RateLimit extends Error {
  constructor(until) { super('RATE_LIMIT'); this.until = until; }
}

// ---------- 우클릭 메뉴 ----------
chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_ID, title: "트렌드 보기: '%s'", contexts: ['selection'] });
  });
  // 처음 설치하면 네이버 키 등록 안내 페이지를 연다.
  if (details.reason === 'install') chrome.runtime.openOptionsPage();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab?.id) return;
  const keyword = (info.selectionText || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!keyword) return;
  const target = { frameId: info.frameId ?? 0 };
  const msg = { type: 'show', keyword };
  try {
    await chrome.tabs.sendMessage(tab.id, msg, target);
  } catch {
    // 확장 설치 전에 열린 탭이면 content script가 없다. 지금 주입하고 다시 보낸다.
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [target.frameId] }, files: ['content.js'] });
      await chrome.tabs.sendMessage(tab.id, msg, target);
    } catch {
      // 주입이 막힌 페이지(chrome://, 웹스토어 등)는 구글 트렌드 탭을 연다.
      chrome.tabs.create({ url: `https://trends.google.co.kr/explore?geo=KR&q=${encodeURIComponent(keyword)}`, index: tab.index + 1, openerTabId: tab.id });
    }
  }
});

// ---------- Google Trends ----------
let googleChain = Promise.resolve(); // 구글 요청은 한 줄로 세워서 보낸다

async function googleFetch(url, force) {
  const { googleCooldownUntil = 0 } = await chrome.storage.local.get('googleCooldownUntil');
  if (!force && Date.now() < googleCooldownUntil) throw new RateLimit(googleCooldownUntil);
  let r = await fetch(url, { credentials: 'include' });
  if (r.status === 429) {
    // 구글 트렌드 첫 화면을 한 번 열어 쿠키를 갱신하고 잠깐 쉰 뒤 한 번만 다시 시도한다.
    await fetch('https://trends.google.com/trends/?geo=KR', { credentials: 'include' }).catch(() => {});
    await sleep(3000);
    r = await fetch(url, { credentials: 'include' });
  }
  if (r.status === 429) {
    const { googleCooldownLevel = 0 } = await chrome.storage.local.get('googleCooldownLevel');
    const mins = Math.min(GOOGLE_COOLDOWN_BASE_MIN * 2 ** googleCooldownLevel, GOOGLE_COOLDOWN_MAX_MIN);
    const until = Date.now() + mins * 60000;
    await chrome.storage.local.set({ googleCooldownUntil: until, googleCooldownLevel: googleCooldownLevel + 1 });
    throw new RateLimit(until);
  }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const { googleCooldownLevel = 0 } = await chrome.storage.local.get('googleCooldownLevel');
  if (googleCooldownLevel) await chrome.storage.local.set({ googleCooldownLevel: 0 });
  return stripXssi(await r.text());
}

async function googleSeriesRaw(keyword, property, force) {
  const req = { comparisonItem: [{ keyword, geo: 'KR', time: 'today 12-m' }], category: 0, property };
  const base = 'https://trends.google.com/trends/api';
  const ex = await googleFetch(`${base}/explore?hl=ko&tz=-540&req=${encodeURIComponent(JSON.stringify(req))}`, force);
  const w = (ex.widgets || []).find((x) => x.id === 'TIMESERIES');
  if (!w) throw new Error('NO_WIDGET');
  await sleep(400);
  const data = await googleFetch(`${base}/widgetdata/multiline?hl=ko&tz=-540&req=${encodeURIComponent(JSON.stringify(w.request))}&token=${w.token}`, force);
  // isPartial = 아직 집계 중인 이번 주. 그래프 끝을 꺾어 증감률을 왜곡하므로 뺀다.
  const points = (data.default?.timelineData || []).filter((p) => !p.isPartial).map((p) => ({
    label: p.formattedAxisTime,
    value: p.value?.[0] ?? 0,
  }));
  return summarize(points);
}

function googleSeries(keyword, property, force) {
  const run = googleChain.then(() => googleSeriesRaw(keyword, property, force));
  googleChain = run.catch(() => {}).then(() => sleep(GOOGLE_GAP_MS));
  return run;
}

function summarize(points) {
  const vals = points.map((p) => p.value);
  if (!vals.length || vals.every((v) => v === 0)) return { points, empty: true };
  const avg = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  const recent = avg(vals.slice(-4));
  const prev = avg(vals.slice(-16, -4));
  const change = prev > 0 ? Math.round(((recent - prev) / prev) * 100) : null;
  let peakIdx = 0;
  vals.forEach((v, i) => { if (v > vals[peakIdx]) peakIdx = i; });
  return { points, empty: false, recent: Math.round(recent), change, peak: points[peakIdx].label };
}

// ---------- Naver 검색광고 API ----------
async function naverSign(ts, method, uri, secret) {
  const key = await crypto.subtle.importKey('raw', enc(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc(`${ts}.${method}.${uri}`));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

const toNum = (v) => (typeof v === 'number' ? v : 5); // "< 10" 은 5로 취급

async function naverConfig() {
  // 키는 사용자가 설정 페이지에서 등록한 값만 쓴다. 이 브라우저 안에만 저장된다.
  const { naver = {} } = await chrome.storage.local.get('naver');
  return naver;
}

async function naverVolume(keyword, override) {
  const cfg = override || (await naverConfig());
  if (!cfg.customerId || !cfg.accessLicense || !cfg.secretKey) return { noKey: true };
  const hint = keyword.replace(/\s+/g, '');
  const list = await naverQuery(hint, cfg);
  const norm = (x) => x.replace(/\s+/g, '').toUpperCase();
  const byVolume = (a, b) => b.total - a.total;
  const main = list.find((k) => norm(k.keyword) === norm(hint)) || null;
  let related = list.filter((k) => k !== main).sort(byVolume).slice(0, 5);
  let relSource = 'naver';
  if (!related.length) {
    // '부산', '서울' 같은 넓은 단어는 검색광고 API가 연관 키워드를 주지 않는다.
    // 이때는 네이버 자동완성 후보를 받아서 그 후보들의 검색량을 다시 조회한다.
    const sug = await naverSuggest(keyword).catch(() => []);
    const cands = [...new Set(sug.map((x) => x.replace(/\s+/g, '')))].filter((x) => x && norm(x) !== norm(hint)).slice(0, 5);
    if (cands.length) {
      const want = new Set(cands.map(norm));
      const list2 = await naverQuery(cands.join(','), cfg).catch(() => []);
      related = list2.filter((k) => want.has(norm(k.keyword))).sort(byVolume).slice(0, 5);
      relSource = 'autocomplete';
    }
  }
  return { main, related, relSource };
}

async function naverQuery(hintKeywords, cfg) {
  const uri = '/keywordstool';
  const ts = String(Date.now());
  const sig = await naverSign(ts, 'GET', uri, cfg.secretKey);
  const r = await fetch(`https://api.searchad.naver.com${uri}?hintKeywords=${encodeURIComponent(hintKeywords)}&showDetail=1`, {
    headers: { 'X-Timestamp': ts, 'X-API-KEY': cfg.accessLicense, 'X-Customer': String(cfg.customerId), 'X-Signature': sig },
  });
  if (r.status === 401 || r.status === 403) throw new Error('AUTH');
  if (r.status === 429) throw new Error('NAVER_LIMIT');
  if (r.status === 400) return []; // 특수문자 등 네이버가 받지 않는 키워드
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  return (j.keywordList || []).map((k) => ({
    keyword: k.relKeyword,
    pc: k.monthlyPcQcCnt,
    mobile: k.monthlyMobileQcCnt,
    total: toNum(k.monthlyPcQcCnt) + toNum(k.monthlyMobileQcCnt),
    comp: k.compIdx,
  }));
}

async function naverSuggest(q) {
  const u = `https://ac.search.naver.com/nx/ac?q=${encodeURIComponent(q)}&con=0&frm=nv&ans=2&r_format=json&r_enc=UTF-8&r_unicode=0&t_koreng=1&run=2&rev=4&q_enc=UTF-8&st=100`;
  const r = await fetch(u);
  if (!r.ok) return [];
  const j = await r.json();
  return (j.items?.[0] || []).map((x) => x[0]).filter(Boolean);
}

// ---------- 캐시 ----------
async function cacheGet(key) {
  const { cache = {} } = await chrome.storage.local.get('cache');
  const hit = cache[key];
  return hit && Date.now() - hit.at < CACHE_TTL_MS ? hit : null;
}
async function cachePut(key, part, data) {
  const { cache = {} } = await chrome.storage.local.get('cache');
  const cur = cache[key] && Date.now() - cache[key].at < CACHE_TTL_MS ? cache[key] : { at: Date.now() };
  cur[part] = data;
  cache[key] = cur;
  const keys = Object.keys(cache).sort((a, b) => cache[a].at - cache[b].at);
  while (keys.length > CACHE_MAX) delete cache[keys.shift()];
  await chrome.storage.local.set({ cache });
}

function errInfo(e) {
  if (e instanceof RateLimit || e?.message === 'RATE_LIMIT') {
    return { error: '구글이 잠시 요청을 막았어요.', retryAt: e.until || null };
  }
  const m = e?.message || String(e);
  if (m === 'AUTH') return { error: '네이버 API 키가 맞지 않아요.' };
  if (m === 'NAVER_LIMIT') return { error: '네이버 API 호출 한도에 걸렸어요. 잠시 뒤 다시 시도하세요.' };
  return { error: '조회 실패 (' + m + ')' };
}

// 각 출처를 따로 조회하고 캐시한다. 구글이 막혀도 네이버 결과는 남는다.
async function lookupPart(keyword, part, fn) {
  const hit = await cacheGet(keyword);
  if (hit && hit[part]) return { ok: true, data: hit[part], cached: true };
  try {
    const data = await fn();
    if (!data?.noKey) await cachePut(keyword, part, data);
    return { ok: true, data };
  } catch (e) {
    return { ok: false, ...errInfo(e) };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'lookupPart') {
    const fns = {
      naver: () => naverVolume(msg.keyword),
      googleWeb: () => googleSeries(msg.keyword, '', msg.force),
      googleYoutube: () => googleSeries(msg.keyword, 'youtube', msg.force),
    };
    if (!fns[msg.part]) { sendResponse({ ok: false, error: 'bad part' }); return; }
    lookupPart(msg.keyword, msg.part, fns[msg.part]).then(sendResponse);
    return true;
  }
  if (msg?.type === 'verifyNaver') {
    // 등록 전에 키가 실제로 동작하는지 확인한다.
    naverVolume('유튜브', msg.cfg).then(
      (d) => sendResponse({ ok: true, total: d.main?.total ?? null }),
      (e) => sendResponse({ ok: false, ...errInfo(e) }),
    );
    return true;
  }
  if (msg?.type === 'openOptions') chrome.runtime.openOptionsPage();
});
