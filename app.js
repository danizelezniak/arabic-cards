/* כרטיסיות אוצר מילים – ערבית מדוברת. נתונים: vocab.json, שמע: audio/<id>.mp3 */
(function () {
  "use strict";
  const STORE_KEY = "arabic-flashcards-v1";
  const $app = document.getElementById("app");
  let DATA = null;            // {sessions:[{n,title,count,items:[...]}]}
  let store = load();         // {status:{id:"known"|"unknown"}, settings:{...}}
  let S = {                   // volatile session state (also kept by claude.hot)
    screen: "home", lesson: null, order: [], idx: 0, revealed: false,
    filter: "all", round: { ok: 0, no: 0 }, view: "cards"
  };
  const defaults = { dir: "he2ar", shuffle: true, autoplay: true, voice: "teacher" };
  store.settings = Object.assign({}, defaults, store.settings || {});

  function load() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || { status: {}, settings: {} }; }
    catch (e) { return { status: {}, settings: {} }; }
  }
  function save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) { /* private mode */ } }
  function snapshot() { return { S: S, settings: store.settings }; }

  // ---------- audio ----------
  // One mp3 per session ("sprite"); every word is a [t0, t1] window inside it: item.audio = {src, t0, t1}.
  // Normal speed: Web Audio (exact window, no seeking needed). Slow: the same window through an
  // <audio> element with playbackRate 0.7 + preservesPitch, when the browser can seek in the file;
  // otherwise Web Audio at 0.7 (lower pitch).
  const INLINE = window.__FC_DATA || null;   // single-file build: data embedded, no fetch
  const resolveSrc = src => (INLINE && INLINE.audio && INLINE.audio[src]) || src;
  function inlineBytes(dataUri) {
    const b64 = dataUri.slice(dataUri.indexOf(",") + 1), bin = atob(b64), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  // item.audio = computer voice window, item.teacher = the teacher's recording window (when it exists)
  function trackFor(item) {
    if (!item) return null;
    if (store.settings.voice === "teacher" && item.teacher && item.teacher.src) return item.teacher;
    return item.audio && item.audio.src ? item.audio : (item.teacher && item.teacher.src ? item.teacher : null);
  }
  let ctx = null, currentStop = null, currentBtn = null;
  const buffers = new Map(), fetching = new Map(), elements = new Map();
  function audioCtx() {
    if (!ctx) { const AC = window.AudioContext || window.webkitAudioContext; ctx = AC ? new AC() : null; }
    if (ctx && ctx.state === "suspended") ctx.resume().catch(() => { });
    return ctx;
  }
  function bufferFor(src) {
    if (buffers.has(src)) return Promise.resolve(buffers.get(src));
    if (!fetching.has(src)) {
      const c = audioCtx();
      const real = resolveSrc(src);
      const bytes = real.startsWith("data:") ? Promise.resolve(inlineBytes(real)) : fetch(real).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); });
      const pr = bytes
        .then(ab => new Promise((res, rej) => { const d = c.decodeAudioData(ab, res, rej); if (d && d.then) d.then(res, rej); }))
        .then(buf => { buffers.set(src, buf); fetching.delete(src); return buf; })
        .catch(e => { fetching.delete(src); throw e; });
      fetching.set(src, pr);
    }
    return fetching.get(src);
  }
  function elementFor(src) {
    if (!elements.has(src)) { const el = new Audio(resolveSrc(src)); el.preload = "auto"; elements.set(src, el); }
    return elements.get(src);
  }
  function stopCurrent() {
    if (currentStop) { try { currentStop(); } catch (e) { } currentStop = null; }
    if (currentBtn) currentBtn.classList.remove("playing");
    currentBtn = null;
  }
  function done(btn) { if (currentBtn === btn) { currentBtn = null; currentStop = null; } if (btn) btn.classList.remove("playing"); }
  function playBuffer(item, rate, btn) {
    const { src, t0, t1 } = trackFor(item);
    const c = audioCtx(); if (!c) { toast("הדפדפן הזה לא תומך בהשמעה"); return; }
    const my = {};
    currentStop = () => { my.cancelled = true; if (my.node) { try { my.node.stop(); } catch (e) { } } };
    bufferFor(src).then(buf => {
      if (my.cancelled) return;
      const node = c.createBufferSource(); node.buffer = buf; node.playbackRate.value = rate;
      node.connect(c.destination); my.node = node;
      node.onended = () => done(btn);
      node.start(0, t0, Math.max(0.05, t1 - t0));
    }).catch(() => { done(btn); toast("לא הצלחתי לטעון את ההקלטה"); });
  }
  function playElement(item, rate, btn) {
    const { src, t0, t1 } = trackFor(item);
    const el = elementFor(src); let timer = null, fell = false;
    const fallback = () => { if (fell) return; fell = true; cleanup(); playBuffer(item, rate, btn); };
    const cleanup = () => { if (timer) clearInterval(timer); timer = null; el.onseeked = null; el.pause(); };
    currentStop = () => { cleanup(); };
    const begin = () => {
      if (Math.abs(el.currentTime - t0) > 0.35) { fallback(); return; }   // seek did not land (no range support)
      el.playbackRate = rate; try { el.preservesPitch = true; el.mozPreservesPitch = true; } catch (e) { }
      const p = el.play(); if (p && p.catch) p.catch(fallback);
      timer = setInterval(() => { if (el.currentTime >= t1 - 0.03 || el.ended) { cleanup(); done(btn); } }, 25);
    };
    const seek = () => {
      el.onseeked = () => { el.onseeked = null; begin(); };
      try { el.currentTime = t0; } catch (e) { fallback(); return; }
      setTimeout(() => { if (el.onseeked) { el.onseeked = null; begin(); } }, 800);
    };
    if (el.readyState >= 1) seek(); else { el.addEventListener("loadedmetadata", seek, { once: true }); el.addEventListener("error", fallback, { once: true }); el.load(); }
  }
  function play(item, slow, btn) {
    if (!trackFor(item)) { toast("אין הקלטה למילה הזו"); return; }
    stopCurrent();
    currentBtn = btn || null; if (btn) btn.classList.add("playing");
    if (slow) playElement(item, 0.7, btn); else playBuffer(item, 1, btn);
  }
  function preload(item) { const t = trackFor(item); if (t && audioCtx()) bufferFor(t.src).catch(() => { }); }
  window.__fc = { buffers, elements };

  // ---------- helpers ----------
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function toast(msg) {
    let t = document.querySelector(".toast");
    if (!t) { t = document.createElement("div"); t.className = "toast"; document.body.appendChild(t); }
    t.textContent = msg; t.classList.add("show");
    clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove("show"), 1800);
  }
  // ---------- decks: lessons, usefulness tiers, sectors ----------
  const SECTORS = { basics: "ברכות ובסיסי", family: "משפחה", food: "אוכל ושתייה", home: "בית וחפצים", city: "עיר ומקומות", transport: "תחבורה ונסיעות",
    work: "עבודה ומשרד", money: "כסף ומסחר", law: "חוק וממשל", military: "צבא וביטחון", health: "בריאות וגוף", time: "זמן", numbers: "מספרים וכמויות",
    people: "אנשים ותארים", education: "לימודים", religion: "דת", nature: "טבע ומזג אוויר", verbs: "פעלים כלליים", grammar: "מילות קישור ודקדוק", feelings: "רגשות ודעות", media: "תקשורת וטכנולוגיה" };
  const TIER = 50;
  let DECKS = null;
  function byUse(a, b) { return (b.use || 0) - (a.use || 0) || a._i - b._i; }
  function buildDecks() {
    DECKS = {}; const all = [];
    DATA.sessions.forEach(les => {
      les.items.forEach(it => { it._i = all.length; all.push(it); });
      DECKS["lesson-" + les.n] = { key: "lesson-" + les.n, kind: "lesson", n: les.n, heading: "מפגש " + les.n, title: les.title, items: les.items };
    });
    const hasUse = all.some(it => it.use);
    if (hasUse) {
      const sorted = all.slice().sort(byUse);
      for (let t = 0; t * TIER < sorted.length; t++) {
        const items = sorted.slice(t * TIER, (t + 1) * TIER);
        DECKS["use-" + (t + 1)] = { key: "use-" + (t + 1), kind: "use", n: t + 1, heading: "הכי שמיש · " + (t * TIER + 1) + "–" + (t * TIER + items.length),
          title: "מילים " + (t * TIER + 1) + "–" + (t * TIER + items.length) + " בדירוג השמישות, מהשמיש ביותר", items };
      }
      const verbs = all.filter(it => it.pos === "verb").sort(byUse);
      for (let t = 0; t * TIER < verbs.length; t++) {
        const items = verbs.slice(t * TIER, (t + 1) * TIER);
        DECKS["verb-" + (t + 1)] = { key: "verb-" + (t + 1), kind: "verb", n: t + 1, heading: "פעלים · " + (t * TIER + 1) + "–" + (t * TIER + items.length),
          title: "פעלים " + (t * TIER + 1) + "–" + (t * TIER + items.length) + " בדירוג השמישות, מהשמיש ביותר", items };
      }
      Object.keys(SECTORS).forEach(slug => {
        const items = all.filter(it => (it.sectors || []).includes(slug)).sort(byUse);
        if (items.length) DECKS["sec-" + slug] = { key: "sec-" + slug, kind: "sec", slug, heading: SECTORS[slug], title: items.length + " מילים, מהשמישה ביותר לפחות שמישה", items };
      });
    }
  }
  function lesson(k) { if (!DECKS) buildDecks(); if (typeof k === "number") k = "lesson-" + k; return DECKS[k] || null; }
  function deckList(kind) { if (!DECKS) buildDecks(); return Object.values(DECKS).filter(d => d.kind === kind); }
  function hasTeacher() { return DATA.sessions.some(s => s.items.some(i => i.teacher && i.teacher.src)); }
  function teacherCount(les) { return les.items.filter(i => i.teacher && i.teacher.src).length; }
  function stats(les) {
    let ok = 0, no = 0;
    for (const it of les.items) { const st = store.status[it.id]; if (st === "known") ok++; else if (st === "unknown") no++; }
    return { ok, no, total: les.items.length, seen: ok + no };
  }
  function shuffled(arr) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  function h(html) { $app.innerHTML = html; window.scrollTo(0, 0); }

  // ---------- navigation ----------
  function go(screen, extra) {
    stopRec(); Object.assign(S, extra || {}, { screen });
    const want = screen === "home" ? "" : "#" + S.lesson;
    if (location.hash !== want) { try { history.replaceState(null, "", location.pathname + location.search + want); } catch (e) { } }
    render();
  }
  function startLesson(n, filter) {
    const les = lesson(n); if (!les) return; n = les.key;
    let items = les.items;
    if (filter === "unknown") items = items.filter(it => store.status[it.id] !== "known");
    if (!items.length) { toast("אין כאן מילים לתרגול"); items = les.items; filter = "all"; }
    let order = items.map(it => it.id);
    if (store.settings.shuffle && les.kind === "lesson") order = shuffled(order);
    go("cards", { lesson: n, order, idx: 0, revealed: false, filter, round: { ok: 0, no: 0 }, view: "cards" });
  }

  // ---------- screens ----------
  function render() {
    if (!DATA) return;
    if (S.screen === "home") renderHome();
    else if (S.screen === "cards") renderCards();
    else if (S.screen === "summary") renderSummary();
    else if (S.screen === "list") renderList();
    window.claude?.hot?.snapshot?.(snapshot);
  }

  function renderHome() {
    const st = store.settings;
    const mode = deckList("use").length && st.mode ? st.mode : "lesson";
    const decks = deckList(mode).sort((a, b) => mode === "sec" ? b.items.length - a.items.length : a.n - b.n);
    h(`
      <div class="hero"><h1>כרטיסיות ערבית מדוברת</h1>
      <p>אוצר המילים של «לדבר בגובה העיניים» – חלק א׳, לפי מפגש. רואים מילה, נזכרים, הופכים, ומסמנים.</p></div>
      <div class="opts">
        <button class="chip ${st.dir === "he2ar" ? "on" : ""}" data-set="dir" data-val="he2ar">עברית ← ערבית</button>
        <button class="chip ${st.dir === "ar2he" ? "on" : ""}" data-set="dir" data-val="ar2he">ערבית ← עברית</button>
        <button class="chip ${st.shuffle ? "on" : ""}" data-toggle="shuffle">ערבוב</button>
        <button class="chip ${st.autoplay ? "on" : ""}" data-toggle="autoplay"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg> השמעה אוטומטית</button>
      </div>
      ${deckList("use").length ? `<div class="modes" role="tablist" aria-label="סדר המילים">
        <button class="mode ${mode === "lesson" ? "on" : ""}" data-mode="lesson">לפי שיעורים</button>
        <button class="mode ${mode === "use" ? "on" : ""}" data-mode="use">הכי שמיש</button>
        <button class="mode ${mode === "sec" ? "on" : ""}" data-mode="sec">לפי סקטור</button>
        ${deckList("verb").length ? `<button class="mode ${mode === "verb" ? "on" : ""}" data-mode="verb">פעלים</button>` : ""}</div>
        <p class="modehint">${mode === "lesson" ? "המילים לפי המפגשים בספר." : mode === "use" ? "כל המילים מדורגות לפי כמה הן שימושיות בשיחה יומיומית, מהשמישה ביותר. כל חבילה 50 מילים." : mode === "verb" ? "רק הפעלים מכל המפגשים, מהשמיש ביותר לפחות שמיש." : "כל סקטור מסודר מהמילה השמישה ביותר לפחות שמישה."}</p>` : ""}
      <div class="lessons">${decks.map(les => {
        const s = stats(les);
        return `<button class="lesson" data-lesson="${esc(les.key)}">
          <div class="num ${les.kind}">${les.kind === "sec" ? s.total : les.n}</div>
          <div class="body"><div class="name">${les.kind === "lesson" ? "מפגש " + les.n + " · " + esc(les.title) : esc(les.heading)}</div>
          <div class="meta">${les.kind === "sec" ? "" : s.total + " מילים"}${teacherCount(les) ? " · קול המורה" : ""} · ידעתי ${s.ok} · לא ידעתי ${s.no}${s.seen ? "" : " · עוד לא התחלת"}</div>
          <div class="bar"><div class="ok" style="width:${100 * s.ok / s.total}%"></div><div class="no" style="width:${100 * s.no / s.total}%"></div></div></div>
          <div class="chev"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div></button>`;
      }).join("")}</div>
      <div class="foot">הקול: ${esc(DATA.voice_label || "קול סינתטי (Azure, ניב ירדני)")}. ההתקדמות נשמרת בדפדפן הזה בלבד. <button class="chip" data-reset>איפוס ההתקדמות</button></div>`);
    $app.querySelectorAll("[data-lesson]").forEach(b => b.onclick = () => openLessonMenu(b.dataset.lesson));
    $app.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => { store.settings.mode = b.dataset.mode; save(); render(); });
    $app.querySelectorAll("[data-set]").forEach(b => b.onclick = () => { store.settings[b.dataset.set] = b.dataset.val; save(); render(); });
    $app.querySelectorAll("[data-toggle]").forEach(b => b.onclick = () => { store.settings[b.dataset.toggle] = !store.settings[b.dataset.toggle]; save(); render(); });
    const r = $app.querySelector("[data-reset]"); if (r) r.onclick = () => { if (r.dataset.armed) { store.status = {}; save(); render(); toast("ההתקדמות אופסה"); } else { r.dataset.armed = "1"; r.textContent = "בטוח? לחצו שוב לאיפוס"; } };
  }

  function openLessonMenu(n) {
    const les = lesson(n); if (!les) { go("home"); return; } n = les.key; const s = stats(les);
    h(`
      <div class="top"><button class="iconbtn" data-back aria-label="חזרה"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <div style="flex:1;min-width:0"><h1>${esc(les.heading)}</h1><div class="sub">${esc(les.title)}</div></div></div>
      <div class="summary"><h2>${s.total} מילים</h2>
        <div class="nums"><div class="ok">${s.ok}<span>ידעתי</span></div><div class="no">${s.no}<span>לא ידעתי</span></div><div>${s.total - s.seen}<span>עוד לא נבחנו</span></div></div>
        <div class="stack">
          <button class="primary" data-start="all">תרגול כל המילים</button>
          <button data-start="unknown" ${s.ok === s.total ? "disabled" : ""}>רק מה שעוד לא ידעתי (${s.total - s.ok})</button>
          <button data-list>רשימת המילים עם שמע</button>
        </div></div>`);
    $app.querySelector("[data-back]").onclick = () => go("home");
    $app.querySelectorAll("[data-start]").forEach(b => b.onclick = () => startLesson(n, b.dataset.start));
    $app.querySelector("[data-list]").onclick = () => go("list", { lesson: n });
    S.lesson = n; S.screen = "menu";
    try { history.replaceState(null, "", location.pathname + location.search + "#" + n); } catch (e) { }
    window.claude?.hot?.snapshot?.(snapshot);
  }

  function currentItem() {
    const les = lesson(S.lesson); if (!les) return null;
    const id = S.order[S.idx]; return les.items.find(it => it.id === id) || null;
  }

  function renderCards() {
    const les = lesson(S.lesson), it = currentItem();
    if (!les || !it) { go("summary"); return; }
    const he2ar = store.settings.dir === "he2ar";
    const total = S.order.length, pos = S.idx + 1;
    const front = he2ar
      ? `<div class="he">${esc(it.he)}</div><div class="flipnote">איך אומרים את זה בערבית?</div>`
      : `<div class="tl">${esc(it.tl)}</div><div class="ar" lang="ar">${esc(it.ar)}</div>${soundRow(it)}<div class="flipnote">מה זה אומר?</div>`;
    const back = he2ar
      ? `<div class="he small">${esc(it.he)}</div><div class="tl">${esc(it.tl)}</div><div class="ar" lang="ar">${esc(it.ar)}</div>${rootRow(it)}${metaRow(it)}${soundRow(it)}`
      : `<div class="tl">${esc(it.tl)}</div><div class="ar" lang="ar">${esc(it.ar)}</div><div class="he">${esc(it.he)}</div>${rootRow(it)}${metaRow(it)}${soundRow(it)}`;
    const doubt = (it.conf && it.conf !== "high") ? `<div class="doubt" title="${esc(it.note || "")}">⚠ התמלול של המילה הזו עוד לא אומת מול הספר${it.page ? " (עמ׳ " + esc(it.page) + ")" : ""}</div>` : "";
    h(`
      <div class="top"><button class="iconbtn" data-back aria-label="חזרה"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <h1>${esc(les.heading)}${S.filter === "unknown" ? " · חזרה על מה שלא ידעתי" : ""}</h1>
        <button class="iconbtn" data-list title="רשימת המילים"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button></div>
      <div class="prog"><span>${pos} / ${total}</span><div class="bar"><div class="ok" style="width:${100 * S.round.ok / total}%"></div><div class="no" style="width:${100 * S.round.no / total}%"></div></div><span>✓ ${S.round.ok} · ✗ ${S.round.no}</span></div>
      <div class="card" data-card tabindex="0">
        <div class="label">${S.revealed ? "תשובה" : (he2ar ? "עברית" : "ערבית")}</div>
        <div class="page">${it.page ? "עמ׳ " + esc(it.page) + " · " : ""}#${esc(it.n)}</div>
        ${S.revealed ? back + doubt : front}
        ${recRow(it)}
      </div>
      ${S.revealed
        ? `<div class="actions"><button class="btn-no" data-mark="unknown">✗ לא ידעתי</button><button class="btn-ok" data-mark="known">✓ ידעתי</button></div>`
        : `<div class="actions"><button class="btn-reveal" data-reveal>הצג תשובה</button></div>`}
      <div class="hint">אפשר ללחוץ על הכרטיס כדי להפוך · מקשים: רווח = הפוך, חץ ימינה = ידעתי, חץ שמאלה = לא ידעתי</div>`);
    $app.querySelector("[data-back]").onclick = () => openLessonMenu(les.key);
    $app.querySelector("[data-list]").onclick = () => go("list", { lesson: les.key });
    const rcb = $app.querySelector("[data-rec]"); if (rcb) rcb.onclick = e => { e.stopPropagation(); recordAnswer(it); };
    const rs = $app.querySelector("[data-recstop]"); if (rs) rs.onclick = e => { e.stopPropagation(); stopRec(); };
    const rp = $app.querySelector("[data-recplay]"); if (rp) rp.onclick = e => { e.stopPropagation(); const a = new Audio(S.rec.url); a.play(); };
    $app.querySelectorAll(".recrow").forEach(el => el.onclick = e => e.stopPropagation());
    const card = $app.querySelector("[data-card]");
    card.onclick = e => { if (e.target.closest("button")) return; if (!S.revealed) reveal(); };
    const rb = $app.querySelector("[data-reveal]"); if (rb) rb.onclick = reveal;
    $app.querySelectorAll("[data-mark]").forEach(b => b.onclick = () => mark(b.dataset.mark));
    wireSound(it);
    // preload the next card's audio
    const nxt = les.items.find(x => x.id === S.order[S.idx + 1]); if (nxt) preload(nxt);
    // swipe left/right after reveal
    let x0 = null;
    card.ontouchstart = e => { x0 = e.touches[0].clientX; };
    card.ontouchend = e => { if (x0 == null || !S.revealed) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (dx > 70) mark("known"); else if (dx < -70) mark("unknown"); };
  }
  // ---------- speaking check (phone's speech recognition, Arabic) ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  const AR_MARKS = /[\u064B-\u0652\u0670\u0640]/g;
  function normAr(t) {
    return String(t || "").replace(AR_MARKS, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/ؤ/g, "و").replace(/ئ/g, "ي")
      .replace(/[^\u0621-\u064A\s]/g, " ").replace(/\s+/g, " ").trim();
  }
  function lev(a, b) {
    const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, j) => j), cur = new Array(n + 1);
    for (let i = 1; i <= m; i++) { cur[0] = i; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); [prev, cur] = [cur, prev]; }
    return prev[n];
  }
  function ratio(a, b) { if (!a && !b) return 1; return 1 - lev(a, b) / Math.max(a.length, b.length, 1); }
  function targets(it) {  // the forms a learner may say: singular / plural / variants, with and without ال
    const forms = String(it.ar || "").replace(/\([^)]*\)/g, " / ").split(/[\/,،]/).map(normAr).filter(Boolean);
    const out = new Set();
    forms.forEach(f => { out.add(f); if (f.startsWith("ال")) out.add(f.slice(2)); else out.add("ال" + f); });
    return [...out];
  }
  function scoreHeard(it, alts) {
    let best = { score: 0, text: alts[0] || "" };
    for (const a of alts) { const na = normAr(a); for (const t of targets(it)) { const r = Math.max(ratio(na, t), ratio(na.replace(/\s/g, ""), t.replace(/\s/g, ""))); if (r > best.score) best = { score: r, text: a }; } }
    return best;
  }
  let recActive = null;
  function stopRec() { if (recActive) { try { recActive.abort ? recActive.abort() : recActive.stop(); } catch (e) { } recActive = null; } }
  function recordAnswer(it) {
    if (!it || S.rec && S.rec.status === "recording") return;
    if (SR) {
      const r = new SR(); recActive = r;
      r.lang = "ar-JO"; r.interimResults = false; r.maxAlternatives = 5; r.continuous = false;
      S.rec = { id: it.id, status: "recording" }; render();
      const done = patch => { recActive = null; S.rec = Object.assign({ id: it.id }, patch); render(); };
      r.onresult = e => { const alts = [...e.results[0]].map(x => x.transcript); const b = scoreHeard(it, alts); done({ status: "done", heard: b.text, score: b.score, alts }); };
      r.onerror = e => done({ status: "error", why: e.error === "not-allowed" || e.error === "service-not-allowed" ? "אין הרשאה למיקרופון. אם עכשיו אושרה הרשאה והדף נטען מחדש, לחצו שוב. באפליקציית Claude לטלפון המיקרופון חסום: פתחו את הקישור בדפדפן (Chrome/Safari)" : e.error === "no-speech" ? "לא נשמע דיבור, נסו שוב" : e.error === "network" ? "זיהוי הדיבור צריך חיבור לאינטרנט" : "זיהוי הדיבור נכשל (" + e.error + ")" });
      r.onend = () => { if (S.rec && S.rec.status === "recording") done({ status: "error", why: "לא נשמע דיבור, נסו שוב" }); };
      try { r.start(); } catch (e) { done({ status: "error", why: "לא ניתן להפעיל זיהוי דיבור" }); }
    } else if (canRecord) {
      navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
        const chunks = [], mr = new MediaRecorder(stream); recActive = mr;
        S.rec = { id: it.id, status: "recording", playback: true }; render();
        mr.ondataavailable = e => chunks.push(e.data);
        mr.onstop = () => { stream.getTracks().forEach(t => t.stop()); recActive = null; const url = URL.createObjectURL(new Blob(chunks, { type: mr.mimeType || "audio/webm" })); S.rec = { id: it.id, status: "done", url, playback: true }; render(); };
        mr.start(); setTimeout(() => { if (mr.state === "recording") mr.stop(); }, 4000);
      }).catch(() => { S.rec = { id: it.id, status: "error", why: "אין הרשאה למיקרופון. אם עכשיו אושרה הרשאה, לחצו שוב" }; render(); });
    } else { toast("הדפדפן הזה לא תומך בהקלטה"); }
  }
  function recRow(it) {
    if (!SR && !canRecord) return "";
    const r = S.rec && S.rec.id === it.id ? S.rec : null;
    const mic = `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;
    let body = "";
    if (r && r.status === "recording") body = `<button class="recbtn on" data-recstop>${mic} מקליט… אמרו את המילה בערבית</button>`;
    else body = `<button class="recbtn" data-rec>${mic} ${SR ? "אמרו את התשובה בערבית" : "הקליטו את עצמכם"}</button>`;
    let res = "";
    if (r && r.status === "done" && !r.playback) {
      const v = r.score >= 0.75 ? ["ok", "נשמע נכון"] : r.score >= 0.5 ? ["near", "קרוב, אבל לא בדיוק"] : ["bad", "זה לא מה שזוהה"];
      res = `<div class="recres ${v[0]}"><b>${v[1]}</b> · שמעתי: <span lang="ar">${esc(r.heard)}</span> <span class="pct">(${Math.round(r.score * 100)}% התאמה)</span></div>`;
    } else if (r && r.status === "done" && r.playback) {
      res = `<div class="recres"><button data-recplay>השמעת ההקלטה שלי</button> ${trackFor(it) ? `<button data-play="normal">ההגייה הנכונה</button>` : ""}</div>`;
    } else if (r && r.status === "error") res = `<div class="recres bad">${esc(r.why)}</div>`;
    return `<div class="recrow">${body}${res}</div>`;
  }
  function metaRow(it) {
    if (!it.use && !(it.sectors || []).length) return "";
    const POS = { verb: "פועל", noun: "שם עצם", adj: "שם תואר", adv: "תואר הפועל", particle: "מילת יחס/קישור", number: "מספר", phrase: "ביטוי" };
    const pos = it.pos && POS[it.pos] ? `<span class="tag pos">${POS[it.pos]}</span>` : "";
    const secs = (it.sectors || []).map(x => `<span class="tag">${esc(SECTORS[x] || x)}</span>`).join(" ");
    return `<div class="wmeta">${it.use ? `<span class="use" title="שמישות בשיחה יומיומית, 1–10">שמישות ${it.use}/10</span>` : ""} ${pos} ${secs}</div>`;
  }
  function rootRow(it) {
    const r = it.root; if (!r || !r.he) return "";
    const base = r.base_he ? ` <span class="sep">·</span> <span class="base">${esc(r.base_he)} <span lang="ar">${esc(r.base_ar || "")}</span>${r.base_meaning ? " (" + esc(r.base_meaning) + ")" : ""}</span>` : "";
    return `<div class="root" title="${esc(r.note || "")}"><span class="lbl">שורש</span> <b>${esc(r.he)}</b> <span lang="ar">${esc(r.ar || "")}</span>${base}</div>`;
  }
  function soundRow(it) {
    const t = trackFor(it);
    if (!t) return `<div class="sound"><span style="color:var(--muted);font-size:.85rem">אין הקלטה</span></div>`;
    return `<div class="sound" title="${t === it.teacher ? "קול המורה" : "קול מחשב"}"><button data-play="normal" aria-label="השמעה"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg> השמע</button><button data-play="slow" aria-label="השמעה איטית"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3z" fill="currentColor"/><path d="M16 12h5M18.5 9.5 21 12l-2.5 2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg> לאט</button></div>`;
  }
  function wireSound(it) {
    $app.querySelectorAll("[data-play]").forEach(b => b.onclick = e => { e.stopPropagation(); play(it, b.dataset.play === "slow", b); });
  }
  function reveal() {
    S.revealed = true; render();
    const it = currentItem();
    if (store.settings.autoplay && store.settings.dir === "he2ar" && it) play(it, false, $app.querySelector('[data-play="normal"]'));
  }
  function mark(status) {
    const it = currentItem(); if (!it) return;
    store.status[it.id] = status; save();
    S.round[status === "known" ? "ok" : "no"]++;
    if (S.idx + 1 >= S.order.length) { go("summary"); return; }
    S.idx++; S.revealed = false; render();
    if (store.settings.autoplay && store.settings.dir === "ar2he") { const n = currentItem(); if (n) play(n, false, $app.querySelector('[data-play="normal"]')); }
  }

  function renderSummary() {
    const les = lesson(S.lesson); const s = stats(les);
    h(`
      <div class="top"><button class="iconbtn" data-back aria-label="חזרה"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button><h1>${esc(les.heading)} – סיכום הסבב</h1></div>
      <div class="summary"><h2>${S.round.ok + S.round.no === S.order.length ? "כל הכבוד, סיימת את הסבב" : "סיכום"}</h2>
        <div class="nums"><div class="ok">${S.round.ok}<span>ידעתי</span></div><div class="no">${S.round.no}<span>לא ידעתי</span></div></div>
        <p style="color:var(--muted);margin:0">בסך הכול בחבילה הזו: ידעתי ${s.ok} מתוך ${s.total}.</p>
        <div class="stack">
          ${s.ok < s.total ? `<button class="primary" data-start="unknown">חזרה על מה שלא ידעתי (${s.total - s.ok})</button>` : ""}
          <button data-start="all">שוב את כל החבילה</button>
          <button data-home><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11 12 4l8 7v9h-5v-6H9v6H4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg> לדף הראשי</button>
        </div></div>`);
    $app.querySelector("[data-back]").onclick = () => openLessonMenu(les.key);
    $app.querySelector("[data-home]").onclick = () => go("home");
    $app.querySelectorAll("[data-start]").forEach(b => b.onclick = () => startLesson(les.key, b.dataset.start));
  }

  function renderList() {
    const les = lesson(S.lesson);
    h(`
      <div class="top"><button class="iconbtn" data-back aria-label="חזרה"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <div style="flex:1;min-width:0"><h1>${esc(les.heading)} – רשימת המילים</h1><div class="sub">${les.items.length} מילים · לחיצה על הרמקול משמיעה</div></div></div>
      <div class="wordlist">${les.items.map(it => `
        <div class="word"><div class="n">${les.kind === "lesson" ? esc(it.n) : les.items.indexOf(it) + 1}<div class="st ${store.status[it.id] || ""}"></div></div>
          <div class="w"><div class="tl">${esc(it.tl)}</div><div class="ar" lang="ar">${esc(it.ar)}</div><div class="he">${esc(it.he)}</div>${rootRow(it)}${metaRow(it)}</div>
          ${trackFor(it) ? `<button data-id="${esc(it.id)}" aria-label="השמעה" title="${trackFor(it) === it.teacher ? "קול המורה" : "קול מחשב"}"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>` : "<span></span>"}</div>`).join("")}</div>`);
    $app.querySelector("[data-back]").onclick = () => openLessonMenu(les.key);
    $app.querySelectorAll("[data-id]").forEach(b => b.onclick = () => play(les.items.find(x => x.id === b.dataset.id), false, b));
    // export hook: hand over every row
    addEventListener("claude:export", e => e.detail.setRows(".wordlist", les.items.map(it => ({ "#": it.n, "ערבית (תעתיק)": it.tl, "ערבית": it.ar, "עברית": it.he, "שורש": it.root ? it.root.he : "", "שמישות": it.use || "", "חלק דיבר": it.pos || "", "סקטור": (it.sectors || []).map(x => SECTORS[x] || x).join(", "), "מצב": store.status[it.id] || "" }))));
  }

  // ---------- keyboard ----------
  addEventListener("keydown", e => {
    if (S.screen !== "cards") return;
    if (e.key === " " || e.key === "Enter") { e.preventDefault(); if (!S.revealed) reveal(); }
    else if (e.key === "ArrowRight" && S.revealed) mark("known");
    else if (e.key === "ArrowLeft" && S.revealed) mark("unknown");
    else if (e.key.toLowerCase() === "r") { const it = currentItem(); if (it) recordAnswer(it); }
    else if (e.key.toLowerCase() === "p") { const it = currentItem(); if (it) play(it, false, $app.querySelector('[data-play="normal"]')); }
  });

  // ---------- boot ----------
  function start(saved) {
    (INLINE ? Promise.resolve(INLINE.vocab) : fetch("vocab.json").then(r => r.json())).then(d => {
      DATA = d; DECKS = null;
      if (saved && saved.S && saved.S.screen && (saved.S.screen === "home" || lesson(saved.S.lesson))) {
        S = Object.assign(S, saved.S); if (saved.settings) store.settings = Object.assign(store.settings, saved.settings);
        if (S.screen === "menu") { openLessonMenu(S.lesson); return; }
        if (S.screen === "cards" && !currentItem()) S.screen = "home";
      } else {
        const m = /^#((?:lesson|use|verb)-\d+|sec-[a-z]+)$/.exec(location.hash);
        if (m && lesson(m[1])) { openLessonMenu(m[1]); return; }
      }
      render();
    }).catch(() => { $app.innerHTML = '<p>לא הצלחתי לטעון את רשימת המילים (vocab.json).</p>'; });
  }
  addEventListener("hashchange", () => {
    const m = /^#((?:lesson|use|verb)-\d+|sec-[a-z]+)$/.exec(location.hash);
    if (m && lesson(m[1]) && S.lesson !== m[1]) openLessonMenu(m[1]);
    else if (!location.hash && S.screen !== "home") go("home");
  });
  if (window.claude?.hot?.ready) window.claude.hot.ready(start); else start(window.claude?.hot?.data ?? {});
})();
