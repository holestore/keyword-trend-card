// 키워드 트렌드 카드 - content script
// 우클릭 메뉴 "트렌드 보기"를 누르면 background가 'show' 메시지를 보내고, 여기서 카드를 그린다.

(() => {
  // 확장이 새로고침된 뒤 다시 주입되면 이전 인스턴스를 정리한다.
  document.dispatchEvent(new CustomEvent('kwtc-teardown'));

  const CARD_W = 300;
  let host = null;
  let root = null;
  let seq = 0;
  let lastPos = null;
  const off = [];
  const on = (t, ev, fn, opt) => { t.addEventListener(ev, fn, opt); off.push(() => t.removeEventListener(ev, fn, opt)); };

  function ensureHost() {
    if (host) return;
    host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:0;left:0;display:none;';
    root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      .card{width:${CARD_W}px;box-sizing:border-box;background:#1f1f22;color:#ececf1;border:1px solid #3a3a40;border-radius:12px;
        box-shadow:0 12px 32px rgba(0,0,0,.45);font:13px/1.45 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;padding:12px 14px;}
      .hd{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px}
      .kw{font-weight:700;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:240px}
      .x{cursor:pointer;color:#9a9aa3;font-size:16px;line-height:1;padding:2px 4px;border:0;background:none}
      .sec{border-top:1px solid #33333a;padding-top:8px;margin-top:8px}
      .sec.first{border:0;margin:0;padding:0}
      .lb{color:#9a9aa3;font-size:11.5px;margin-bottom:3px;display:flex;justify-content:space-between}
      .big{font-size:18px;font-weight:700}
      .sub{color:#b8b8c0;font-size:12px}
      .up{color:#4ade80}.down{color:#f87171}
      .muted{color:#8a8a93;font-size:12px}
      .rel{display:flex;justify-content:space-between;font-size:12px;color:#c8c8d0}
      a{color:#7cb7ff;text-decoration:none;cursor:pointer}
      .ft{display:flex;gap:12px;margin-top:10px;font-size:12px}
      svg{display:block;margin-top:2px}
    </style><div class="card"></div>`;
    document.documentElement.appendChild(host);
    root.addEventListener('click', (e) => {
      const el = e.composedPath().find((n) => n.dataset?.act);
      const act = el?.dataset.act;
      if (act === 'close') hide();
      if (act === 'retry') show(el.dataset.kw, el.dataset.force === '1');
      if (act === 'opt') chrome.runtime.sendMessage({ type: 'openOptions' });
    });
  }

  function hide() {
    if (host) host.style.display = 'none';
    seq++;
  }

  function anchor() {
    if (lastPos && Date.now() - lastPos.at < 30000) return lastPos;
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      const r = sel.getRangeAt(0).getBoundingClientRect();
      if (r.width || r.height) return { x: r.right, y: r.bottom };
    }
    return { x: window.innerWidth / 2, y: 80 };
  }

  function place(pos) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    host.style.display = 'block';
    const h = root.querySelector('.card').offsetHeight || 220;
    let left = pos.x + 8;
    if (left + CARD_W > vw - 8) left = pos.x - CARD_W - 8;
    let top = pos.y + 8;
    if (top + h > vh - 8) top = vh - h - 8;
    host.style.left = Math.max(8, left) + 'px';
    host.style.top = Math.max(8, top) + 'px';
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (v) => (typeof v === 'number' ? v.toLocaleString('ko-KR') : esc(v ?? '-'));

  function spark(points, color) {
    const vals = points.map((p) => p.value);
    const w = CARD_W - 28, h = 34;
    const max = Math.max(...vals, 1);
    const step = w / Math.max(vals.length - 1, 1);
    const d = vals.map((v, i) => `${i ? 'L' : 'M'}${(i * step).toFixed(1)},${(h - (v / max) * (h - 2) - 1).toFixed(1)}`).join(' ');
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path d="${d}" fill="none" stroke="${color}" stroke-width="1.6"/></svg>`;
  }

  function errLine(r, kw) {
    if (r.retryAt) {
      const min = Math.max(1, Math.ceil((r.retryAt - Date.now()) / 60000));
      return `<div class="muted">${esc(r.error)} ${min}분 뒤 자동으로 풀려요. <a data-act="retry" data-force="1" data-kw="${esc(kw)}">지금 다시 시도</a></div>`;
    }
    return `<div class="muted">${esc(r.error)} <a data-act="retry" data-kw="${esc(kw)}">다시 시도</a></div>`;
  }

  function googleBlock(title, r, color, kw) {
    if (!r) return `<div class="sec"><div class="lb">${title}</div><div class="muted">조회 중...</div></div>`;
    if (!r.ok) return `<div class="sec"><div class="lb">${title}</div>${errLine(r, kw)}</div>`;
    const g = r.data;
    if (g.empty) return `<div class="sec"><div class="lb">${title}</div><div class="muted">검색량이 너무 적어 데이터가 없어요.</div></div>`;
    const ch = g.change == null ? '' : `<span class="${g.change >= 0 ? 'up' : 'down'}">${g.change >= 0 ? '+' : ''}${g.change}%</span>`;
    return `<div class="sec"><div class="lb"><span>${title} · 12개월</span><span>피크 ${esc(g.peak)}</span></div>
      ${spark(g.points, color)}
      <div class="sub">최근 4주 지수 ${g.recent}${ch ? ' · 직전 12주 대비 ' + ch : ''}</div></div>`;
  }

  function naverBlock(r, kw) {
    const title = '네이버 월간 검색량';
    if (!r) return `<div class="sec first"><div class="lb">${title}</div><div class="muted">조회 중...</div></div>`;
    if (!r.ok) return `<div class="sec first"><div class="lb">${title}</div>${errLine(r, kw)} <a data-act="opt" class="muted">키 설정</a></div>`;
    const n = r.data;
    if (n.noKey) return `<div class="sec first"><div class="lb">${title}</div><div class="muted">네이버 API 키를 등록하면 월간 검색량이 보여요. <a data-act="opt">키 등록하기</a></div></div>`;
    const m = n.main;
    const main = m
      ? `<div><span class="big">${fmt(m.total)}</span> <span class="sub">PC ${fmt(m.pc)} · 모바일 ${fmt(m.mobile)} · 경쟁 ${esc(m.comp || '-')}</span></div>`
      : `<div class="muted">이 키워드 그대로는 집계가 없어요.</div>`;
    const rel = (n.related || []).map((k) => `<div class="rel"><span>${esc(k.keyword)}</span><span>${fmt(k.total)}</span></div>`).join('');
    return `<div class="sec first"><div class="lb">${title}</div>${main}
      <div class="lb" style="margin-top:6px">연관 키워드${n.relSource === 'autocomplete' ? ' · 네이버 자동완성 기준' : ''}</div>${rel || '<div class="muted">네이버에 등록된 연관 키워드가 없어요.</div>'}</div>`;
  }

  function render(kw, st) {
    const gUrl = `https://trends.google.co.kr/explore?geo=KR&q=${encodeURIComponent(kw)}`;
    const dUrl = 'https://datalab.naver.com/keyword/trendSearch.naver';
    root.querySelector('.card').innerHTML = `<div class="hd"><div class="kw">${esc(kw)}</div><button class="x" data-act="close">×</button></div>
      ${naverBlock(st.naver, kw)}
      ${googleBlock('구글 웹 검색', st.googleWeb, '#7cb7ff', kw)}
      ${googleBlock('유튜브 검색', st.googleYoutube, '#ff6b6b', kw)}
      <div class="ft"><a href="${gUrl}" target="_blank" rel="noopener">구글 트렌드에서 보기</a><a href="${dUrl}" target="_blank" rel="noopener">네이버 데이터랩</a></div>`;
  }

  function show(kw, force) {
    ensureHost();
    const my = ++seq;
    const st = {};
    const pos = anchor();
    render(kw, st);
    place(pos);
    for (const part of ['naver', 'googleWeb', 'googleYoutube']) {
      chrome.runtime.sendMessage({ type: 'lookupPart', keyword: kw, part, force: !!force && part !== 'naver' }).then((res) => {
        if (my !== seq) return;
        st[part] = res;
        render(kw, st);
        place(pos);
      }).catch(() => {
        if (my !== seq) return;
        st[part] = { ok: false, error: '확장이 새로고침됐어요. 페이지를 새로고침하세요.' };
        render(kw, st);
      });
    }
  }

  const onMsg = (msg) => { if (msg?.type === 'show' && msg.keyword) show(msg.keyword); };
  chrome.runtime.onMessage.addListener(onMsg);
  off.push(() => chrome.runtime.onMessage.removeListener(onMsg));

  on(document, 'contextmenu', (e) => { lastPos = { x: e.clientX, y: e.clientY, at: Date.now() }; }, true);
  on(document, 'mousedown', (e) => {
    if (host && host.style.display !== 'none' && !e.composedPath().includes(host) && e.button === 0) hide();
  }, true);
  on(document, 'keydown', (e) => { if (e.key === 'Escape') hide(); }, true);
  on(window, 'scroll', () => { if (host && host.style.display !== 'none') hide(); }, { passive: true });
  on(document, 'kwtc-teardown', () => {
    off.forEach((f) => { try { f(); } catch {} });
    host?.remove();
  }, { once: true });
})();
