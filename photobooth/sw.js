// 한 번 열어 두면 인터넷 없이도 촬영·저장이 된다 (메일만 인터넷이 필요)
const NAME = 'fourcut-v4'; // vendor 파일이나 people.js를 바꾸면 숫자를 올린다
const FILES = ['./', 'people.js', 'vendor/ort/ort.wasm.min.js', 'vendor/ort/ort-wasm-simd-threaded.mjs', 'vendor/ort/ort-wasm-simd-threaded.wasm', 'vendor/models/people.onnx', 'vendor/models/face.onnx', 'vendor/models/matte.onnx', 'vendor/do-hyeon-ko.woff2', 'vendor/do-hyeon-latin.woff2'];
addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES)).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('fourcut-') && k !== NAME).map(k => caches.delete(k)))).then(() => clients.claim())));
addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.includes('/api/')) return;
  if (e.request.mode === 'navigate') { // 새 버전을 먼저 찾고, 3초 안에 안 되면 보관된 화면
    e.respondWith((async () => {
      const c = await caches.open(NAME), stop = new AbortController, t = setTimeout(() => stop.abort(), 3000);
      try { const r = await fetch(e.request, { signal: stop.signal }); if (r.ok) await c.put('./', r.clone()); return r; }
      catch { return (await c.match('./')) || Response.error(); }
      finally { clearTimeout(t); }
    })());
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
