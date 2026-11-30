/* HafizKu — service worker: shell, teks, font, dan audio offline. */
importScripts('./data.js');
// Suffix rilis dipisahkan dari APP_VERSION agar paket ikon bisa dipaksa refresh.
const VERSION = APP_VERSION + '-polished-controls-v12-20261130';
const SHELL = 'hafiz-shell-' + VERSION;
// Preserve the existing compatible text and font caches during this visual-only release.
const CONTENT_VERSION = APP_VERSION + '-emerald-ui-v1-20261129';
const FONTS = 'hafiz-fonts-' + CONTENT_VERSION;
const TEXT = 'hafiz-text-' + CONTENT_VERSION;
const AUDIO = AUDIO_CACHE_NAME;
const LEGACY_AUDIO = ['hafiz-audio-v1'];
const SURAH_ICON_CACHE_FILES = ['./icons/surah/078-an-naba.svg','./icons/surah/079-an-naziat.svg','./icons/surah/080-abasa.svg','./icons/surah/081-at-takwir.svg','./icons/surah/082-al-infithar.svg','./icons/surah/083-al-muthaffifin.svg','./icons/surah/084-al-insyiqaq.svg','./icons/surah/085-al-buruj.svg','./icons/surah/086-ath-thariq.svg','./icons/surah/087-al-ala.svg','./icons/surah/088-al-ghasyiyah.svg','./icons/surah/089-al-fajr.svg','./icons/surah/090-al-balad.svg','./icons/surah/091-asy-syams.svg','./icons/surah/092-al-lail.svg','./icons/surah/093-adh-dhuha.svg','./icons/surah/094-asy-syarh.svg','./icons/surah/095-at-tin.svg','./icons/surah/096-al-alaq.svg','./icons/surah/097-al-qadr.svg','./icons/surah/098-al-bayyinah.svg','./icons/surah/099-az-zalzalah.svg','./icons/surah/100-al-adiyat.svg','./icons/surah/101-al-qariah.svg','./icons/surah/102-at-takatsur.svg','./icons/surah/103-al-asr.svg','./icons/surah/104-al-humazah.svg','./icons/surah/105-al-fil.svg','./icons/surah/106-quraisy.svg','./icons/surah/107-al-maun.svg','./icons/surah/108-al-kautsar.svg','./icons/surah/109-al-kafirun.svg','./icons/surah/110-an-nasr.svg','./icons/surah/111-al-masad.svg','./icons/surah/112-al-ikhlas.svg','./icons/surah/113-al-falaq.svg','./icons/surah/114-an-nas.svg'];
const UNIQUE_ART_CACHE_FILES = Array.from({length:37}, (_, i) => './icons/surah-unique/' + String(78+i).padStart(3,'0') + '.webp?v=20261130ui12');
const SHELL_FILES = [
  './','./index.html','./app.css?v=20261130ui12','./ui-v4.css?v=20261130ui12','./app.js?v=20261130ui12','./data.js?v=20261130ui12','./manifest.webmanifest','./manifest.webmanifest?v=20261130ui12',
  './icons/favicon-48-v5.png','./icons/apple-touch-icon-v5.png','./icons/icon-192-v5.png','./icons/icon-512-v5.png','./icons/icon-maskable-512-v5.png',
  './icons/brand.svg','./icons/header-art.svg',
  './icons/reference/brand-mark-transparent.png',
  './icons/reference/wordmark-transparent.png',
  './icons/reference/header-illustration.webp',
  './icons/reference/brand-tokens.json',
  './icons/reference/icons-atlas-96.webp',
  './icons/reference/cloud.webp',
  './icons/reference/footprints.webp',
  './icons/reference/clock.webp',
  './icons/reference/sunrise.webp',
  './icons/reference/water.webp',
  './icons/reference/scales.webp',
  './icons/reference/moon.webp',
  './icons/reference/book.webp',
  './icons/reference/mountains.webp',
  './icons/reference/light.webp',
  './icons/reference/geometry.webp',
  './icons/reference/leaf.webp',
  './icons/reference/arch.webp',
  './icons/reference/kaaba.webp',
  './icons/reference/settlement.webp',
  ...SURAH_ICON_CACHE_FILES,
  './icons/surah-unique/001.svg?v=20261130ui12',
  ...UNIQUE_ART_CACHE_FILES
];
// Do not skipWaiting or navigate active clients. A fully prepared worker takes
// over only when existing clients are gone; normal navigation fetches new HTML.
self.addEventListener('install', event => event.waitUntil(
  caches.open(SHELL).then(cache => cache.addAll(SHELL_FILES.map(url => new Request(url, {cache:'reload'}))))
));
self.addEventListener('activate', event => event.waitUntil((async () => {
  const keep = new Set([SHELL,FONTS,TEXT,AUDIO]);
  const keys = await boundedStorage(() => caches.keys()).catch(() => []);
  await Promise.all(keys.filter(key => LEGACY_AUDIO.includes(key) || (key.startsWith('hafiz-') && !keep.has(key)))
    .map(key => boundedStorage(() => caches.delete(key)).catch(() => false)));
  await self.clients.claim();
})()));

