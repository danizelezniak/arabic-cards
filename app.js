/* כרטיסיות אוצר מילים – ערבית מדוברת. נתונים: vocab.json, שמע: audio/<id>.mp3 */
(function () {
  "use strict";
  const STORE_KEY = "arabic-flashcards-v1";
  const $app = document.getElementById("app");
  let DATA = null;            // {sessions:[{n,title,count,items:[...]}]}
  let store = load();         // {status:{id:"known"|"unknown"}, settings:{...}, srs:{id:{d,i,e,r,l,t}}}
  let S = {                   // volatile session state (also kept by claude.hot)
    screen: "home", lesson: null, order: [], idx: 0, revealed: false,
    filter: "all", round: { ok: 0, no: 0 }, view: "cards"
  };
  const defaults = { dir: "he2ar", shuffle: true, autoplay: true, voice: "teacher" };
  store.settings = Object.assign({}, defaults, store.settings || {});
  store.srs = store.srs || {};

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
  window.__fc = { buffers, elements, srs: { schedule, nextInterval, srsOf, dueList, dayStr, daysUntil, store: () => store } };

  // ---------- helpers ----------
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function toast(msg) {
    let t = document.querySelector(".toast");
    if (!t) { t = document.createElement("div"); t.className = "toast"; document.body.appendChild(t); }
    t.textContent = msg; t.classList.add("show");
    clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove("show"), 1800);
  }
  // ---------- spaced repetition (SM-2 style, three grades: again / hard / good) ----------
  // store.srs[id] = { d: "YYYY-MM-DD" next review, i: interval in days, e: ease factor, r: successes in a row, l: lapses, t: last review }
  // A word marked "לא ידעתי" before this existed (status unknown, no record) counts as due today.
  const DAY = 86400000;
  function dayStr(offset) { const d = new Date(Date.now() + (offset || 0) * DAY); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function daysUntil(ds) { const p = String(ds || "").split("-").map(Number); if (p.length !== 3 || p.some(isNaN)) return 0; const t = new Date(); return Math.round((new Date(p[0], p[1] - 1, p[2]) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / DAY); }
  function srsOf(id) { return store.srs[id] || (store.status[id] === "unknown" ? { d: dayStr(0), i: 0, e: 2.5, r: 0, l: 0 } : null); }
  function nextInterval(rec, grade) {
    const r = rec || { i: 0, e: 2.5, r: 0, l: 0 };
    if (grade === "again") return 0;
    if (grade === "hard") return r.r === 0 ? 1 : Math.max(r.i + 1, Math.round(r.i * 1.2));
    return r.r === 0 ? 1 : r.r === 1 ? 3 : Math.min(365, Math.round(r.i * r.e));
  }
  function schedule(id, grade) {
    const r = Object.assign({ i: 0, e: 2.5, r: 0, l: 0 }, srsOf(id) || {});
    let i = nextInterval(r, grade);
    if (grade === "again") { r.e = Math.max(1.3, r.e - 0.2); r.r = 0; r.l++; }
    else { if (grade === "hard") r.e = Math.max(1.3, r.e - 0.15); r.r++; }
    if (i >= 7) { const f = Math.floor(i * 0.08); i += Math.floor(Math.random() * (2 * f + 1)) - f; }   // spread reviews a little
    r.i = i; r.d = dayStr(i); r.t = dayStr(0);
    store.srs[id] = r; return r;
  }
  function ivlLabel(n) { return n <= 0 ? "שוב היום" : n === 1 ? "מחר" : n < 7 ? n + " ימים" : n < 11 ? "שבוע" : n < 25 ? Math.round(n / 7) + " שבועות" : n < 45 ? "חודש" : n < 330 ? Math.round(n / 30) + " חודשים" : "שנה"; }
  const GRADES = [["again", "✗ לא ידעתי"], ["hard", "≈ בקושי"], ["good", "✓ ידעתי"]];
  function dueList(when) {   // when 0: due today or overdue; when 1: due tomorrow
    if (!DECKS) buildDecks();
    const out = [];
    ALL.forEach((it, id) => { const r = srsOf(id); if (!r) return; const n = daysUntil(r.d); if (when === 0 ? n <= 0 : n === when) out.push({ it, n }); });
    return out.sort((a, b) => a.n - b.n || (b.it.use || 0) - (a.it.use || 0)).map(x => x.it);
  }
  function tracked() { if (!DECKS) buildDecks(); let n = 0; ALL.forEach((it, id) => { if (srsOf(id)) n++; }); return n; }
  function reviewDeck(fresh) {
    if (!DECKS) buildDecks();
    if (fresh || !DECKS.review) {
      const items = dueList(0);
      DECKS.review = { key: "review", kind: "review", n: 0, badge: "↻", heading: "חזרה יומית", title: items.length ? items.length + " מילים שהגיע זמנן לחזרה, מכל החבילות" : "אין מילים לחזרה היום", items };
    }
    return DECKS.review;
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
    ALL = new Map(all.map(it => [it.id, it]));
    buildLinkDecks(all);
    buildConjDecks();
  }
  // ---------- decks of the conjugation lesson (vocab.conj, flashcards_conj.py) ----------
  function buildConjDecks() {
    // one topic per lesson (DATA.conj[i]); every deck carries topic = the lesson number, the home screen shows one topic at a time
    (DATA.conj || []).forEach(L => {
      const allForms = [], T = L.n;
      DECKS["conj-guide-" + L.n] = { key: "conj-guide-" + L.n, kind: "conj", topic: T, n: 0, badge: "📖", heading: "איך זה עובד ואיך מתרגלים", title: (L.topic || L.title) + " · ההסבר של המורה, הכללים מהספר (עמ׳ " + L.pages + ") וסדר התרגול המומלץ", items: [], guide: L, unit: "" };
      L.verbs.forEach((v, i) => {
        v.items.forEach(it => { ALL.set(it.id, it); allForms.push(it); });
        DECKS["conj-v-" + L.n + "-" + v.key] = { key: "conj-v-" + L.n + "-" + v.key, kind: "conj", topic: T, n: i + 1, heading: v.heading || ("נטיית " + v.tl + " – " + v.he), title: v.subtitle || (v.items.length + " צורות: 8 גופים, בלי ב׳ ועם ב׳ · משקל " + v.pattern), items: v.items, unit: "צורות", verb: v, ordered: true };
      });
      // "here is a verb, conjugate it" (Dani, 26.12.2026): one exercise per verb and conjugation type; the wide subject × object
      // table gives one exercise per subject. The learner says every form aloud, flips, and checks against the table with audio.
      const drills = [];
      L.verbs.filter(v => v.key !== "ex").forEach(v => {
        const KINDS = v.kinds || L.kinds, PERSONS = v.persons || L.persons;
        const kindKeys = Object.keys(KINDS).filter(k => v.items.some(it => it.kind === k));
        const grouped = v.layout === "grouped" || kindKeys.length > 3;
        const groups = grouped
          ? PERSONS.map(p => ({ key: p.p, title: p.he + " " + p.tl, hint: "לכל המושאים", items: v.items.filter(it => it.p === p.p), labels: it => it.kind_label }))
          : kindKeys.map(k => ({ key: k, title: KINDS[k].label, hint: KINDS[k].hint || "", items: v.items.filter(it => it.kind === k), labels: it => it.person_he }));
        groups.filter(g => g.items.length >= 3).forEach(g => {
          const it = { id: "c" + L.n + "-drill-" + v.key + "-" + g.key, group: "conj", ctype: "drill", n: drills.length + 1, verb: v.key, verb_tl: v.tl, verb_he: v.he, verb_ar: v.ar || "", inf_he: v.inf_he,
            heading: v.heading || ("נטיית " + v.tl), sub: g.title, hint: g.hint, he: v.tl + " – " + v.he, tl: v.tl, ar: "", conf: v.conf || "high",
            forms: g.items.map(x => x.id), prompts: g.items.map(g.labels), rowLabel: g.labels, audio: null, teacher: null };
          drills.push(it); ALL.set(it.id, it);
        });
      });
      if (drills.length) DECKS["conj-drill-" + L.n] = { key: "conj-drill-" + L.n, kind: "conj", topic: T, n: L.verbs.length + 0.5, badge: "✍", heading: "תרגיל: הנה פועל – הטו אותו", title: drills.length + " תרגילים: בכל אחד פועל אחד וסוג נטייה אחד. אומרים בקול את כל הצורות, הופכים ובודקים מול הטבלה עם השמע", items: drills, unit: "תרגילים" };
      DECKS["conj-mix-" + L.n] = { key: "conj-mix-" + L.n, kind: "conj", topic: T, n: L.verbs.length + 1, badge: "⇄", heading: L.mix_title || "ערבוב כל הפעלים", title: allForms.length + " צורות מכל הטבלאות בסדר אקראי – הבדיקה האמיתית", items: allForms, unit: "צורות", always_shuffle: true };
      if (L.negation && L.negation.items.length) { L.negation.items.forEach(it => ALL.set(it.id, it)); DECKS["conj-neg-" + L.n] = { key: "conj-neg-" + L.n, kind: "conj", topic: T, n: L.verbs.length + 2, badge: "✗", heading: "שלילה", title: L.negation.rule, items: L.negation.items, unit: "צורות" }; }
      if (L.sentences && L.sentences.length) { L.sentences.forEach(it => ALL.set(it.id, it));
        DECKS["conj-sent-" + L.n] = { key: "conj-sent-" + L.n, kind: "conj", topic: T, n: L.verbs.length + 3, badge: "💬", heading: L.sentences_title || "משפטים לתרגול", title: L.sentences.length + " משפטים מהספר (עמ׳ " + L.pages + ") בקול המורה", items: L.sentences, unit: "משפטים" }; }
      if (L.dialog && L.dialog.length) { L.dialog.forEach(it => ALL.set(it.id, it));
        DECKS["conj-dlg-" + L.n] = { key: "conj-dlg-" + L.n, kind: "conj", topic: T, n: L.verbs.length + 4, badge: "🗣", heading: L.dialog_title || "דו־שיח", title: L.dialog.length + " שורות של הדו־שיח מהספר, כל שורה בערבית ואז בעברית, בקול המורה", items: L.dialog, unit: "משפטים", ordered: true }; }
      (L.extras || []).forEach((x, i) => { x.items.forEach(it => ALL.set(it.id, it));
        DECKS["conj-x-" + L.n + "-" + x.key] = { key: "conj-x-" + L.n + "-" + x.key, kind: "conj", topic: T, n: L.verbs.length + 5 + i, badge: x.badge || "•", heading: x.heading, title: x.title || "", items: x.items, unit: x.unit || "משפטים", ordered: !!x.ordered };
        // the question words also get their own section under the vocabulary area (Dani, 26.12.2026)
        if (x.key === "qwords") DECKS["qw-" + L.n] = { key: "qw-" + L.n, kind: "qw", n: L.n, heading: "מילות שאלה · מפגש " + L.n, title: x.items.length + " מילות שאלה עם הדוגמאות מהספר (עמ׳ " + L.pages.split("–")[0] + " ואילך) · המורה אומרת את המילה, את הדוגמאות ואת העברית", items: x.items, unit: "מילים", ordered: true }; });
    });
  }
  // ---------- decks built from word relations (vocab.links, flashcards_links.py) ----------
  const GT = 25;                         // groups per deck
  let ALL = new Map();                   // id -> item (also pseudo-items of the group decks)
  function findItem(id) { return ALL.get(id) || null; }
  function chunk(n) { return n ? Math.ceil(n / Math.ceil(n / GT)) : GT; }   // even deck sizes: 76 → 4×19, not 25+25+25+1
  function tiers(list, prefix, kind, heading, title, unit) {
    const big = list.length > TIER;
    for (let t = 0; t * TIER < list.length; t++) {
      const items = list.slice(t * TIER, (t + 1) * TIER), a = t * TIER + 1, b = t * TIER + items.length;
      DECKS[prefix + (t + 1)] = { key: prefix + (t + 1), kind, n: t + 1, unit, heading: heading + (big ? " · " + a + "–" + b : ""), title: title(items.length, a, b), items };
    }
  }
  function buildLinkDecks(all) {
    const L = DATA.links || {};
    // synonyms: one meaning, several different Arabic words → one pseudo-item per group
    const groups = (L.syn || []).map((g, i) => {
      const members = g.members.map(findItem).filter(Boolean);
      return { id: "syn-" + (i + 1), group: "syn", n: i + 1, he: g.he, members, note: g.note || "", use: Math.max(0, ...members.map(m => m.use || 0)) };
    }).filter(g => g.members.length > 1);
    groups.forEach(g => ALL.set(g.id, g));
    const gs = chunk(groups.length);
    for (let t = 0; t * gs < groups.length; t++) {
      const items = groups.slice(t * gs, (t + 1) * gs), a = t * gs + 1, b = t * gs + items.length;
      DECKS["syn-" + (t + 1)] = { key: "syn-" + (t + 1), kind: "syn", n: t + 1, unit: "קבוצות", heading: "מילים נרדפות" + (groups.length > GT ? " · " + a + "–" + b : ""),
        title: items.length + " קבוצות של מילים שונות בערבית עם אותה משמעות", items };
    }
    // more than one meaning: the word on the front, all its meanings on the back
    const recs = (L.homo || []).map(h => {
      const it = findItem(h.id); if (!it) return null;
      return { id: "homo-" + h.id, group: "homo", item: it, n: it.n, page: it.page, kind: h.kind || "same", others: h.others || [], note: h.note || "",
        pair: h.pair_id ? findItem(h.pair_id) : null, pair_ar: h.pair_ar, pair_tl: h.pair_tl, pair_he: h.pair_he, use: it.use || 0, _i: it._i };
    }).filter(Boolean).sort(byUse);
    recs.forEach(r => ALL.set(r.id, r));
    const rs = chunk(recs.length);
    for (let t = 0; t * rs < recs.length; t++) {
      const items = recs.slice(t * rs, (t + 1) * rs), a = t * rs + 1, b = t * rs + items.length;
      DECKS["homo-" + (t + 1)] = { key: "homo-" + (t + 1), kind: "homo", n: t + 1, heading: "מילה אחת, כמה משמעויות" + (recs.length > GT ? " · " + a + "–" + b : ""),
        title: items.length + " מילים שיש להן יותר ממשמעות אחת, או שנבדלות ממילה אחרת רק בתנועות", items };
    }
    // Hebrew look-alikes: same/close meaning in tiers, false friends in their own deck
    const cogs = all.filter(it => it.cog && it.cog.he_like).sort(byUse);
    tiers(cogs.filter(it => it.cog.relation !== "false"), "cog-", "cog", "דומה לעברית", (n, a, b) => n + " מילים שדומות למילה עברית עם אותה משמעות (או קרובה), מהשמישה ביותר");
    const fals = cogs.filter(it => it.cog.relation === "false");
    if (fals.length) DECKS["cog-false"] = { key: "cog-false", kind: "cog", n: 99, badge: "⚠", heading: "דומה לעברית, אבל משמעות אחרת", title: fals.length + " מילים שנשמעות כמו מילה עברית, והמשמעות שלהן שונה – זהירות", items: fals };
  }
  // the real word behind a card: a group's first member, a multi-meaning record's word, or the item itself
  function primary(it) { return !it ? null : it.group === "syn" ? it.members[0] : it.group === "homo" ? it.item : it; }
  function frontIsArabic(it) { return !!it && (it.group === "homo" || store.settings.dir === "ar2he"); }
  function lesson(k) { if (!DECKS) buildDecks(); if (typeof k === "number") k = "lesson-" + k; if (k === "review") return reviewDeck(); return DECKS[k] || null; }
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
    const les = n === "review" ? reviewDeck(true) : lesson(n); if (!les) return; n = les.key;
    let items = les.items;
    if (filter === "unknown") items = items.filter(it => store.status[it.id] !== "known");
    if (!items.length) { toast(les.kind === "review" ? "אין מילים לחזרה היום" : "אין כאן מילים לתרגול"); if (!les.items.length) return; items = les.items; filter = "all"; }
    let order = items.map(it => it.id);
    if ((store.settings.shuffle && (les.kind === "lesson" || (les.kind === "conj" && !les.ordered))) || les.kind === "review" || les.always_shuffle) order = shuffled(order);
    go("cards", { lesson: n, order, idx: 0, revealed: false, filter, round: { ok: 0, no: 0 }, again: {}, view: "cards" });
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
    // two areas: vocabulary (all the word decks, chosen by the row of mode buttons) and conjugation (its own decks)
    const hasConj = deckList("conj").length > 0;
    const area = hasConj && (st.area === "conj" || (!st.area && st.mode === "conj")) ? "conj" : "vocab";
    const vocabMode = st.mode && st.mode !== "conj" && deckList(st.mode).length ? st.mode : "lesson";
    const mode = area === "conj" ? "conj" : vocabMode;
    const MODES = [["lesson", "לפי שיעורים", "המילים לפי המפגשים בספר."],
      ["use", "הכי שמיש", "כל המילים מדורגות לפי כמה הן שימושיות בשיחה יומיומית, מהשמישה ביותר. כל חבילה 50 מילים."],
      ["sec", "לפי סקטור", "כל סקטור מסודר מהמילה השמישה ביותר לפחות שמישה."],
      ["verb", "פעלים", "רק הפעלים מכל המפגשים, מהשמיש ביותר לפחות שמיש."],
      ["qw", "מילות שאלה", "מילות השאלה לפי מפגש, עם הדוגמאות מהספר ובקול המורה: מה, למה, כמה, איזה, איך, מתי, מי, איפה, לאן…"],
      ["syn", "נרדפות", "קבוצות של מילים שונות בערבית עם אותה משמעות. בכרטיס רואים את המשמעות בעברית ומנסים להיזכר בכל המילים."],
      ["homo", "כמה משמעויות", "מילים בערבית שיש להן יותר ממשמעות אחת, וזוגות מילים שנבדלים רק בתנועות. בכרטיס רואים את המילה ומנסים להיזכר בכל המשמעויות."],
      ["cog", "דומה לעברית", "מילים שדומות למילה עברית: אותו שורש שמי או מילה שאולה. חבילה נפרדת לחברים כוזבים: נשמע כמו מילה עברית, אבל המשמעות אחרת."]];
    const topics = (DATA.conj || []);
    const topic = topics.find(L => String(L.n) === String(st.conjTopic)) || topics[0] || null;
    const modes = MODES.filter(m => m[0] === "lesson" || deckList(m[0]).length);
    const decks = (area === "conj" ? deckList("conj").filter(d => topic && d.topic === topic.n) : deckList(mode)).sort((a, b) => mode === "sec" ? b.items.length - a.items.length : a.n - b.n);
    h(`
      <div class="hero"><h1>כרטיסיות ערבית מדוברת</h1>
      <p>אוצר המילים של «לדבר בגובה העיניים» – חלק א׳, לפי מפגש. רואים מילה, נזכרים, הופכים, ומסמנים.</p></div>
      <div class="opts">
        <button class="chip ${st.dir === "he2ar" ? "on" : ""}" data-set="dir" data-val="he2ar">עברית ← ערבית</button>
        <button class="chip ${st.dir === "ar2he" ? "on" : ""}" data-set="dir" data-val="ar2he">ערבית ← עברית</button>
        <button class="chip ${st.shuffle ? "on" : ""}" data-toggle="shuffle">ערבוב</button>
        <button class="chip ${st.autoplay ? "on" : ""}" data-toggle="autoplay"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg> השמעה אוטומטית</button>
      </div>
      ${reviewPanel()}
      ${hasConj ? `<div class="areas" role="tablist" aria-label="מה מתרגלים"><button class="area ${area === "vocab" ? "on" : ""}" data-area="vocab"><span class="aic">📚</span>אוצר מילים</button><button class="area ${area === "conj" ? "on" : ""}" data-area="conj"><span class="aic">🔁</span>הטיות</button></div>` : ""}
      ${area === "conj" ? `<div class="modes" role="tablist" aria-label="נושא ההטיה">${topics.map(L => `<button class="mode topic ${topic && L.n === topic.n ? "on" : ""}" data-topic="${L.n}">${esc(L.topic || L.title)}<small>מפגש ${L.n}</small></button>`).join("")}</div>
        <p class="modehint">${esc(topic ? topic.hint || topic.title : "")}</p>` : modes.length > 1 ? `<div class="modes" role="tablist" aria-label="סדר המילים">${modes.map(m => `<button class="mode ${mode === m[0] ? "on" : ""}" data-mode="${m[0]}">${m[1]}</button>`).join("")}</div>
        <p class="modehint">${esc((modes.find(m => m[0] === mode) || MODES[0])[2])}</p>` : ""}
      <div class="lessons">${decks.map(les => {
        const s = stats(les);
        return `<button class="lesson" data-lesson="${esc(les.key)}">
          <div class="num ${les.kind}">${les.badge || (les.kind === "sec" ? s.total : les.n)}</div>
          <div class="body"><div class="name">${les.kind === "lesson" ? "מפגש " + les.n + " · " + esc(les.title) : esc(les.heading)}</div>
          <div class="meta">${les.guide ? "הסבר, כללים וסדר התרגול · " + les.guide.guide.filter(b => b.audio && b.audio.length).length + " קטעים בקול המורה" : (les.kind === "sec" ? "" : s.total + " " + (les.unit || "מילים")) + (teacherCount(les) ? " · קול המורה" : "") + " · ידעתי " + s.ok + " · לא ידעתי " + s.no + (s.seen ? "" : " · עוד לא התחלת")}</div>
          <div class="bar"><div class="ok" style="width:${100 * s.ok / (s.total || 1)}%"></div><div class="no" style="width:${100 * s.no / (s.total || 1)}%"></div></div></div>
          <div class="chev"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div></button>`;
      }).join("")}</div>
      <div class="foot">הקול: ${esc(DATA.voice_label || "קול סינתטי (Azure, ניב ירדני)")}. ההתקדמות נשמרת בדפדפן הזה בלבד. <button class="chip" data-reset>איפוס ההתקדמות</button></div>`);
    $app.querySelectorAll("[data-lesson]").forEach(b => b.onclick = () => openLessonMenu(b.dataset.lesson));
    const rv = $app.querySelector("[data-review]"); if (rv) rv.onclick = () => startLesson("review", "all");
    $app.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => { store.settings.mode = b.dataset.mode; store.settings.area = "vocab"; save(); render(); });
    $app.querySelectorAll("[data-area]").forEach(b => b.onclick = () => { store.settings.area = b.dataset.area; save(); render(); });
    $app.querySelectorAll("[data-topic]").forEach(b => b.onclick = () => { store.settings.conjTopic = b.dataset.topic; save(); render(); });
    $app.querySelectorAll("[data-set]").forEach(b => b.onclick = () => { store.settings[b.dataset.set] = b.dataset.val; save(); render(); });
    $app.querySelectorAll("[data-toggle]").forEach(b => b.onclick = () => { store.settings[b.dataset.toggle] = !store.settings[b.dataset.toggle]; save(); render(); });
    const r = $app.querySelector("[data-reset]"); if (r) r.onclick = () => { if (r.dataset.armed) { store.status = {}; store.srs = {}; if (DECKS) DECKS.review = null; save(); render(); toast("ההתקדמות אופסה"); } else { r.dataset.armed = "1"; r.textContent = "בטוח? לחצו שוב לאיפוס"; } };
  }

  function reviewPanel() {
    const due = dueList(0).length, tmrw = dueList(1).length, trk = tracked();
    const meta = trk
      ? `היום לחזרה <b>${due}</b> · מחר <b>${tmrw}</b> · במעקב ${trk} מילים`
      : "כל מילה שתסמן בכרטיסים נכנסת למעקב וחוזרת אליך בדיוק כשהיא עומדת להישכח: מחר, אחרי שלושה ימים, שבוע, חודש.";
    return `<div class="review ${due ? "has" : ""}"><div class="rtxt"><div class="rtitle">↻ חזרה יומית</div><div class="rmeta">${meta}</div></div>
      <button class="rbtn" data-review ${due ? "" : "disabled"}>${due ? "התחל חזרה (" + due + ")" : trk ? "אין מה לחזור היום" : "עוד אין מילים"}</button></div>`;
  }

  function openLessonMenu(n) {
    const les = lesson(n); if (!les) { go("home"); return; } n = les.key; const s = stats(les);
    if (les.guide) { renderGuide(les); return; }
    const unitAll = les.unit === "קבוצות" ? "כל הקבוצות" : les.unit === "צורות" ? "כל הצורות" : les.unit === "משפטים" ? "כל המשפטים" : les.unit === "תרגילים" ? "כל התרגילים" : "כל המילים";
    h(`
      <div class="top"><button class="iconbtn" data-back aria-label="חזרה"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <div style="flex:1;min-width:0"><h1>${esc(les.heading)}</h1><div class="sub">${esc(les.title)}</div></div></div>
      <div class="summary"><h2>${s.total} ${les.unit || "מילים"}</h2>
        <div class="nums"><div class="ok">${s.ok}<span>ידעתי</span></div><div class="no">${s.no}<span>לא ידעתי</span></div><div>${s.total - s.seen}<span>עוד לא נבחנו</span></div></div>
        <div class="stack">
          <button class="primary" data-start="all">תרגול ${unitAll}</button>
          <button data-start="unknown" ${s.ok === s.total ? "disabled" : ""}>רק מה שעוד לא ידעתי (${s.total - s.ok})</button>
          <button data-list>${les.verb ? "טבלת הנטייה עם שמע" : les.unit === "משפטים" ? "כל המשפטים עם שמע" : les.unit === "תרגילים" ? "רשימת התרגילים" : "רשימת המילים עם שמע"}</button>
        </div></div>`);
    $app.querySelector("[data-back]").onclick = () => go("home");
    $app.querySelectorAll("[data-start]").forEach(b => b.onclick = () => startLesson(n, b.dataset.start));
    $app.querySelector("[data-list]").onclick = () => go("list", { lesson: n });
    S.lesson = n; S.screen = "menu";
    try { history.replaceState(null, "", location.pathname + location.search + "#" + n); } catch (e) { }
    window.claude?.hot?.snapshot?.(snapshot);
  }

  // the reading screen of the conjugation lesson: the teacher's explanation, the rules, how to practice
  function renderGuide(les) {
    const L = les.guide;
    h(`
      <div class="top"><button class="iconbtn" data-back aria-label="חזרה"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <div style="flex:1;min-width:0"><h1>${esc(L.topic || L.title)}</h1><div class="sub">מפגש ${L.n} · ${esc(les.heading)}</div></div></div>
      <div class="guide">${L.guide.map(b => `<section class="gblock ${b.proverb ? "proverb" : ""}" id="g-${esc(b.id)}"><h2>${esc(b.title)}</h2>
        ${(b.text || []).map((t, i) => `<p class="${b.proverb && i === 0 ? "tl big" : ""}">${esc(t)}</p>`).join("")}
        ${b.steps ? `<ol class="steps">${b.steps.map(x => `<li>${esc(x)}</li>`).join("")}</ol>` : ""}
        ${(b.audio || []).map((a, i) => `<button class="gaudio" data-gplay="${esc(b.id)}:${i}">${SPK} ${esc(a.label)}</button>`).join("")}
        </section>`).join("")}
      <div class="stack"><button class="primary" data-go="conj-v-${L.n}-${esc(L.verbs[0].key)}">להתחיל: ${esc(L.verbs[0].heading || "נטיית " + L.verbs[0].tl)}</button></div></div>`);
    $app.querySelector("[data-back]").onclick = () => go("home");
    $app.querySelectorAll("[data-gplay]").forEach(b => b.onclick = () => { const [id, i] = b.dataset.gplay.split(":"); const blk = L.guide.find(x => x.id === id); play(blk.audio[+i], false, b); });
    $app.querySelectorAll("[data-go]").forEach(b => b.onclick = () => openLessonMenu(b.dataset.go));
    S.lesson = les.key; S.screen = "menu";
    try { history.replaceState(null, "", location.pathname + location.search + "#" + les.key); } catch (e) { }
    window.claude?.hot?.snapshot?.(snapshot);
  }
  // the paradigm of one verb as a table: persons × (without ב׳ / with ב׳ / with מ׳), a speaker per cell
  function renderTable(les) {
    const v = les.verb, L = (DATA.conj || []).find(x => x.verbs.includes(v)) || DATA.conj[0];
    const KINDS = v.kinds || L.kinds, PERSONS = v.persons || L.persons;
    const kinds = Object.keys(KINDS).filter(k => v.items.some(it => it.kind === k));
    const grouped = v.layout === "grouped" || kinds.length > 3;   // wide tables (e.g. subject × object) go one group of rows per person
    const cell = it => it ? `<td><div class="tl">${esc(it.tl)}</div><div class="ar" lang="ar">${esc(it.ar)}</div>${spkBtn(it)}</td>` : "<td></td>";
    const grid = `<table class="conjtable"><thead><tr><th></th>${kinds.map(k => `<th>${esc(KINDS[k].label)}</th>`).join("")}</tr></thead><tbody>
      ${PERSONS.map(p => `<tr><th>${esc(p.he)}<div class="ptl">${esc(p.tl)}</div></th>${kinds.map(k => cell(v.items.find(it => it.p === p.p && it.kind === k))).join("")}</tr>`).join("")}</tbody></table>`;
    const groups = `<table class="conjtable grouped"><tbody>${PERSONS.map(p => { const rows = kinds.map(k => v.items.find(it => it.p === p.p && it.kind === k)).filter(Boolean); return rows.length ? `<tr class="grp"><th colspan="2">${esc(p.he)} <span class="ptl">${esc(p.tl)}</span></th></tr>` + rows.map(it => `<tr><th>${esc(KINDS[it.kind].label)}</th>${cell(it)}</tr>`).join("") : ""; }).join("")}</tbody></table>`;
    h(`
      <div class="top"><button class="iconbtn" data-back aria-label="חזרה"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <div style="flex:1;min-width:0"><h1>${esc(v.heading || "נטיית " + v.tl + " – " + v.he)}</h1><div class="sub">${v.pattern ? "משקל " + esc(v.pattern) + " · " : ""}${esc(v.source || "")}</div></div></div>
      ${v.note ? `<p class="vnote">${esc(v.note)}</p>` : ""}
      ${grouped ? groups : grid}
      <div class="hint">${kinds.filter(k => KINDS[k].hint).map(k => esc(KINDS[k].label) + ": " + esc(KINDS[k].hint)).join(" · ")}<br>לחיצה על הרמקול משמיעה (${v.items.some(it => it.teacher) ? "קול המורה; לצורות בלי הקלטה – קול מחשב" : "קול מחשב"}).</div>`);
    $app.querySelector("[data-back]").onclick = () => openLessonMenu(les.key);
    $app.querySelectorAll("[data-id]").forEach(b => b.onclick = () => play(findItem(b.dataset.id), false, b));
  }

  function currentItem() {
    const les = lesson(S.lesson); if (!les) return null;
    const id = S.order[S.idx]; return les.items.find(it => it.id === id) || null;
  }

  function renderCards() {
    const les = lesson(S.lesson), it = currentItem();
    if (!les || !it) { go("summary"); return; }
    const total = S.order.length, pos = S.idx + 1;
    const { front, back, doubt, label } = cardFaces(it);
    h(`
      <div class="top"><button class="iconbtn" data-back aria-label="חזרה"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <h1>${esc(les.heading)}${S.filter === "unknown" ? " · חזרה על מה שלא ידעתי" : ""}</h1>
        <button class="iconbtn" data-list title="רשימת המילים"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button></div>
      <div class="prog"><span>${pos} / ${total}</span><div class="bar"><div class="ok" style="width:${100 * S.round.ok / total}%"></div><div class="no" style="width:${100 * S.round.no / total}%"></div></div><span>✓ ${S.round.ok} · ✗ ${S.round.no}</span></div>
      <div class="card" data-card tabindex="0">
        <div class="label">${S.revealed ? "תשובה" : label}</div>
        <div class="page">${it.page ? "עמ׳ " + esc(it.page) + " · " : ""}${it.group === "syn" ? "קבוצה " : "#"}${esc(it.n)}</div>
        ${S.revealed ? back + doubt : front}
        ${recRow(it)}
      </div>
      ${S.revealed
        ? `<div class="actions grade">${GRADES.map(g => `<button class="btn-${g[0]}" data-mark="${g[0]}">${g[1]}<small>${ivlLabel(nextInterval(srsOf(it.id), g[0]))}</small></button>`).join("")}</div>`
        : `<div class="actions"><button class="btn-reveal" data-reveal>הצג תשובה</button></div>`}
      <div class="hint">אפשר ללחוץ על הכרטיס כדי להפוך · מקשים: רווח = הפוך, חץ ימינה = ידעתי, חץ למטה = בקושי, חץ שמאלה = לא ידעתי</div>`);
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
    const nxt = primary(les.items.find(x => x.id === S.order[S.idx + 1])); if (nxt) preload(nxt);
    // swipe left/right after reveal
    let x0 = null;
    card.ontouchstart = e => { x0 = e.touches[0].clientX; };
    card.ontouchend = e => { if (x0 == null || !S.revealed) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (dx > 70) mark("good"); else if (dx < -70) mark("again"); };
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
    if ((!SR && !canRecord) || (it.group && it.group !== "conj") || !it.ar) return "";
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
  function cardFaces(it) {
    const he2ar = store.settings.dir === "he2ar";
    if (it.group === "syn") {
      const first = it.members[0];
      const members = `<div class="grp">${it.members.map(m => `<div class="gm"><div class="tl">${esc(m.tl)}</div><div class="ar" lang="ar">${esc(m.ar)}</div><div class="gmeta">${esc(m.he)}${m.use ? ` <span class="use">· שמישות ${m.use}/10</span>` : ""}</div>${soundRow(m, true)}</div>`).join("")}</div>`;
      return {
        label: "מילים נרדפות",
        front: he2ar
          ? `<div class="he">${esc(it.he)}</div><div class="flipnote">${it.members.length} מילים שונות בערבית אומרות את זה – נסו להיזכר בכולן</div>`
          : `<div class="tl">${esc(first.tl)}</div><div class="ar" lang="ar">${esc(first.ar)}</div>${soundRow(first, true)}<div class="flipnote">מה זה אומר, ואיזו מילה נוספת אומרת אותו דבר?</div>`,
        back: `<div class="he small">${esc(it.he)}</div>${members}${it.note ? `<div class="gnote">${esc(it.note)}</div>` : ""}`, doubt: "" };
    }
    if (it.group === "homo") {
      const w = it.item, word = `<div class="tl">${esc(w.tl)}</div><div class="ar" lang="ar">${esc(w.ar)}</div>${soundRow(w, true)}`;
      const pair = it.pair ? `<div class="alt pair"><span class="k">≈</span><div><b>${esc(it.pair.tl)}</b> <span lang="ar">${esc(it.pair.ar)}</span> = ${esc(it.pair.he)}<div class="exs">אותן אותיות, תנועות אחרות</div></div>${soundRow(it.pair, true)}</div>`
        : it.pair_ar ? `<div class="alt pair"><span class="k">≈</span><div><b>${esc(it.pair_tl || "")}</b> <span lang="ar">${esc(it.pair_ar)}</span> = ${esc(it.pair_he || "")}<div class="exs">אותן אותיות, תנועות אחרות</div></div></div>` : "";
      const alts = `<div class="alts"><div class="alt"><span class="k">1</span><div>${esc(w.he)}</div></div>${it.others.map((o, i) => `<div class="alt"><span class="k">${i + 2}</span><div>${esc(o.he)}${o.ex_ar ? `<div class="exs"><span lang="ar">${esc(o.ex_ar)}</span>${o.ex_tl ? " · " + esc(o.ex_tl) : ""}${o.ex_he ? " · " + esc(o.ex_he) : ""}</div>` : ""}</div></div>`).join("")}${pair}</div>`;
      const q = it.kind === "vowel" && (it.pair || it.pair_ar) ? "יש מילה שנכתבת באותן אותיות עם תנועות אחרות. מה שתי המילים אומרות?" : "למילה הזו יש יותר ממשמעות אחת. מה הן?";
      return { label: "כמה משמעויות", front: `${word}<div class="flipnote">${q}</div>`, back: `${word}${alts}${it.note ? `<div class="gnote">${esc(it.note)}</div>` : ""}`, doubt: "" };
    }
    if (it.group === "conj") {
      if (it.ctype === "sent") {
        return { label: it.label || "משפט לתרגול", front: `${it.speaker ? `<div class="spk">${esc(it.speaker)}</div>` : ""}<div class="he sent">${esc(it.he)}</div><div class="flipnote">${it.label ? "איך אומרים את זה בערבית? ואז השוו למורה" : "אמרו את המשפט בערבית, ואז השוו למורה"}</div>`,
          back: `<div class="tl sent">${esc(it.tl)}</div>${it.ar ? `<div class="ar" lang="ar">${esc(it.ar)}</div>` : ""}<div class="he small">${esc(it.he)}</div>${it.note ? `<div class="gnote">${esc(it.note)}</div>` : ""}${soundRow(it)}${it.teacher_he ? `<div class="sound"><button data-play="he" aria-label="התרגום בקול המורה">${SPK} התרגום בקול המורה</button></div>` : ""}`, doubt: "" };
      }
      if (it.ctype === "drill") {
        const forms = it.forms.map(id => findItem(id)).filter(Boolean);
        const front = `<div class="he">${esc(it.verb_tl)}</div><div class="vinf">${esc(it.verb_he)}${it.verb_ar ? ` · <span class="ar" lang="ar">${esc(it.verb_ar)}</span>` : ""}</div>
          <div class="dask">הטו: <b>${esc(it.sub)}</b>${it.hint ? `<div class="muted">${esc(it.hint)}</div>` : ""}</div>
          <div class="dprompts">${it.prompts.map(x => `<span>${esc(x)}</span>`).join("")}</div>
          <div class="flipnote">אמרו בקול את כל ${forms.length} הצורות, ואז הפכו ובדקו</div>`;
        const back = `<div class="dhead">${esc(it.verb_tl)} · ${esc(it.sub)}</div><div class="drows">${forms.map(f => `<div class="drow"><span class="dp">${esc(it.rowLabel(f))}</span><span class="dtl">${esc(f.tl)}</span><span class="ar" lang="ar">${esc(f.ar)}</span>${trackFor(f) ? `<button data-play="normal" data-pid="${esc(f.id)}" aria-label="השמעה" title="${trackFor(f) === f.teacher ? "קול המורה" : "קול מחשב"}">${SPK}</button>` : "<span></span>"}</div>`).join("")}</div>`;
        return { label: "תרגיל נטייה", front, back, doubt: it.conf !== "high" ? `<div class="doubt">⚠ חלק מהצורות נכתבו לפי ההקלטה בלבד</div>` : "" };
      }
      const badge = `<span class="fbadge ${esc(it.kind)}">${esc(it.kind_label)}</span>`;
      const who = it.full ? `<div class="he">${esc(it.he)}</div><div class="vinf">${esc(it.person_he)} <span class="ptl">${esc(it.person_tl)}</span> · ${esc(it.inf_he)} <b>${esc(it.verb_tl)}</b></div>`
        : `<div class="he">${esc(it.person_he)} <span class="ptl">${esc(it.person_tl)}</span></div><div class="vinf">${esc(it.inf_he)} <b>${esc(it.verb_tl)}</b></div>`;
      if (it.ctype === "neg") {
        return { label: "שלילה", front: `${who}<div class="pos">בחיוב: <b>${esc(it.pos_tl)}</b></div><div class="flipnote">איך אומרים את זה בשלילה? (שתי דרכים)</div>`,
          back: `<div class="tl">${esc(it.tl)}</div><div class="alt2">או: <b>${esc(it.alt)}</b> <span class="muted">(התנועה לפני ה-ש משתנה לפי הפועל)</span></div><div class="ar" lang="ar">${esc(it.ar)}</div>${soundRow(it)}`, doubt: "" };
      }
      const cf = he2ar ? `${who}${badge}<div class="flipnote">${esc(it.kind_hint)}</div>` : `<div class="tl">${esc(it.tl)}</div><div class="ar" lang="ar">${esc(it.ar)}</div>${soundRow(it)}<div class="flipnote">איזה גוף, ואיזו צורה?</div>`;
      const cb = he2ar ? `<div class="tl">${esc(it.tl)}</div><div class="ar" lang="ar">${esc(it.ar)}</div>${badge}${soundRow(it)}` : `${who}${badge}${soundRow(it)}`;
      const cd = it.conf && it.conf !== "high" ? `<div class="doubt">⚠ הצורה הזו נכתבה לפי ההקלטה של המורה ולא אומתה מול הספר</div>` : "";
      return { label: he2ar ? "גוף + פועל" : "הצורה", front: cf, back: cb, doubt: cd };
    }
    const front = he2ar
      ? `<div class="he">${esc(it.he)}</div><div class="flipnote">איך אומרים את זה בערבית?</div>`
      : `<div class="tl">${esc(it.tl)}</div><div class="ar" lang="ar">${esc(it.ar)}</div>${soundRow(it)}<div class="flipnote">${it.cog && it.cog.relation === "false" ? "מה זה אומר? זהירות, זה לא מה שזה נשמע" : "מה זה אומר?"}</div>`;
    const back = he2ar
      ? `<div class="he small">${esc(it.he)}</div><div class="tl">${esc(it.tl)}</div><div class="ar" lang="ar">${esc(it.ar)}</div>${rootRow(it)}${cogRow(it)}${homoRow(it)}${metaRow(it)}${soundRow(it)}`
      : `<div class="tl">${esc(it.tl)}</div><div class="ar" lang="ar">${esc(it.ar)}</div><div class="he">${esc(it.he)}</div>${rootRow(it)}${cogRow(it)}${homoRow(it)}${metaRow(it)}${soundRow(it)}`;
    const doubt = (it.conf && it.conf !== "high") ? `<div class="doubt" title="${esc(it.note || "")}">⚠ התמלול של המילה הזו עוד לא אומת מול הספר${it.page ? " (עמ׳ " + esc(it.page) + ")" : ""}</div>` : "";
    return { label: he2ar ? "עברית" : "ערבית", front, back, doubt };
  }
  // "דומה לעברית" line: the Hebrew look-alike, the letter correspondence, and whether the meaning is the same
  function cogRow(it) {
    const c = it.cog; if (!c || !c.he_like) return "";
    const lbl = c.relation === "false" ? "נשמע כמו" : c.relation === "close" ? "קרוב לעברית" : "דומה לעברית";
    return `<div class="cog ${esc(c.relation)}"><span class="lbl">${lbl}</span> <b>${esc(c.he_like)}</b>${c.relation === "false" ? ` <span class="warn">אבל המשמעות אחרת</span>` : ""}${c.corr ? ` <span class="corr">${esc(c.corr)}</span>` : ""}${c.note ? ` <span class="sep">·</span> ${esc(c.note)}` : ""}</div>`;
  }
  // "עוד משמעות" line on an ordinary card: the other meanings of the same word / its vowel twin
  function homoRow(it) {
    const hm = it.homo; if (!hm) return "";
    const others = (hm.others || []).map(o => esc(o.he));
    const pair = hm.pair_id ? findItem(hm.pair_id) : null;
    const twin = pair ? `<b>${esc(pair.tl)}</b> = ${esc(pair.he)}` : hm.pair_ar ? `<b>${esc(hm.pair_tl || "")}</b> <span lang="ar">${esc(hm.pair_ar)}</span> = ${esc(hm.pair_he || "")}` : "";
    if (!others.length && !twin) return "";
    return `<div class="more">${others.length ? `<span class="lbl">עוד משמעות</span> ${others.join(" · ")}` : ""}${twin ? `${others.length ? ` <span class="sep">·</span> ` : ""}<span class="lbl">תנועות אחרות</span> ${twin}` : ""}</div>`;
  }
  function soundRow(it, pid) {
    const t = trackFor(it);
    if (!t) return `<div class="sound"><span style="color:var(--muted);font-size:.85rem">אין הקלטה</span></div>`;
    const p = pid ? ` data-pid="${esc(it.id)}"` : "";
    return `<div class="sound" title="${t === it.teacher ? "קול המורה" : "קול מחשב"}"><button data-play="normal"${p} aria-label="השמעה"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg> השמע</button><button data-play="slow"${p} aria-label="השמעה איטית"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3z" fill="currentColor"/><path d="M16 12h5M18.5 9.5 21 12l-2.5 2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg> לאט</button></div>`;
  }
  function wireSound(it) {
    $app.querySelectorAll("[data-play]").forEach(b => b.onclick = e => { e.stopPropagation(); if (b.dataset.play === "he") { play({ teacher: it.teacher_he }, false, b); return; } play(b.dataset.pid ? findItem(b.dataset.pid) : it, b.dataset.play === "slow", b); });
  }
  function reveal() {
    S.revealed = true; render();
    const it = currentItem();
    if (store.settings.autoplay && it && !frontIsArabic(it)) play(primary(it), false, $app.querySelector('[data-play="normal"]'));
  }
  function mark(grade) {
    const it = currentItem(); if (!it) return;
    if (grade === "known") grade = "good"; else if (grade === "unknown") grade = "again";
    schedule(it.id, grade);
    store.status[it.id] = grade === "again" ? "unknown" : "known"; save();
    S.round[grade === "again" ? "no" : "ok"]++;
    // a failed card comes back a few cards later in this round (once per round)
    S.again = S.again || {};
    if (grade === "again" && !S.again[it.id]) { S.again[it.id] = 1; S.order.splice(Math.min(S.order.length, S.idx + 9), 0, it.id); }
    if (S.idx + 1 >= S.order.length) { go("summary"); return; }
    S.idx++; S.revealed = false; render();
    const n = currentItem(); if (store.settings.autoplay && n && frontIsArabic(n)) play(primary(n), false, $app.querySelector('[data-play="normal"]'));
  }

  function renderSummary() {
    const les = lesson(S.lesson); const s = stats(les);
    h(`
      <div class="top"><button class="iconbtn" data-back aria-label="חזרה"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button><h1>${esc(les.heading)} – סיכום הסבב</h1></div>
      <div class="summary"><h2>${S.round.ok + S.round.no === S.order.length ? "כל הכבוד, סיימת את הסבב" : "סיכום"}</h2>
        <div class="nums"><div class="ok">${S.round.ok}<span>ידעתי</span></div><div class="no">${S.round.no}<span>לא ידעתי</span></div></div>
        <p style="color:var(--muted);margin:0">בסך הכול בחבילה הזו: ידעתי ${s.ok} מתוך ${s.total}.</p>
        <p style="color:var(--muted);margin:6px 0 0">חזרה יומית: היום עוד ${dueList(0).length} · מחר ${dueList(1).length} מילים.</p>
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
    if (les.verb) { renderTable(les); return; }
    h(`
      <div class="top"><button class="iconbtn" data-back aria-label="חזרה"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <div style="flex:1;min-width:0"><h1>${esc(les.heading)} – ${les.unit === "משפטים" ? "כל המשפטים" : "רשימת המילים"}</h1><div class="sub">${les.items.length} ${les.unit || "מילים"} · לחיצה על הרמקול משמיעה</div></div></div>
      <div class="wordlist">${les.items.map((it, i) => listRow(les, it, i)).join("")}</div>`);
    $app.querySelector("[data-back]").onclick = () => openLessonMenu(les.key);
    $app.querySelectorAll("[data-id]").forEach(b => b.onclick = () => play(findItem(b.dataset.id), false, b));
    // export hook: hand over every row
    addEventListener("claude:export", e => e.detail.setRows(".wordlist", les.items.map(it => ({ "#": it.n, "ערבית (תעתיק)": it.tl, "ערבית": it.ar, "עברית": it.he, "שורש": it.root ? it.root.he : "", "שמישות": it.use || "", "חלק דיבר": it.pos || "", "סקטור": (it.sectors || []).map(x => SECTORS[x] || x).join(", "), "דומה לעברית": it.cog ? it.cog.he_like + (it.cog.relation === "false" ? " (משמעות אחרת)" : "") : "", "מצב": store.status[it.id] || "", "חזרה הבאה": srsOf(it.id) ? srsOf(it.id).d : "" }))));
  }

  const SPK = `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;
  function spkBtn(w) { return trackFor(w) ? `<button data-id="${esc(w.id)}" aria-label="השמעה" title="${trackFor(w) === w.teacher ? "קול המורה" : "קול מחשב"}">${SPK}</button>` : "<span></span>"; }
  function listRow(les, it, i) {
    const num = `<div class="n">${les.kind === "lesson" ? esc(it.n) : i + 1}<div class="st ${store.status[it.id] || ""}"></div></div>`;
    if (it.group === "syn") return `<div class="word grpw">${num}<div class="w"><div class="he big">${esc(it.he)}</div>${it.members.map(m => `<div class="gm"><span class="tl">${esc(m.tl)}</span> <span class="ar" lang="ar">${esc(m.ar)}</span> ${spkBtn(m)}</div>`).join("")}${it.note ? `<div class="gnote">${esc(it.note)}</div>` : ""}</div><span></span></div>`;
    if (it.group === "conj") {
      if (it.ctype === "drill") return `<div class="word">${num}<div class="w"><div class="tl">${esc(it.verb_tl)} · ${esc(it.sub)}</div><div class="he">${esc(it.verb_he)} · ${it.forms.length} צורות</div></div><span></span></div>`;
      if (it.ctype === "sent") return `<div class="word">${num}<div class="w">${it.speaker ? `<div class="spk">${esc(it.speaker)}</div>` : ""}<div class="tl sent">${esc(it.tl)}</div><div class="he">${esc(it.he)}</div></div>${spkBtn(it)}</div>`;
      return `<div class="word">${num}<div class="w"><div class="tl">${esc(it.tl)}</div><div class="ar" lang="ar">${esc(it.ar)}</div><div class="he">${esc(it.he)} · <span class="fbadge ${esc(it.kind)}">${esc(it.kind_label)}</span>${it.alt ? " · " + esc(it.alt) : ""}</div></div>${spkBtn(it)}</div>`;
    }
    if (it.group === "homo") { const w = it.item, ms = [w.he].concat(it.others.map(o => o.he)); const twin = it.pair ? ` · <b>${esc(it.pair.tl)}</b> = ${esc(it.pair.he)}` : it.pair_ar ? ` · <b>${esc(it.pair_tl || "")}</b> = ${esc(it.pair_he || "")}` : "";
      return `<div class="word">${num}<div class="w"><div class="tl">${esc(w.tl)}</div><div class="ar" lang="ar">${esc(w.ar)}</div><div class="he">${ms.map((m, k) => `<span class="k">${k + 1}</span> ${esc(m)}`).join(" ")}${twin}</div></div>${spkBtn(w)}</div>`; }
    return `<div class="word">${num}<div class="w"><div class="tl">${esc(it.tl)}</div><div class="ar" lang="ar">${esc(it.ar)}</div><div class="he">${esc(it.he)}</div>${rootRow(it)}${cogRow(it)}${homoRow(it)}${metaRow(it)}</div>${spkBtn(it)}</div>`;
  }

  // ---------- keyboard ----------
  addEventListener("keydown", e => {
    if (S.screen !== "cards") return;
    if (e.key === " " || e.key === "Enter") { e.preventDefault(); if (!S.revealed) reveal(); }
    else if (e.key === "ArrowRight" && S.revealed) mark("good");
    else if (e.key === "ArrowLeft" && S.revealed) mark("again");
    else if (e.key === "ArrowDown" && S.revealed) { e.preventDefault(); mark("hard"); }
    else if (e.key.toLowerCase() === "r") { const it = currentItem(); if (it && (!it.group || (it.group === "conj" && it.ar))) recordAnswer(it); }
    else if (e.key.toLowerCase() === "p") { const it = primary(currentItem()); if (it) play(it, false, $app.querySelector('[data-play="normal"]')); }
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
        const m = /^#((?:lesson|use|verb|qw|syn|homo|cog)-\d+|sec-[a-z]+|cog-false|review|conj-[a-z0-9-]+)$/.exec(location.hash);
        if (m && lesson(m[1])) { openLessonMenu(m[1]); return; }
      }
      render();
    }).catch(() => { $app.innerHTML = '<p>לא הצלחתי לטעון את רשימת המילים (vocab.json).</p>'; });
  }
  addEventListener("hashchange", () => {
    const m = /^#((?:lesson|use|verb|qw|syn|homo|cog)-\d+|sec-[a-z]+|cog-false|review|conj-[a-z0-9-]+)$/.exec(location.hash);
    if (m && lesson(m[1]) && S.lesson !== m[1]) openLessonMenu(m[1]);
    else if (!location.hash && S.screen !== "home") go("home");
  });
  if (window.claude?.hot?.ready) window.claude.hot.ready(start); else start(window.claude?.hot?.data ?? {});
})();
