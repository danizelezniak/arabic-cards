/* Service worker: makes the flashcards work with no internet (flight mode).
   - shell (index/app/style/vocab): network first, cached copy when offline
   - audio sprites (audio/*.mp3, list taken from vocab.json): cache first, Range requests served from the cache
   - Google Fonts: cached after first use, page falls back to system fonts if never cached
   Bump SW_VERSION only when this file's logic changes; content updates need no bump. */
const SW_VERSION = "2026-12-26b";
const SHELL = "fc-shell-v1";
const MEDIA = "fc-media-v1";
const FONTS = "fc-fonts-v2";
const SHELL_FILES = ["./", "./index.html", "./app.js", "./style.css", "./vocab.json", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"];
const NET_TIMEOUT_MS = 4000;

const abs = p => new URL(p, self.registration.scope).href;

function audioList(vocab) {
  const out = new Set();
  (function walk(o) {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (o && typeof o === "object") {
      if (typeof o.src === "string" && /\.mp3$/i.test(o.src)) out.add(o.src);
      Object.values(o).forEach(walk);
    }
  })(vocab);
  return [...out].map(abs);
}

async function broadcast(msg) {
  const cs = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });
  cs.forEach(c => c.postMessage(msg));
}

async function precache() {
  const shell = await caches.open(SHELL);
  await Promise.all(SHELL_FILES.map(async p => {
    const res = await fetch(abs(p), { cache: "no-cache" });
    if (!res.ok) throw new Error("shell " + p + " " + res.status);
    await shell.put(abs(p), res);
  }));
  const vocab = await (await shell.match(abs("./vocab.json"))).json();
  const files = audioList(vocab);
  const media = await caches.open(MEDIA);
  let done = 0; const failed = [];
  await broadcast({ type: "fc-progress", done, total: files.length });
  for (const url of files) {
    if (!(await media.match(url))) {
      try {
        const res = await fetch(url, { cache: "no-cache" });
        if (!res.ok) throw new Error(res.status);
        await media.put(url, res);
      } catch (e) { failed.push(url); }
    }
    done++;
    await broadcast({ type: "fc-progress", done, total: files.length });
  }
  if (failed.length) throw new Error("audio not cached: " + failed.length);
  await precacheFonts();
  await broadcast({ type: "fc-ready", total: files.length });
}

/* best effort: the Google Fonts CSS and the font files it names (same UA as the page, so the same URLs) */
const FONTS_CSS = "https://fonts.googleapis.com/css2?family=Noto+Sans+Hebrew:wght@400;500;700&family=Frank+Ruhl+Libre:wght@700&family=Amiri:wght@400;700&family=Noto+Naskh+Arabic:wght@400;600&display=swap";
async function precacheFonts() {
  try {
    const cache = await caches.open(FONTS);
    const res = await withTimeout(fetch(FONTS_CSS), 10000);
    if (!res.ok) return;
    const css = await res.clone().text();
    await cache.put(FONTS_CSS, res);
    const urls = [...new Set([...css.matchAll(/url\((https:[^)\s"']+)\)/g)].map(m => m[1]))];
    await Promise.all(urls.map(async u => { try { const r = await withTimeout(fetch(u), 10000); if (r.ok) await cache.put(u, r); } catch (e) { } }));
  } catch (e) { }
}

self.addEventListener("install", e => { e.waitUntil(precache().then(() => self.skipWaiting())); });

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    const keep = new Set([SHELL, MEDIA, FONTS]);
    for (const k of await caches.keys()) if (k.startsWith("fc-") && !keep.has(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("message", e => {
  if (!e.data || e.data.type !== "fc-status") return;
  (async () => {
    const shell = await caches.open(SHELL);
    const v = await shell.match(abs("./vocab.json"));
    let total = 0, cached = 0;
    if (v) {
      const files = audioList(await v.json()); total = files.length;
      const media = await caches.open(MEDIA);
      for (const u of files) if (await media.match(u)) cached++;
    }
    const reply = { type: "fc-status", version: SW_VERSION, shell: !!v, total, cached };
    if (e.source) e.source.postMessage(reply); else broadcast(reply);
  })();
});

function withTimeout(p, ms) {
  return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error("timeout")), ms); p.then(v => { clearTimeout(t); res(v); }, err => { clearTimeout(t); rej(err); }); });
}

async function networkFirst(req, cacheName, key) {
  const cache = await caches.open(cacheName);
  try {
    const res = await withTimeout(fetch(req), NET_TIMEOUT_MS);
    if (res && res.ok) cache.put(key, res.clone());
    return res;
  } catch (e) {
    const hit = await cache.match(key, { ignoreSearch: true });
    if (hit) return hit;
    throw e;
  }
}

async function rangeFromCache(req, full) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") || "");
  const buf = await full.arrayBuffer();
  const size = buf.byteLength;
  if (!m) return new Response(buf, { status: 200, headers: baseHeaders(full, size) });
  let start = m[1] === "" ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  let end = m[1] !== "" && m[2] !== "" ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (isNaN(start) || start >= size || start > end) {
    return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
  }
  const h = baseHeaders(full, end - start + 1);
  h.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
  return new Response(buf.slice(start, end + 1), { status: 206, headers: h });
}
function baseHeaders(full, len) {
  const h = new Headers();
  h.set("Content-Type", full.headers.get("Content-Type") || "audio/mpeg");
  h.set("Content-Length", String(len));
  h.set("Accept-Ranges", "bytes");
  return h;
}

async function media(req) {
  const cache = await caches.open(MEDIA);
  const key = new URL(req.url); key.search = "";
  const hit = await cache.match(key.href);
  if (hit) return req.headers.has("range") ? rangeFromCache(req, hit) : hit;
  const res = await fetch(req);
  if (res.ok && res.status === 200 && !req.headers.has("range")) cache.put(key.href, res.clone());
  return res;
}

async function fonts(req) {
  const cache = await caches.open(FONTS);
  const hit = await cache.match(req.url, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res && (res.ok || res.type === "opaque")) cache.put(req, res.clone());
  return res;
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    if (!url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
    if (/\.mp3$/i.test(url.pathname)) { e.respondWith(media(req)); return; }
    if (req.mode === "navigate") { e.respondWith(networkFirst(req, SHELL, abs("./"))); return; }
    const key = url.origin + url.pathname;
    e.respondWith(networkFirst(req, SHELL, key));
    return;
  }
  if (/fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) { e.respondWith(fonts(req).catch(() => new Response("", { status: 503 }))); }
});