async function boundedFetch(request, timeout = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try { return await fetch(request, {signal:controller.signal}); }
  finally { clearTimeout(timer); }
}
function boundedStorage(task, timeout = 3000) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Cache timeout')), timeout); });
  return Promise.race([Promise.resolve().then(task), limit]).finally(() => clearTimeout(timer));
}
async function cacheFirst(request, cacheName, event) {
  let cache;
  try {
    cache = await boundedStorage(() => caches.open(cacheName));
    if (request.cache !== 'reload') {
      const hit = await boundedStorage(() => cache.match(request, {ignoreVary:true}));
      if (hit) return hit;
    }
  } catch (error) {}
  const response = await boundedFetch(request);
  // Cache writes must not hold the response hostage when storage is under pressure.
  if (cache && response && (response.ok || response.type === 'opaque')) {
    const write = boundedStorage(() => cache.put(request.url, response.clone()), 5000).catch(() => {});
    if (event) { try { event.waitUntil(write); } catch (error) {} }
  }
  return response;
}
async function navigateSafely(request) {
  try {
    const response = await boundedFetch(request, 4500);
    if (response.ok) return response;
  } catch (error) {}
  try {
    const cache = await boundedStorage(() => caches.open(SHELL));
    const hit = await boundedStorage(() => cache.match('./index.html'));
    if (hit) return hit;
  } catch (error) {}
  return new Response('HafizKu belum bisa dimuat. Coba lagi saat internet tersedia.', {status:503,headers:{'Content-Type':'text/plain;charset=utf-8'}});
}
async function rangeFromCached(request, response) {
  const range = request.headers.get('range');
  if (!range) return response;
  if (!response || response.type === 'opaque' || response.status !== 200) throw new Error('invalid cached audio');
  const body = await response.arrayBuffer();
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match) return new Response(null,{status:416,headers:{'Content-Range':`bytes */${body.byteLength}`}});
  let start,end;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return new Response(null,{status:416});
    start = Math.max(0, body.byteLength - suffix); end = body.byteLength - 1;
  } else {
    start = Number(match[1]); end = match[2] === '' ? body.byteLength - 1 : Math.min(Number(match[2]),body.byteLength - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= body.byteLength || start > end) return new Response(null,{status:416,headers:{'Content-Range':`bytes */${body.byteLength}`}});
  const headers = new Headers(response.headers);
  headers.set('Accept-Ranges','bytes'); headers.set('Content-Range',`bytes ${start}-${end}/${body.byteLength}`); headers.set('Content-Length',String(end-start+1));
  return new Response(body.slice(start,end+1),{status:206,statusText:'Partial Content',headers});
}
async function audioCacheFirst(request) {
  try {
    const cache = await boundedStorage(() => caches.open(AUDIO));
    const hit = await boundedStorage(() => cache.match(request.url,{ignoreVary:true}));
    if (hit) {
      if (hit.type === 'opaque' || hit.status !== 200) await boundedStorage(() => cache.delete(request.url));
      else return await rangeFromCached(request,hit);
    }
  } catch (error) {}
  // Preserve native streaming/Range requests; the page watchdog handles stalls.
  return boundedFetch(request, 10000);
}
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (AUDIO_HOSTS.includes(url.hostname)) { event.respondWith(audioCacheFirst(request).catch(() => Response.error())); return; }
  if (url.hostname === 'api.alquran.cloud') { event.respondWith(cacheFirst(request,TEXT,event).catch(() => new Response(JSON.stringify({status:'offline'}), {status:503,headers:{'Content-Type':'application/json'}}))); return; }
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') { event.respondWith(cacheFirst(request,FONTS,event).catch(() => new Response('',{status:504}))); return; }
  if (request.mode === 'navigate') { event.respondWith(navigateSafely(request)); return; }
  if (url.origin === self.location.origin) event.respondWith(cacheFirst(request,SHELL,event).catch(() => Response.error()));
});
