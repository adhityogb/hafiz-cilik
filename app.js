/* ==========================================================================
   Hafizku — app.js
   Vanilla JS, tanpa framework. Tiga hal yang paling menentukan di sini:
   1. SATU objek Audio yang dibuka pada sentuhan pertama, lalu hanya .src-nya
      yang diganti. Ini yang membuat "Putar semua" tidak diblokir Safari iOS.
   2. Daftar ayat dibangun dari data lokal, jadi langsung muncul tanpa jaringan.
      Teks Arab/latin/arti menyusul dan disimpan untuk pemakaian berikutnya.
   3. Semua state pemutar lewat satu pintu (stopAll) supaya tombol dan kartu
      tidak pernah menunjukkan keadaan yang berbeda dari audionya.
   ========================================================================== */
'use strict';

const AUDIO_CACHE = AUDIO_CACHE_NAME;
const LEGACY_AUDIO_CACHES = ['hafiz-audio-v1'];
const REPEATS = [1, 3, 5, 10];
const GAPS = [0, 1, 2, 4];
const SPEEDS = [0.75, 0.9, 1, 1.15];
const $ = id => document.getElementById(id);
const RELEASE = '20261130ui16';
const TEXT_TIMEOUT_MS = 10000;
const AUDIO_STALL_MS = 12000;
const AUDIO_DOWNLOAD_TIMEOUT_MS = 15000;
const CACHE_TIMEOUT_MS = 8000;

// A bounded operation also settles when its parent cancels. Abort fetch/body reads;
// Cache Storage cannot be aborted, so callers check identity before changing UI.
function withDeadline(task, ms, parentSignal) {
  const controller = new AbortController();
  let timer, rejectDeadline;
  const deadline = new Promise((_, reject) => { rejectDeadline = reject; });
  function cancel(name, message) {
    const error = new Error(message); error.name = name;
    rejectDeadline(error);
    controller.abort();
  }
  const onAbort = () => cancel('AbortError', 'Operasi dibatalkan');
  if (parentSignal) {
    if (parentSignal.aborted) onAbort();
    else parentSignal.addEventListener('abort', onAbort, { once:true });
  }
  timer = setTimeout(() => cancel('TimeoutError', 'Waktu tunggu habis'), ms);
  const work = Promise.resolve().then(() => {
    if (controller.signal.aborted) throw new Error('Operasi dibatalkan');
    return task(controller.signal);
  });
  return Promise.race([work, deadline]).finally(() => {
    clearTimeout(timer);
    if (parentSignal) parentSignal.removeEventListener('abort', onAbort);
  });
}

const FEATURES = {
  memorizationMarker: false
};

/* ---------- penyimpanan yang tidak pernah melempar error ---------- */
const store = {
  mem: {},
  get(k, fb) {
    try { const v = localStorage.getItem('hafiz:' + k); return v === null ? fb : JSON.parse(v); }
    catch (e) { return k in this.mem ? this.mem[k] : fb; }
  },
  set(k, v) {
    this.mem[k] = v;
    try { localStorage.setItem('hafiz:' + k, JSON.stringify(v)); } catch (e) { /* mode privat: cukup di memori */ }
  },
  del(k) {
    delete this.mem[k];
    try { localStorage.removeItem('hafiz:' + k); } catch (e) {}
  }
};

// Defaults apply to new users; preserve valid stored choices.
const PRACTICE_DEFAULTS = Object.freeze({
  reciter: 'ar.alafasy',
  speed: 1,
  hideText: false,
  repeat: 1,
  surahRepeat: 1,
  gap: 1
});
function loadPracticeSettings() {
  const reciter = store.get('reciter', PRACTICE_DEFAULTS.reciter);
  const speed = store.get('speed', PRACTICE_DEFAULTS.speed);
  const hideText = store.get('hideText', PRACTICE_DEFAULTS.hideText);
  const repeat = store.get('repeat', PRACTICE_DEFAULTS.repeat);
  const surahRepeat = store.get('surahRepeat', PRACTICE_DEFAULTS.surahRepeat);
  const gap = store.get('gap', PRACTICE_DEFAULTS.gap);
  return {
    reciter: RECITERS.some(r => r.id === reciter) ? reciter : PRACTICE_DEFAULTS.reciter,
    speed: SPEEDS.includes(speed) ? speed : PRACTICE_DEFAULTS.speed,
    hideText: typeof hideText === 'boolean' ? hideText : PRACTICE_DEFAULTS.hideText,
    repeat: REPEATS.includes(repeat) ? repeat : PRACTICE_DEFAULTS.repeat,
    surahRepeat: REPEATS.includes(surahRepeat) ? surahRepeat : PRACTICE_DEFAULTS.surahRepeat,
    gap: GAPS.includes(gap) ? gap : PRACTICE_DEFAULTS.gap
  };
}

const state = {
  ...loadPracticeSettings(),
  level: 'all',
  focus: new Set(store.get('focus', [])),
  markers: store.get('markers', {}),
  surah: null,
  verses: [],          // [{no, global, ar, latin, id}]
  stars: store.get('stars', 0),
  saved: new Set(),    // nomor ayat global yang audionya sudah tersimpan
  playing: null,       // {idx, rep, target, chain, sourceIndex, surahRound, surahTarget}
  timer: null
};

/* ---------- audio: satu elemen, diputar langsung dari gesture pengguna ---------- */
let audio = null;
let playbackGeneration = 0;
let activeAudioUrl = '';
let audioWatchdog = null;
let audioAttempt = null;
let mediaPaused = false;
let pendingAudioStep = null;

function backgroundAudio() {
  return document.visibilityState === 'hidden' || sessionSuspended;
}

function setMediaPlaybackState(value) {
  try { if (navigator.mediaSession) navigator.mediaSession.playbackState = value; } catch (error) {}
}
function releaseMediaSession() {
  setMediaPlaybackState('none');
  try { if (navigator.mediaSession) navigator.mediaSession.metadata = null; } catch (error) {}
  try { if (navigator.audioSession) navigator.audioSession.type = 'auto'; } catch (error) {}
}
function configureMediaSession() {
  // Request media playback, never a recording or hidden silent keepalive.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (error) {}
  const session = navigator.mediaSession;
  if (!session || !state.surah || !state.playing) return;
  const cur = state.playing;
  const reciter = RECITERS.find(r => r.id === state.reciter);
  try {
    if (typeof MediaMetadata !== 'undefined') session.metadata = new MediaMetadata({
      title: state.surah.name + ' · Ayat ' + (cur.idx + 1),
      artist: reciter ? reciter.name : 'HafizKu',
      album: cur.chain && cur.surahTarget > 1
        ? 'HafizKu · Putaran ' + cur.surahRound + '/' + cur.surahTarget
        : 'HafizKu',
      artwork: [{src:new URL('./icons/icon-512-v5.png', location.href).href,sizes:'512x512',type:'image/png'}]
    });
  } catch (error) {}
  for (const [action,handler] of [['play',resumeFromMediaControls],['pause',pauseForMediaControls],['stop',stopAll]]) {
    try { session.setActionHandler(action,handler); } catch (error) {}
  }
  // The OS can expose play/pause/stop without adding navigation around PIN.
  for (const action of ['nexttrack','previoustrack','seekbackward','seekforward','seekto']) {
    try { session.setActionHandler(action,null); } catch (error) {}
  }
  setMediaPlaybackState(mediaPaused ? 'paused' : 'playing');
}

function stopWatchdogTimer() {
  clearTimeout(audioWatchdog);
  audioWatchdog = null;
}

function pauseForMediaControls() {
  const cur = state.playing;
  if (!cur) return;
  mediaPaused = true;
  clearTimeout(state.timer);
  state.timer = null;
  stopWatchdogTimer();
  try { if (audio && !audio.paused) audio.pause(); } catch (error) {}
  setMediaPlaybackState('paused');
  updateAllBtn(cur.chain);
  paintPlaying(cur.idx);
  renderAudioProgress();
}
function resumeFromMediaControls() {
  const cur = state.playing;
  if (!cur || !canOpenSurah(state.surah)) return;
  if (!mediaPaused && audio && !audio.paused && !pendingAudioStep) return;
  mediaPaused = false;
  configureMediaSession();
  updateAllBtn(cur.chain);
  paintPlaying(cur.idx);
  if (pendingAudioStep) { runPendingAudioStep(); return; }
  if (audio && audio.ended && audioAttempt) { onEnded(); return; }
  if (!audio || !audioAttempt) { start(cur.idx,cur.sourceIndex); return; }
  const generation = ++playbackGeneration;
  armAudioWatchdog(audio,generation,cur.idx);
  try {
    const promise = audio.play();
    if (promise && promise.catch) promise.catch(error=>handlePlayFailure(error,generation,cur.idx));
  } catch (error) { handlePlayFailure(error,generation,cur.idx); }
  renderAudioProgress();
}
function onNativePause(event) {
  // Ignore stop/source-change and natural end events, which are handled separately.
  if (event.currentTarget !== audio || !audio || !audio.paused || audio.ended ||
      !state.playing || mediaPaused || pendingAudioStep || !audioAttempt) return;
  if (Number.isFinite(audio.duration) && audio.currentTime >= audio.duration - .04) return;
  pauseForMediaControls();
}
function onNativePlaying(event) {
  if (event.currentTarget !== audio || !state.playing || pendingAudioStep || audio.paused) return;
  if (mediaPaused) {
    mediaPaused = false;
    armAudioWatchdog(audio,playbackGeneration,state.playing.idx);
    updateAllBtn(state.playing.chain);
    paintPlaying(state.playing.idx);
  }
  setMediaPlaybackState('playing');
  renderAudioProgress();
}

function everyAyahFolder(reciter) {
  const folders = AUDIO_CONFIG.everyayah.folders;
  return folders[reciter] || folders['ar.alafasy'];
}

function verseCode(surahId, ayahNo) {
  return String(surahId).padStart(3, '0') + String(ayahNo).padStart(3, '0');
}

function audioCandidates(surahId, ayahNo, reciter = state.reciter) {
  const code = verseCode(surahId, ayahNo);
  const primary = AUDIO_CONFIG.everyayah;
  const foundation = AUDIO_CONFIG.quranFoundation;
  const urls = [
    `https://${primary.host}${primary.basePath}/${everyAyahFolder(reciter)}/${code}.mp3`
  ];
  if (reciter !== 'ar.alafasy') {
    urls.push(`https://${primary.host}${primary.basePath}/${everyAyahFolder('ar.alafasy')}/${code}.mp3`);
  }
  const quranProject = AUDIO_CONFIG.quranProject;
  urls.push(`https://${quranProject.host}${quranProject.basePath}/${surahId}_${ayahNo}.mp3`);
  urls.push(`https://${foundation.host}${foundation.basePath}/${code}.mp3`);
  return [...new Set(urls)];
}

function makeAudio() {
  if (audio) return audio;
  audio = new Audio();
  audio.preload = 'auto';
  audio.addEventListener('ended', onEnded);
  ['timeupdate', 'loadedmetadata', 'durationchange'].forEach(type => audio.addEventListener(type, renderAudioProgress));
  audio.addEventListener('error', onMediaError);
  audio.addEventListener('stalled', onMediaStalled);
  audio.addEventListener('pause', onNativePause);
  audio.addEventListener('playing', onNativePlaying);
  return audio;
}

function audioDiagnostics(reason, error) {
  const mediaError = audio && audio.error;
  console.warn('[Hafizku audio]', reason, {
    error: error ? { name: error.name, message: error.message } : null,
    mediaError: mediaError ? { code: mediaError.code, message: mediaError.message || '' } : null,
    networkState: audio ? audio.networkState : null,
    readyState: audio ? audio.readyState : null,
    currentSrc: audio ? audio.currentSrc : '',
    expectedSrc: activeAudioUrl,
    online: navigator.onLine,
    standalone: window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true
  });
}

function clearAudioWatchdog() {
  stopWatchdogTimer();
  audioAttempt = null;
}

function armAudioWatchdog(element, generation, idx) {
  clearAudioWatchdog();
  const attempt = { element, generation, idx, position: Number(element.currentTime) || 0,
                    lastAdvance: Date.now() };
  audioAttempt = attempt;
  const tick = () => {
    if (audioAttempt !== attempt || generation !== playbackGeneration ||
        audio !== element || !state.playing || state.playing.idx !== idx) return;
    if (backgroundAudio() || mediaPaused) { stopWatchdogTimer(); return; }
    const position = Number(element.currentTime) || 0;
    if (position > attempt.position + .02) {
      attempt.position = position;
      attempt.lastAdvance = Date.now();
    }
    if (Date.now() - attempt.lastAdvance >= AUDIO_STALL_MS) {
      onAudioError(new Error('Audio tidak maju'), generation);
      return;
    }
    audioWatchdog = setTimeout(tick, 1000);
  };
  if (!backgroundAudio() && !mediaPaused) audioWatchdog = setTimeout(tick, 1000);
}

function onMediaError(event) {
  if (event.currentTarget !== audio || !audio || !audio.error || !audioAttempt) return;
  onAudioError(audio.error, audioAttempt.generation);
}
function onMediaStalled(event) {
  if (event.currentTarget === audio && audioAttempt) audioDiagnostics('stalled');
}

function disposeAudio() {
  clearAudioWatchdog();
  if (!audio) return;
  const element = audio;
  audio = null;
  activeAudioUrl = '';
  element.removeEventListener('ended', onEnded);
  ['timeupdate', 'loadedmetadata', 'durationchange'].forEach(type => element.removeEventListener(type, renderAudioProgress));
  element.removeEventListener('error', onMediaError);
  element.removeEventListener('stalled', onMediaStalled);
  element.removeEventListener('pause', onNativePause);
  element.removeEventListener('playing', onNativePlaying);
  try { element.pause(); } catch (error) {}
}

/* ---------- utilitas ---------- */
function icon(id, cls) {
  return `<svg class="${cls || 'ico'}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><use href="#${id}"></use></svg>`;
}
function esc(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

const BASMALAH_AR = 'بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ';
const ARABIC_MARK_RE = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/u;


function stripBasmalahArabic(text) {
  const source = String(text || '').normalize('NFC').trim();
  if (!source) return '';

  // Some Quran sources may encode the complete Basmalah as the single ﷽ ligature.
  if (source[0] === '\uFDFD') return source.slice(1).trim();

  const target = 'بسماللهالرحمنالرحيم';
  let i = 0;
  let t = 0;
  const isIgnorable = ch => /[\s\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u200C-\u200F\u061C\uFEFF]/u.test(ch) || ch === 'ـ';
  const normalizedLetter = ch => 'ٱأإآ'.includes(ch) ? 'ا' : ch;

  while (t < target.length) {
    while (i < source.length && isIgnorable(source[i])) i++;
    if (i >= source.length || normalizedLetter(source[i]) !== target[t]) return source;
    i++;
    t++;
  }
  while (i < source.length && isIgnorable(source[i])) i++;
  return source.slice(i).replace(/^[۝۞،؛:،.\-–—]+/u, '').trim();
}


/* ---------- proteksi Pengaturan Orang Tua ---------- */
const PARENT_PIN_LENGTH = 4;
const PARENT_MAX_ATTEMPTS = 5;
const PARENT_LOCK_MS = 30000;
const PARENT_RESET_HOLD_MS = 10000;
const PARENT_FORGOT_VISIBLE_AFTER = 3;
const parentGateState = {
  mode: 'unlock',
  firstPin: '',
  attempts: store.get('parentPinAttempts', 0),
  lockedUntil: store.get('parentPinLockedUntil', 0),
  lockTimer: null,
  pendingLevel: null,
  resetHoldStartedAt: 0,
  resetHoldFrame: 0,
  resetHoldDone: false,
  gateGeneration: 0,
  nativeVerification: null
};

let libraryAccessGranted = false;
let parentSettingsOpen = false;

function parentProtectionEnabled() {
  return focusModeEnabled() || store.get('parentGateEnabled', true) !== false;
}
function focusModeEnabled() {
  return store.get('focusModeEnabled', false) === true && state.focus.size > 0;
}
function defaultBrowseLevel() {
  return focusModeEnabled() ? 'focus' : 'all';
}
function browseLevelRequiresPin(levelKey) {
  return focusModeEnabled() && !libraryAccessGranted && levelKey !== 'focus';
}
function canOpenSurah(s) {
  return !!s && (!focusModeEnabled() || libraryAccessGranted || state.focus.has(s.id));
}
function canManageDownloads() {
  return !focusModeEnabled() || libraryAccessGranted;
}
function parentSettingsAuthorized() {
  return parentSettingsOpen && !$('sheet').classList.contains('hidden') && !sessionSuspended;
}
function nextPracticeTarget(hafal) {
  const targets = SURAHS.filter(s => state.focus.has(s.id));
  const last = targets.find(s => s.id === +store.get('lastPracticedTarget', 0));
  if (last && !hafal.has(last.id)) return last;
  return targets.find(s => !hafal.has(s.id)) || last || targets[0] || null;
}

function hasParentPin() {
  return Boolean(store.get('parentPinHash', '') && store.get('parentPinSalt', ''));
}

function parentPinIsValid(pin) {
  return /^[0-9]{4}$/.test(String(pin || ''));
}

function hasParentRecoveryCredential() {
  return Boolean(store.get('parentRecoveryCredentialId', ''));
}

function randomBytes(length = 32) {
  const bytes = new Uint8Array(length);
  if (!window.crypto || !window.crypto.getRandomValues) throw new Error('secure-random-unavailable');
  window.crypto.getRandomValues(bytes);
  return bytes;
}

function bytesToBase64Url(value) {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = '';
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(value) {
  const base64 = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - base64.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, ch => ch.charCodeAt(0));
}

async function parentPlatformAuthenticatorAvailable() {
  if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) return false;
  try {
    if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    }
    return true;
  } catch (error) {
    return false;
  }
}

function parentRecoveryFriendlyName(error) {
  if (!error) return 'Verifikasi perangkat tidak berhasil.';
  if (error.name === 'NotAllowedError') return 'Verifikasi dibatalkan atau tidak selesai.';
  if (error.name === 'InvalidStateError') return 'Pemulihan perangkat ini perlu didaftarkan ulang.';
  if (error.name === 'SecurityError') return 'Pemulihan perangkat tidak tersedia pada koneksi ini.';
  return 'Face ID / Touch ID / kunci perangkat tidak dapat digunakan.';
}

async function registerParentRecoveryCredential() {
  if (!hasParentPin()) throw new Error('PIN belum dibuat');
  if (!(await parentPlatformAuthenticatorAvailable())) throw new Error('platform-authenticator-unavailable');

  let userId = store.get('parentRecoveryUserId', '');
  if (!userId) {
    userId = bytesToBase64Url(randomBytes(32));
    store.set('parentRecoveryUserId', userId);
  }

  const publicKey = {
    challenge: randomBytes(32),
    rp: { name: 'HafizKu' },
    user: {
      id: base64UrlToBytes(userId),
      name: 'orang-tua-hafizku',
      displayName: 'Orang Tua HafizKu'
    },
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -257 }
    ],
    timeout: 60000,
    attestation: 'none',
    authenticatorSelection: {
      authenticatorAttachment: 'platform',
      residentKey: 'discouraged',
      userVerification: 'required'
    }
  };

  const credential = await navigator.credentials.create({ publicKey });
  if (!credential || !credential.rawId) throw new Error('credential-not-created');

  store.set('parentRecoveryCredentialId', bytesToBase64Url(credential.rawId));
  store.set('parentRecoveryEnabledAt', Date.now());
  return true;
}

async function verifyParentRecoveryCredential() {
  const credentialId = store.get('parentRecoveryCredentialId', '');
  if (!credentialId || !(await withDeadline(() => parentPlatformAuthenticatorAvailable(), 4000))) return false;

  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(32),
      allowCredentials: [{
        type: 'public-key',
        id: base64UrlToBytes(credentialId)
      }],
      userVerification: 'required',
      timeout: 60000
    }
  });

  return Boolean(assertion && assertion.rawId);
}

async function refreshParentRecoveryControls() {
  const status = $('parentRecoveryStatus');
  const button = $('btnSetupParentRecovery');
  const buttonText = $('parentRecoveryButtonText');
  if (!status || !button || !buttonText) return;

  const supported = await withDeadline(() => parentPlatformAuthenticatorAvailable(), 4000).catch(() => false);
  const enrolled = hasParentRecoveryCredential();

  status.classList.remove('is-on', 'is-off');
  if (!supported) {
    status.textContent = 'Tidak tersedia';
    status.classList.add('is-off');
    button.disabled = true;
    buttonText.textContent = 'Tidak didukung di perangkat ini';
    return;
  }

  button.disabled = !hasParentPin();
  if (enrolled) {
    status.textContent = 'Aktif';
    status.classList.add('is-on');
    buttonText.textContent = 'Daftarkan ulang perangkat';
  } else {
    status.textContent = 'Belum aktif';
    status.classList.add('is-off');
    buttonText.textContent = 'Aktifkan Face ID / Touch ID';
  }
}

async function prepareParentResetAvailability() {
  const button = $('btnHoldResetPin');
  const label = $('holdResetText');
  const help = $('parentResetHelp');
  if (!button || !label || !help) return;

  const supported = await withDeadline(() => parentPlatformAuthenticatorAvailable(), 4000).catch(() => false);
  const enrolled = hasParentRecoveryCredential();
  const enhanced = supported && enrolled;

  button.disabled = false;
  button.classList.remove('is-unavailable');
  label.textContent = 'Tahan 10 detik untuk reset';

  if (enhanced) {
    help.textContent = 'Tetap tekan sampai animasi penuh. Setelah itu Face ID / Touch ID / kunci perangkat akan diminta.';
  } else if (enrolled) {
    help.textContent = 'Verifikasi perangkat sementara belum tersedia. Coba lagi; PIN tidak direset tanpa verifikasi.';
  } else {
    help.textContent = 'Tetap tekan sampai animasi penuh. Karena pemulihan perangkat belum aktif, PIN akan direset setelah hold 10 detik.';
  }
}

function bytesToHex(bytes) {
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}

function makeParentSalt() {
  if (window.crypto && window.crypto.getRandomValues) {
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    return bytesToHex(bytes);
  }
  return String(Date.now()) + '-' + String(Math.random()).slice(2);
}

async function hashParentPin(pin, salt) {
  const payload = String(salt) + ':' + String(pin);
  if (window.crypto && window.crypto.subtle && window.TextEncoder) {
    const data = new TextEncoder().encode(payload);
    const digest = await window.crypto.subtle.digest('SHA-256', data);
    return 'sha256:' + bytesToHex(new Uint8Array(digest));
  }

  // Fallback hanya untuk browser lama. Bukan kriptografi kuat, tetapi tetap
  // menghindari penyimpanan PIN dalam bentuk angka mentah.
  let hash = 2166136261;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return 'fallback:' + (hash >>> 0).toString(16);
}

async function saveParentPin(pin, stillCurrent = () => true) {
  const salt = makeParentSalt();
  const hash = await withDeadline(() => hashParentPin(pin, salt), 5000);
  if (!stillCurrent()) return false;
  store.set('parentPinSalt', salt);
  store.set('parentPinHash', hash);
  store.set('parentGateEnabled', true);
  store.set('parentPinAttempts', 0);
  store.set('parentPinLockedUntil', 0);
  parentGateState.attempts = 0;
  parentGateState.lockedUntil = 0;
  return true;
}

async function verifyParentPin(pin) {
  const salt = store.get('parentPinSalt', '');
  const expected = store.get('parentPinHash', '');
  if (!salt || !expected) return false;
  return (await withDeadline(() => hashParentPin(pin, salt), 5000)) === expected;
}

function clearParentGateLockTimer() {
  if (parentGateState.lockTimer) clearTimeout(parentGateState.lockTimer);
  parentGateState.lockTimer = null;
}

function setParentGateError(message) {
  const el = $('parentPinError');
  if (el) el.textContent = message || '';
}

function resetParentPinInput() {
  const input = $('parentPinInput');
  if (!input) return;
  input.value = '';
  input.disabled = false;
  $('btnParentPinSubmit').disabled = false;
  requestAnimationFrame(() => input.focus());
}

function setParentResetView(show) {
  const form = $('parentPinForm');
  const box = $('parentResetBox');
  const note = $('parentGateNote');
  const iconUse = $('parentGate') && $('parentGate').querySelector('.parent-gate__icon use');
  if (!form || !box) return;

  cancelParentResetHold();
  form.classList.toggle('hidden', show);
  box.classList.toggle('hidden', !show);
  if (note) note.classList.toggle('hidden', show);
  if (iconUse) iconUse.setAttribute('href', show ? '#i-refresh' : '#i-lock');

  if (show) {
    $('parentGateTitle').textContent = 'Lupa PIN?';
    $('parentGateHint').textContent = 'Tahan 10 detik, lalu verifikasi Face ID / Touch ID / kunci perangkat.';
    prepareParentResetAvailability();
  } else {
    updateParentGateCopy();
    setParentGateError('');
    resetParentPinInput();
  }
}

function cancelParentResetHold() {
  if (parentGateState.resetHoldFrame) cancelAnimationFrame(parentGateState.resetHoldFrame);
  parentGateState.resetHoldFrame = 0;
  parentGateState.resetHoldStartedAt = 0;
  const btn = $('btnHoldResetPin');
  const label = $('holdResetText');
  if (btn) {
    btn.classList.remove('is-holding');
    btn.style.setProperty('--hold-progress', '0%');
  }
  if (label && !parentGateState.resetHoldDone) label.textContent = 'Tahan 10 detik untuk reset';
}

function performForgottenPinReset() {
  store.del('parentPinHash');
  store.del('parentPinSalt');
  store.set('parentPinAttempts', 0);
  store.set('parentPinLockedUntil', 0);
  store.set('parentGateEnabled', true);
  parentGateState.attempts = 0;
  parentGateState.lockedUntil = 0;
  parentGateState.pendingLevel = null;

  cancelParentResetHold();
  parentGateState.resetHoldDone = false;
  $('parentResetBox').classList.add('hidden');
  $('parentPinForm').classList.remove('hidden');
  $('parentGateNote').classList.remove('hidden');
  const iconUse = $('parentGate').querySelector('.parent-gate__icon use');
  if (iconUse) iconUse.setAttribute('href', '#i-lock');

  parentGateState.mode = 'setup-first';
  parentGateState.firstPin = '';
  updateParentGateCopy();
  setParentGateError('Identitas orang tua terverifikasi. PIN lama direset. Buat PIN baru.');
  resetParentPinInput();
  renderLevels();
}

async function completeForgottenPinResetHold() {
  const generation = parentGateState.gateGeneration;
  const isCurrent = () => generation === parentGateState.gateGeneration && !$('parentGate').classList.contains('hidden');
  const button = $('btnHoldResetPin');
  const label = $('holdResetText');
  const help = $('parentResetHelp');
  parentGateState.resetHoldDone = true;
  parentGateState.resetHoldStartedAt = 0;
  parentGateState.resetHoldFrame = 0;
  if (button) {
    button.classList.remove('is-holding');
    button.style.setProperty('--hold-progress', '100%');
    button.disabled = true;
  }

  const enrolled = hasParentRecoveryCredential();
  const supported = await withDeadline(() => parentPlatformAuthenticatorAvailable(), 4000).catch(() => null);
  if (!isCurrent()) return;
  if (enrolled && supported !== true) {
    parentGateState.resetHoldDone = false;
    if (button) { button.disabled = false; button.style.setProperty('--hold-progress', '0%'); }
    if (label) label.textContent = 'Tahan 10 detik untuk coba lagi';
    if (help) help.textContent = 'Verifikasi perangkat belum tersedia. PIN belum diubah.';
    return;
  }

  if (!supported || !enrolled) {
    if (label) label.textContent = 'Reset PIN…';
    if (help) help.textContent = 'Hold 10 detik selesai. PIN lama sedang direset.';
    setTimeout(() => { if (isCurrent()) performForgottenPinReset(); }, 250);
    return;
  }

  if (label) label.textContent = 'Verifikasi perangkat…';
  if (help) help.textContent = 'Gunakan Face ID / Touch ID / kunci perangkat untuk mengonfirmasi bahwa Anda orang tua.';

  parentGateState.nativeVerification = generation;
  try {
    const ok = await verifyParentRecoveryCredential();
    if (!isCurrent()) return;
    if (!ok) throw new Error('recovery-verification-failed');
    performForgottenPinReset();
  } catch (error) {
    if (!isCurrent()) return;
    parentGateState.resetHoldDone = false;
    if (button) {
      button.disabled = false;
      button.style.setProperty('--hold-progress', '0%');
    }
    if (label) label.textContent = 'Tahan 10 detik untuk coba lagi';
    if (help) help.textContent = parentRecoveryFriendlyName(error) + ' PIN belum diubah.';
  } finally {
    if (parentGateState.nativeVerification === generation) parentGateState.nativeVerification = null;
  }
}

function startParentResetHold(event) {
  if (!hasParentPin() || parentGateState.resetHoldStartedAt) return;
  event.preventDefault();
  const btn = $('btnHoldResetPin');
  const label = $('holdResetText');
  parentGateState.resetHoldDone = false;
  parentGateState.resetHoldStartedAt = performance.now();
  btn.classList.add('is-holding');

  if (btn.setPointerCapture && event.pointerId !== undefined) {
    try { btn.setPointerCapture(event.pointerId); } catch (error) {}
  }

  const tick = now => {
    if (!parentGateState.resetHoldStartedAt) return;
    const elapsed = now - parentGateState.resetHoldStartedAt;
    const ratio = Math.min(1, elapsed / PARENT_RESET_HOLD_MS);
    const pct = Math.round(ratio * 100);
    const remain = Math.max(0, Math.ceil((PARENT_RESET_HOLD_MS - elapsed) / 1000));
    btn.style.setProperty('--hold-progress', pct + '%');
    if (label) label.textContent = ratio >= 1 ? 'Reset PIN…' : 'Tetap tahan · ' + remain + ' detik';

    if (ratio >= 1) {
      parentGateState.resetHoldStartedAt = 0;
      parentGateState.resetHoldFrame = 0;
      completeForgottenPinResetHold();
      return;
    }
    parentGateState.resetHoldFrame = requestAnimationFrame(tick);
  };
  parentGateState.resetHoldFrame = requestAnimationFrame(tick);
}

function updateParentGateCopy() {
  const title = $('parentGateTitle');
  const hint = $('parentGateHint');
  const submit = $('btnParentPinSubmit');
  if (!title || !hint || !submit) return;

  const mode = parentGateState.mode;
  if (mode === 'setup-first') {
    title.textContent = 'Buat PIN Orang Tua';
    hint.textContent = 'Buat PIN 4 digit agar anak tidak dapat mengubah pengaturan.';
    submit.textContent = 'Lanjut';
  } else if (mode === 'setup-confirm') {
    title.textContent = 'Ulangi PIN';
    hint.textContent = 'Masukkan kembali PIN 4 digit yang baru dibuat.';
    submit.textContent = 'Simpan PIN';
  } else if (mode === 'change-verify') {
    title.textContent = 'Ubah PIN';
    hint.textContent = 'Masukkan PIN saat ini terlebih dahulu.';
    submit.textContent = 'Lanjut';
  } else if (mode === 'change-first') {
    title.textContent = 'PIN Baru';
    hint.textContent = 'Buat PIN baru 4 digit.';
    submit.textContent = 'Lanjut';
  } else if (mode === 'change-confirm') {
    title.textContent = 'Ulangi PIN Baru';
    hint.textContent = 'Masukkan kembali PIN baru untuk memastikan.';
    submit.textContent = 'Simpan PIN';
  } else {
    if (parentGateState.pendingLevel) {
      title.textContent = parentGateState.pendingLevel === 'enable-focus' ? 'Aktifkan Mode Fokus' : 'Buka Semua Surah';
      hint.textContent = parentGateState.pendingLevel === 'enable-focus'
        ? 'Masukkan PIN Orang Tua untuk mengunci latihan ke surah target.'
        : 'Koleksi terkunci selama Mode Fokus. Masukkan PIN Orang Tua untuk membuka sementara.';
    } else {
      title.textContent = 'Pengaturan Orang Tua';
      hint.textContent = 'Masukkan PIN 4 digit untuk membuka pengaturan.';
    }
    submit.textContent = 'Masuk';
  }
  const forgot = $('btnForgotParentPin');
  const canRecover = hasParentPin() &&
    parentGateState.attempts >= PARENT_FORGOT_VISIBLE_AFTER &&
    ['unlock','change-verify'].includes(mode);
  if (forgot) forgot.classList.toggle('hidden', !canRecover);
}

function openParentGate(mode) {
  parentGateState.gateGeneration++;
  clearParentGateLockTimer();
  parentGateState.mode = mode || 'unlock';
  parentGateState.firstPin = '';
  parentGateState.attempts = store.get('parentPinAttempts', parentGateState.attempts || 0);
  parentGateState.lockedUntil = store.get('parentPinLockedUntil', parentGateState.lockedUntil || 0);
  setParentGateError('');
  if ($('parentResetBox')) $('parentResetBox').classList.add('hidden');
  if ($('parentPinForm')) $('parentPinForm').classList.remove('hidden');
  if ($('parentGateNote')) $('parentGateNote').classList.remove('hidden');
  const gateIcon = $('parentGate') && $('parentGate').querySelector('.parent-gate__icon use');
  if (gateIcon) gateIcon.setAttribute('href', '#i-lock');
  updateParentGateCopy();
  $('parentGate').classList.remove('hidden');
  if (parentGateState.lockedUntil > Date.now()) {
    applyParentGateLock();
  } else {
    if (parentGateState.lockedUntil) {
      parentGateState.attempts = 0;
      parentGateState.lockedUntil = 0;
      store.set('parentPinAttempts', 0);
      store.set('parentPinLockedUntil', 0);
    }
    resetParentPinInput();
  }
}

function closeParentGate(restoreFocus = true) {
  parentGateState.gateGeneration++;
  parentGateState.nativeVerification = null;
  clearParentGateLockTimer();
  parentGateState.resetHoldDone = false;
  cancelParentResetHold();
  parentGateState.firstPin = '';
  parentGateState.pendingLevel = null;
  $('parentGate').classList.add('hidden');
  setParentGateError('');
  if (restoreFocus && $('btnSheet')) $('btnSheet').focus();
}

function applyParentGateLock() {
  const remaining = Math.max(0, parentGateState.lockedUntil - Date.now());
  const seconds = Math.ceil(remaining / 1000);
  const input = $('parentPinInput');
  const submit = $('btnParentPinSubmit');
  if (remaining <= 0) {
    parentGateState.attempts = 0;
    parentGateState.lockedUntil = 0;
    store.set('parentPinAttempts', 0);
    store.set('parentPinLockedUntil', 0);
    if (input) input.disabled = false;
    if (submit) submit.disabled = false;
    setParentGateError('Silakan coba lagi.');
    updateParentGateCopy();
    resetParentPinInput();
    return;
  }
  if (input) input.disabled = true;
  if (submit) submit.disabled = true;
  setParentGateError('Terlalu banyak percobaan. Coba lagi dalam ' + seconds + ' detik.');
  parentGateState.lockTimer = setTimeout(applyParentGateLock, 1000);
}

function registerWrongParentPin() {
  parentGateState.attempts += 1;
  store.set('parentPinAttempts', parentGateState.attempts);
  const left = PARENT_MAX_ATTEMPTS - parentGateState.attempts;
  if (left <= 0) {
    parentGateState.lockedUntil = Date.now() + PARENT_LOCK_MS;
    store.set('parentPinLockedUntil', parentGateState.lockedUntil);
    applyParentGateLock();
    return;
  }
  setParentGateError('PIN belum benar. ' + left + ' percobaan tersisa.');
  updateParentGateCopy();
  resetParentPinInput();
}

function updateParentSecurityControls() {
  const toggle = $('btnParentProtection');
  const change = $('btnChangeParentPin');
  if (toggle) {
    toggle.setAttribute('aria-checked', String(parentProtectionEnabled()));
    toggle.disabled = focusModeEnabled();
  }
  $('pinPolicyHint').textContent = focusModeEnabled()
    ? 'PIN wajib selama Mode Fokus aktif. Nonaktifkan Mode Fokus terlebih dahulu jika ingin mengubah proteksi.'
    : 'PIN melindungi pengaturan orang tua. Biarkan aktif agar anak tidak mengubah pengaturan.';
  if (change) change.disabled = !hasParentPin();
  refreshParentRecoveryControls();
}

function activateLevel(levelKey) {
  if (levelKey !== 'focus' && !LEVELS.some(l => l.key === levelKey)) return false;
  if (browseLevelRequiresPin(levelKey)) return false;
  if (levelKey === 'focus') libraryAccessGranted = false;
  resetHomeFilters(levelKey === 'focus' ? 'focus' : 'home');
  $('levelPanel').open = false;
  state.level = levelKey;
  store.set('level', state.level);
  renderLevels();
  if (!$('viewSurah').classList.contains('hidden')) backHome();
  else renderGrid();
  return true;
}

function requestLevelChange(levelKey) {
  if (!browseLevelRequiresPin(levelKey)) return activateLevel(levelKey);
  parentGateState.pendingLevel = 'all';
  openParentGate(hasParentPin() ? 'unlock' : 'setup-first');
  return false;
}
function activateFocusMode() {
  if (!state.focus.size || !hasParentPin()) return false;
  store.set('parentGateEnabled', true);
  store.set('focusModeEnabled', true);
  libraryAccessGranted = false;
  closeSheet(false);
  activateLevel('focus');
  window.scrollTo({top:0,behavior:'auto'});
  toast('Mode Fokus aktif · koleksi terkunci');
  return true;
}
function finishParentGateAction(pendingLevel) {
  if (pendingLevel === 'enable-focus') {
    if (!activateFocusMode()) openSheet();
    return;
  }
  if (pendingLevel) {
    // Grant only this in-memory library visit, after successful PIN verification.
    libraryAccessGranted = focusModeEnabled();
    activateLevel('all');
    window.scrollTo({top:0,behavior:'auto'});
    toast('Koleksi dibuka sementara oleh orang tua');
    return;
  }
  openSheet();
}
function requestParentSettings() {
  if (focusModeEnabled() && libraryAccessGranted) {
    libraryAccessGranted = false;
    activateLevel('focus');
  }
  parentGateState.pendingLevel = null;
  if (!parentProtectionEnabled()) {
    openSheet();
    return;
  }
  openParentGate(hasParentPin() ? 'unlock' : 'setup-first');
}

function requestParentSettingsForPin() {
  parentGateState.pendingLevel = null;
  openParentGate(hasParentPin() ? 'unlock' : 'setup-first');
}
function beginChangeParentPin() {
  closeSheet(false);
  openParentGate('change-verify');
}

async function submitParentPin(pin) {
  const generation = parentGateState.gateGeneration;
  const isCurrent = () => generation === parentGateState.gateGeneration && !$('parentGate').classList.contains('hidden');
  if (parentGateState.lockedUntil > Date.now()) {
    applyParentGateLock();
    return;
  }
  if (!parentPinIsValid(pin)) {
    setParentGateError('PIN harus terdiri dari tepat 4 angka.');
    resetParentPinInput();
    return;
  }

  const mode = parentGateState.mode;
  if (mode === 'setup-first' || mode === 'change-first') {
    parentGateState.firstPin = pin;
    parentGateState.mode = mode === 'setup-first' ? 'setup-confirm' : 'change-confirm';
    setParentGateError('');
    updateParentGateCopy();
    resetParentPinInput();
    return;
  }

  if (mode === 'setup-confirm' || mode === 'change-confirm') {
    if (pin !== parentGateState.firstPin) {
      const change = mode === 'change-confirm';
      parentGateState.mode = change ? 'change-first' : 'setup-first';
      parentGateState.firstPin = '';
      updateParentGateCopy();
      setParentGateError('PIN tidak sama. Silakan buat ulang.');
      resetParentPinInput();
      return;
    }
    if (!(await saveParentPin(pin, isCurrent)) || !isCurrent()) return;
    const changed = mode === 'change-confirm';
    const pendingLevel = parentGateState.pendingLevel;
    parentGateState.pendingLevel = null;
    closeParentGate(false);
    finishParentGateAction(pendingLevel);
    if (!pendingLevel) toast(changed ? 'PIN Orang Tua sudah diubah' : 'PIN aktif · pemulihan perangkat tersedia di Keamanan');
    return;
  }

  const ok = await verifyParentPin(pin);
  if (!isCurrent()) return;
  if (!ok) {
    registerWrongParentPin();
    return;
  }

  parentGateState.attempts = 0;
  parentGateState.lockedUntil = 0;
  store.set('parentPinAttempts', 0);
  store.set('parentPinLockedUntil', 0);
  if (mode === 'change-verify') {
    parentGateState.mode = 'change-first';
    parentGateState.firstPin = '';
    setParentGateError('');
    updateParentGateCopy();
    resetParentPinInput();
    return;
  }

  const pendingLevel = parentGateState.pendingLevel;
  parentGateState.pendingLevel = null;
  closeParentGate(false);
  finishParentGateAction(pendingLevel);
}


function toast(msg) {
  const t = $('toast');
  $('toastText').textContent = msg;
  t.classList.add('is-on');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('is-on'), 2800);
}

/* ---------- langit bintang (elemen khas app ini) ---------- */
const SKY_SLOTS = 24;
function renderSky() {
  const sky = $('sky');
  const shown = state.stars % SKY_SLOTS;
  const moons = Math.floor(state.stars / SKY_SLOTS);
  sky.querySelectorAll('.sky__star').forEach(n => n.remove());
  for (let i = 0; i < shown; i++) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', 'sky__star');
    s.setAttribute('aria-hidden', 'true');
    // posisi ditentukan dari indeks, bukan acak, supaya bintang tidak berpindah
    s.style.left = (7 + ((i * 17) % 40)) + 'px';
    s.style.top = (7 + ((i * 13) % 34)) + 'px';
    s.style.animationDelay = (i % 7) * 0.3 + 's';
    s.innerHTML = '<use href="#i-star"></use>';
    sky.appendChild(s);
  }
  $('skyCount').textContent = state.stars;
  sky.setAttribute('aria-label',
    `Langit bintang, ${state.stars} bintang terkumpul` + (moons ? `, ${moons} langit penuh` : ''));
}
function addStar(n) {
  state.stars += n;
  store.set('stars', state.stars);
  if (!sessionSuspended) renderSky();
  if (state.stars > 0 && state.stars % SKY_SLOTS === 0) toast('Langitmu penuh bintang! Masyaallah');
}

/* ---------- layar 1: daftar surah ---------- */
function renderLevels() {
  const choices = [LEVELS.find(l => l.key === 'all'), ...LEVELS.filter(l => l.key !== 'all')];
  $('levels').innerHTML = choices.map(l => `
    <button class="chip" type="button" data-level="${l.key}" aria-pressed="${l.key === state.level}">
      ${l.key === 'all' ? 'Semua panjang' : esc(l.hint)}
    </button>`).join('');
  $('levelCurrent').textContent = state.level === 'all' && homeFilter === 'all' ? 'Filter' : 'Filter aktif';
}

function getMarker(surahId) {
  return +((state.markers && state.markers[surahId]) || 0);
}
function setMarker(surahId, ayahNo) {
  state.markers = state.markers || {};
  state.markers[surahId] = ayahNo;
  store.set('markers', state.markers);
}
function clearMarker(surahId) {
  state.markers = state.markers || {};
  delete state.markers[surahId];
  store.set('markers', state.markers);
}
function renderMarkerSummary() {
  if (!FEATURES.memorizationMarker) {
    const panel = $('markerPanel');
    if (panel) panel.classList.add('hidden');
    return;
  }
  const text = $('markerText');
  const btn = $('btnClearMarker');
  if (!text || !btn || !state.surah) return;
  const ayah = getMarker(state.surah.id);
  const panel = $('markerPanel');
  if (ayah) {
    text.textContent = `Ayat ${ayah}`;
    btn.classList.remove('hidden');
    if (panel) panel.classList.remove('hidden');
  } else {
    text.textContent = '';
    btn.classList.add('hidden');
    if (panel) panel.classList.add('hidden');
  }
}

function surahSaved(s) {
  for (let i = 0; i < s.n; i++) if (!state.saved.has(s.start + i)) return false;
  return s.n > 0;
}

// Search and offline filters never widen the PIN-approved level.
// Original raster artwork from the approved HafizKu reference kit.
// These 15 reusable visual categories are mnemonic cues, not verse interpretation.
// No representations of Allah, angels, prophets, or complete humans/animals.
const SURAH_ART_THEMES = Object.freeze({"1":"garden","78":"sky","79":"garden","80":"garden","81":"sun","82":"sky","83":"dawn","84":"sky","85":"dusk","86":"night","87":"garden","88":"sky","89":"dawn","90":"garden","91":"sun","92":"night","93":"sun","94":"garden","95":"garden","96":"sky","97":"night","98":"sky","99":"dusk","100":"dawn","101":"dawn","102":"sun","103":"garden","104":"garden","105":"dusk","106":"dawn","107":"garden","108":"sky","109":"sky","110":"garden","111":"sun","112":"dusk","113":"dawn","114":"night"});
// One unique illustration for Al-Fatihah and every surah in Juz 30.
function surahArt(s) { return './icons/surah-unique/' + String(s.id).padStart(3, '0') + (s.id === 1 ? '.svg' : '.webp') + '?v=20261130ui16'; }
function surahTheme(s) { return SURAH_ART_THEMES[s.id] || s.sky; }
let homeFilter = 'all';
let homeNav = 'home';
let homeQuery = '';
let lastGridMarkup = null;
function setGridMarkup(markup) {
  if (markup === lastGridMarkup) return;
  $('grid').innerHTML = markup;
  lastGridMarkup = markup;
}
function resetHomeFilters(nav = 'home') {
  homeFilter = 'all'; homeNav = nav; homeQuery = '';
  const search = $('surahSearch'); if (search) search.value = '';
}
function renderHomeChrome(hafal, scopedCount, visibleCount) {
  const inFocus = state.level === 'focus';
  homeNav = inFocus ? 'focus' : 'home';
  const total = state.focus.size;
  const done = Array.from(state.focus).filter(id => hafal.has(id)).length;
  $('homeTitle').textContent = inFocus ? 'Hafalanku' : 'Semua Surah';
  $('scopeSummary').textContent = inFocus
    ? (total ? total + ' surah dalam program latihan' : 'Latihan bersama orang tua')
    : visibleCount + (visibleCount !== scopedCount ? ' dari ' + scopedCount : '') + ' surah · Al-Fatihah & Juz 30';
  $('focusModeBadge').classList.toggle('hidden', !inFocus || !focusModeEnabled());
  $('libraryAccessBanner').classList.toggle('hidden', inFocus || !focusModeEnabled() || !libraryAccessGranted);
  $('browseTools').classList.toggle('hidden', inFocus);
  $('goalPanel').classList.toggle('hidden', !inFocus || total === 0);
  $('goalSummary').textContent = done + ' dari ' + total + ' surah selesai didengarkan';
  $('goalProgress').max = Math.max(1, total);
  $('goalProgress').value = done;
  $('goalCount').textContent = done + ' / ' + total;
  const next = inFocus ? nextPracticeTarget(hafal) : null;
  $('btnContinue').classList.toggle('hidden', !next);
  $('continueLabel').textContent = next && done === total ? 'Ulangi latihan' : 'Lanjutkan latihan';
  $('continueName').textContent = next ? next.name + ' · ' + next.n + ' ayat' : '';
  $('targetListTitle').classList.toggle('hidden', !inFocus || total === 0);
  $('targetListCount').textContent = total + ' surah';
  $('navLibraryLock').classList.toggle('hidden', !browseLevelRequiresPin('all'));
  $('navParentLock').classList.toggle('hidden', !parentProtectionEnabled());
  $('navSurah').setAttribute('aria-label', browseLevelRequiresPin('all') ? 'Surah, terkunci, perlu PIN Orang Tua' : 'Surah');
  $('btnSheet').setAttribute('aria-label', parentProtectionEnabled() ? 'Orang Tua, perlu PIN' : 'Orang Tua');
  $('levelCurrent').textContent = state.level === 'all' && homeFilter === 'all' ? 'Filter' : 'Filter aktif';
  document.querySelectorAll('[data-filter]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.filter === homeFilter)));
  document.querySelectorAll('[data-nav]').forEach(b => {
    if (b.dataset.nav === homeNav && $('viewSurah').classList.contains('hidden')) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}
function renderGrid() {
  // Defence in depth: a stale level/filter must never widen the child view.
  if (browseLevelRequiresPin(state.level)) {
    state.level = 'focus';
    resetHomeFilters('focus');
  }
  const inFocus = state.level === 'focus';
  const level = LEVELS.find(l => l.key === state.level) || LEVELS.find(l => l.key === 'all');
  const scoped = inFocus ? SURAHS.filter(s => state.focus.has(s.id)) : SURAHS.filter(s => canOpenSurah(s) && level.test(s));
  const hafal = new Set(store.get('hafal', []));
  const query = homeQuery.trim().toLocaleLowerCase('id').replace(/['’\-\s]/g, '');
  const list = scoped.filter(s => {
    if (inFocus) return true;
    if (homeFilter === 'offline' && !surahSaved(s)) return false;
    if (homeFilter === 'unfinished' && hafal.has(s.id)) return false;
    const haystack = [s.name, s.ar, s.meaning, String(s.id)].join(' ').toLocaleLowerCase('id').replace(/['’\-\s]/g, '');
    return !query || haystack.includes(query);
  });
  renderHomeChrome(hafal, scoped.length, list.length);

  if (!scoped.length && state.level === 'focus') {
    setGridMarkup(`<div class="empty-focus empty-target"><img class="empty-icon" src="./icons/reference/book.webp" width="128" height="128" alt=""><b>Belum ada target hafalan</b><span>Minta orang tua memilih surah untuk latihanmu.</span><button type="button" class="btn btn--go" data-empty-settings="true">Atur target bersama orang tua</button></div>`);
    return;
  }

  if (!list.length) {
    setGridMarkup('<div class="empty-focus"><b>' + (homeFilter === 'offline' && !homeQuery ? 'Belum ada surah tersimpan' : 'Belum ada surah yang cocok') + '</b><span>' + (homeFilter === 'offline' ? 'Pilih surah untuk menyimpan audio saat terhubung internet.' : 'Coba kata kunci atau panjang surah yang lain.') + '</span><button class="btn btn--soft" type="button" data-reset-filters="true">Hapus filter</button></div>');
    return;
  }
  setGridMarkup(list.map((s, index) => `
    <button class="card card--${surahTheme(s)}" type="button" data-id="${s.id}">
      <span class="card__head">
        <span class="card__labels">
          <span class="card__no">${s.id}</span>
          <span class="card__badges">
          ${hafal.has(s.id) ? `<span class="card__badge">${icon('i-check')}<span class="sr-only">Sudah pernah selesai</span></span>` : ''}
          ${FEATURES.memorizationMarker && getMarker(s.id) ? `<span class="card__badge card__badge--marker">${icon('i-bookmark')}<span>Ayat ${getMarker(s.id)}</span></span>` : ''}
          ${surahSaved(s) ? `<span class="card__badge">${icon('i-saved')}<span class="sr-only">Tersimpan, bisa tanpa internet</span></span>` : ''}
          </span>
        </span>
        <span class="card__art">
          <img class="card__sym" src="${surahArt(s)}" alt="" width="384" height="384" loading="${index < 6 ? 'eager' : 'lazy'}" decoding="async">
        </span>
      </span>
      <span class="card__copy">
        <span class="card__ar" dir="rtl" lang="ar">${esc(s.ar)}</span>
        <span class="card__name">${esc(s.name)}</span>
        <span class="card__meaning">${esc(s.meaning)}</span>
      </span>
      <span class="card__meta"><span>${s.n} ayat</span>${icon('i-chevron-right','ico card__chev')}</span>
    </button>`).join(''));
}

/* ---------- layar 2: pemutar ---------- */
function openSurah(s) {
  if (sessionSuspended) return false;
  if (!canOpenSurah(s)) {
    if (!sessionSuspended) toast('Surah di luar target. Buka koleksi dengan PIN Orang Tua.');
    return false;
  }
  cancelTextLoad();
  cancelSave();
  stopAll();
  setTextStatus('');
  state.surah = s;
  state.verses = Array.from({ length: s.n }, (_, i) => ({ no: i + 1, global: s.start + i }));

  const view = $('viewSurah');
  view.classList.remove('card--dawn', 'card--sun', 'card--sky', 'card--garden', 'card--dusk', 'card--night');
  view.classList.add('card--' + surahTheme(s));
  $('hero').className = 'hero card--' + surahTheme(s);
  $('heroSym').src = surahArt(s);
  $('heroNumber').textContent = 'Surah ' + s.id;
  $('heroAr').textContent = s.ar;
  $('heroName').textContent = s.name;
  $('heroMeta').textContent = `${s.n} ayat · ${s.meaning}`;

  renderSegs();
  renderVerses();
  renderMarkerSummary();
  updateSaveBtn();

  $('viewHome').classList.add('hidden');
  $('viewSurah').classList.remove('hidden');
  document.body.classList.add('is-surah');
  document.querySelectorAll('[data-nav]').forEach(b => b.removeAttribute('aria-current'));
  renderAudioProgress();
  window.scrollTo({ top: 0, behavior: 'auto' });
  $('btnBack').focus();

  loadText(s);
  return true;
}

function backHome() {
  cancelTextLoad();
  cancelSave();
  stopAll();
  state.surah = null;
  state.verses = [];
  setTextStatus('');
  $('viewSurah').classList.add('hidden');
  document.body.classList.remove('is-surah');
  $('viewHome').classList.remove('hidden');
  renderGrid();
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function renderSegs() {
  $('segRepeat').innerHTML = REPEATS.map(r => `
    <button class="chip" type="button" data-repeat="${r}" aria-pressed="${r === state.repeat}">${r}×</button>`).join('');
  $('segSurahRepeat').innerHTML = REPEATS.map(r => `
    <button class="chip" type="button" data-surah-repeat="${r}" aria-pressed="${r === state.surahRepeat}">${r}×</button>`).join('');
  $('segGap').innerHTML = GAPS.map(g => `
    <button class="chip" type="button" data-gap="${g}" aria-pressed="${g === state.gap}">${g === 0 ? 'Tanpa' : g + ' dtk'}</button>`).join('');
  $('segSpeed').innerHTML = SPEEDS.map(v => `
    <button class="chip" type="button" data-speed="${v}" aria-pressed="${v === state.speed}">${v + '×'}</button>`).join('');
  const info = $('playerInfo');
  const reciter = RECITERS.find(r => r.id === state.reciter);
  if (info) info.textContent = (reciter ? reciter.name : RECITERS[0].name) + ' · Ayat ' + state.repeat + '× · Surah ' + state.surahRepeat + '× · ' + (state.gap ? state.gap + ' dtk jeda' : 'tanpa jeda') + ' · ' + state.speed + '×';
}

function renderVerses() {
  const hasText = state.verses.some(v => v.ar);
  const wrap = $('ayat');
  const marker = state.surah ? getMarker(state.surah.id) : 0;
  // Al-Fatihah already includes the basmalah as verse 1.
  const basmalahHtml = state.surah && state.surah.id !== 1 && state.surah.id !== 9
    ? `<div class="basmalah" dir="rtl" lang="ar"><span class="basmalah__ar">${BASMALAH_AR}</span></div>`
    : '';

  if (state.hideText) {
    wrap.className = 'ayat ayat--numbers';
    wrap.innerHTML = state.verses.map((v, i) => `
      <div class="ayah-card ayah-tone-${i % 6} ${marker === v.no ? 'is-marked' : ''}">
        <button class="ayah-number" type="button" data-idx="${i}" id="ayah${i}" aria-label="Putar ayat ${v.no}">
          <span class="ayah__no">${v.no}</span>
          <span class="ayah-number__label">Ayat ${v.no}<small>Tekan untuk dengar</small></span>
          <span class="ayah-number__play" data-cue="${i}">${icon('i-play')}</span>
          <span class="sr-only" data-status="${i}">Ayat ${v.no}</span>
        </button>
        <button class="ayah-mark-btn ${marker === v.no ? 'is-on' : ''}" type="button" data-mark="${v.no}" aria-pressed="${marker === v.no}" aria-label="Tandai ayat ${v.no} sebagai hafalan saat ini">
          ${icon('i-bookmark')}
        </button>
      </div>`).join('');
    return;
  }

  wrap.className = 'ayat' + (hasText ? ' ayat--full' : '');
  wrap.innerHTML = basmalahHtml + state.verses.map((v, i) => `
    <div class="ayah-wrap ayah-tone-${i % 6} ${marker === v.no ? 'is-marked' : ''}">
      <button class="ayah" type="button" data-idx="${i}" id="ayah${i}">
        <span class="ayah__no" aria-hidden="true">${v.no}</span>
        <span class="ayah__body">
          <span class="sr-only">Ayat ${v.no}. </span>
          ${v.ar ? `<span class="ayah__ar" dir="rtl" lang="ar">${esc(v.ar)}</span>` : ''}
          ${v.latin ? `<span class="ayah__latin">${esc(v.latin)}</span>` : ''}
          ${v.id ? `<span class="ayah__id">${esc(v.id)}</span>` : ''}
          <span class="ayah__status" data-status="${i}">${v.ar ? '' : 'Ketuk untuk dengar'}</span>
        </span>
        <span class="ayah__cue" data-cue="${i}">${icon('i-play')}</span>
      </button>
      <button class="ayah-mark-btn ${marker === v.no ? 'is-on' : ''}" type="button" data-mark="${v.no}" aria-pressed="${marker === v.no}" aria-label="Tandai ayat ${v.no} sebagai hafalan saat ini">
        ${icon('i-bookmark')}
        <span>${marker === v.no ? 'Ditandai' : 'Tandai'}</span>
      </button>
    </div>`).join('');

}


/* ---------- teks ayat ---------- */
const EDITIONS = 'quran-uthmani,en.transliteration,id.indonesian';

function verseArabic(surahId, index, text) {
  const source = String(text || '');
  return index === 0 && surahId !== 1 && surahId !== 9 ? stripBasmalahArabic(source) : source;
}

let textJob = null;
function cancelTextLoad() {
  if (textJob) textJob.controller.abort();
  textJob = null;
}
function setTextStatus(message, retry = false) {
  $('textNetwork').classList.toggle('hidden', !message);
  $('textNetworkMessage').textContent = message;
  $('btnRetryText').classList.toggle('hidden', !retry);
}
function textIsComplete(rows, surah) {
  return Array.isArray(rows) && rows.length === surah.n &&
    rows.every(row => row && typeof row.ar === 'string' && row.ar.trim());
}
async function loadText(s, force = false) {
  if (!state.surah || state.surah.id !== s.id) return;
  if (textJob && textJob.id === s.id) return;
  cancelTextLoad();
  const cached = store.get('text:' + s.id, null);
  if (!force && textIsComplete(cached, s)) {
    const cleaned = cached.map((row, i) => ({ ...row, ar: verseArabic(s.id, i, row.ar) }));
    if (textIsComplete(cleaned, s)) {
      if (cached[0].ar !== cleaned[0].ar) store.set('text:' + s.id, cleaned);
      applyText(cleaned);
      setTextStatus('');
      return;
    }
  }
  const job = { id:s.id, controller:new AbortController() };
  textJob = job;
  setTextStatus('Mengambil teks ayat…');
  const current = () => textJob === job && state.surah && state.surah.id === s.id;
  try {
    const json = await withDeadline(async signal => {
      const res = await fetch(`https://api.alquran.cloud/v1/surah/${s.id}/editions/${EDITIONS}`, {signal, cache: force ? 'reload' : 'default'});
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }, TEXT_TIMEOUT_MS, job.controller.signal);
    if (!current()) return;
    const byId = {};
    json.data.forEach(e => { byId[e.edition.identifier] = e.ayahs; });
    const ar = byId['quran-uthmani'] || [];
    const tl = byId['en.transliteration'] || [];
    const id = byId['id.indonesian'] || [];
    if (ar.length !== s.n || ar.some((row, i) => row.number !== s.start + i)) {
      throw new Error('Integritas nomor ayat tidak sesuai');
    }
    const rows = Array.from({length:s.n}, (_, i) => ({
      ar: verseArabic(s.id, i, ar[i].text),
      latin: tl[i] ? tl[i].text : '',
      id: id[i] ? id[i].text : ''
    }));
    if (!textIsComplete(rows, s)) throw new Error('Teks ayat belum lengkap');
    store.set('text:' + s.id, rows);
    if (current()) { applyText(rows); setTextStatus(''); }
  } catch (error) {
    if (current() && !job.controller.signal.aborted) {
      setTextStatus(navigator.onLine ? 'Teks belum termuat. Audio tetap bisa diputar.'
                                    : 'Tanpa internet. Teks yang belum tersimpan dapat dimuat nanti.', true);
    }
  } finally {
    if (textJob === job) textJob = null;
  }
}

function applyText(rows) {
  state.verses.forEach((v, i) => {
    if (!rows[i]) return;
    v.ar = verseArabic(state.surah.id, i, rows[i].ar); v.latin = rows[i].latin; v.id = rows[i].id;
  });
  const keep = state.playing ? state.playing.idx : null;
  renderVerses();
  if (keep !== null) paintPlaying(keep);
}

function setStatusAll(msg) {
  document.querySelectorAll('[data-status]').forEach(n => { n.textContent = msg; });
}

/* ---------- pemutar ---------- */
function cueOf(i) { return document.querySelector(`[data-cue="${i}"]`); }
function statusOf(i) { return document.querySelector(`[data-status="${i}"]`); }

function paintPlaying(i) {
  const el = $('ayah' + i);
  if (el) el.classList.add('is-on');
  const cue = cueOf(i);
  if (cue) cue.innerHTML = icon(mediaPaused ? 'i-play' : 'i-pause');
  paintRepeat(i);
}

function paintRepeat(i) {
  const st = statusOf(i);
  if (!st || !state.playing) return;
  const { rep, target } = state.playing;
  let dots = '';
  if (target > 1) {
    dots = '<span class="rep-dots">' +
      Array.from({ length: Math.min(target, 10) }, (_, k) => `<i class="${k < rep ? 'on' : ''}"></i>`).join('') +
      '</span>';
  }
  st.innerHTML = `${mediaPaused ? 'Dijeda' : 'Sedang dibaca'} · ulangan ${rep}/${target}${dots}`;
}

function clearPaint(i) {
  const el = $('ayah' + i);
  if (el) el.classList.remove('is-on');
  const cue = cueOf(i);
  if (cue) cue.innerHTML = icon('i-play');
  const st = statusOf(i);
  if (st) st.textContent = state.verses[i] && state.verses[i].ar ? '' : 'Ketuk untuk dengar';
}

function renderAudioProgress() {
  const bar = $('audioProgress');
  if (!bar) return;
  const active = state.playing && audio;
  const duration = active && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
  const seconds = duration ? Math.max(0, Math.min(duration, audio.currentTime || 0)) : 0;
  const format = value => { const t = Math.floor(value); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
  const max = duration || 1;
  if (bar.max !== max) bar.max = max;
  if (bar.value !== seconds) bar.value = seconds;
  const time = format(seconds), length = format(duration);
  const cur = state.playing;
  const label = active
    ? (mediaPaused ? 'Dijeda · ' : '') + (cur.chain && cur.surahTarget > 1 ? 'Surah ' + cur.surahRound + '/' + cur.surahTarget + ' · ' : '') +
      'Ayat ' + (cur.idx + 1) + ' · Ulang ' + cur.rep + '/' + cur.target
    : 'Progres ayat';
  if ($('audioTime').textContent !== time) $('audioTime').textContent = time;
  if ($('audioDuration').textContent !== length) $('audioDuration').textContent = length;
  if ($('audioProgressLabel').textContent !== label) $('audioProgressLabel').textContent = label;
}
function stopAll() {
  clearAudioWatchdog();
  clearTimeout(state.timer);
  state.timer = null;
  pendingAudioStep = null;
  playbackGeneration++;
  const cur = state.playing;
  state.playing = null;
  mediaPaused = false;
  if (cur) clearPaint(cur.idx);
  if (audio) {
    try { audio.pause(); } catch (error) {}
    try { if (Number.isFinite(audio.duration)) audio.currentTime = 0; } catch (error) {}
  }
  releaseMediaSession();
  updateAllBtn(false);
  renderAudioProgress();
}

function playAyah(idx, chain, cycle = null) {
  // Only the internal continuation can advance a hidden session. New UI
  // playback requests still require a visible page and authorized surah.
  if ((sessionSuspended && !(chain && cycle)) || !canOpenSurah(state.surah) || !Number.isInteger(idx) || !state.verses[idx]) return;
  if (state.focus.has(state.surah.id) && +store.get('lastPracticedTarget', 0) !== state.surah.id) store.set('lastPracticedTarget', state.surah.id);
  if (state.playing && state.playing.idx === idx && !chain) {
    if (mediaPaused) resumeFromMediaControls(); else stopAll();
    return;
  }
  const wasChain = chain === undefined ? (state.playing ? state.playing.chain : false) : chain;
  clearAudioWatchdog();
  clearTimeout(state.timer);
  state.timer = null;
  pendingAudioStep = null;
  mediaPaused = false;
  if (state.playing) clearPaint(state.playing.idx);

  // A full-surah repeat count is fixed for this playback session. A new
  // Putar semua tap starts a new session; a single ayah never repeats the surah.
  const plan = wasChain ? (cycle || {round:1,total:state.surahRepeat}) : {round:1,total:1};
  state.playing = { idx, rep: 1, target: state.repeat, chain: !!wasChain, sourceIndex: 0,
                    surahRound: plan.round, surahTarget: plan.total };
  paintPlaying(idx);
  updateAllBtn(!!wasChain);
  start(idx);
}

function start(idx, sourceIndex = 0) {
  const cur = state.playing;
  if (!cur || cur.idx !== idx || !canOpenSurah(state.surah) || !state.verses[idx] || mediaPaused) return;
  const a = makeAudio();
  const sources = audioCandidates(state.surah.id, state.verses[idx].no);
  const safeIndex = Math.min(sourceIndex, sources.length - 1);
  const source = sources[safeIndex];
  cur.sourceIndex = safeIndex;
  activeAudioUrl = source;
  const generation = ++playbackGeneration;
  try {
    if (a.src !== source) a.src = source;
    else { try { a.currentTime = 0; } catch (error) {} }
    a.playbackRate = state.speed;
    configureMediaSession();
    armAudioWatchdog(a, generation, idx);
    renderAudioProgress();
    // play() remains in the tap call stack; do not await cache or network first.
    const promise = a.play();
    if (promise && promise.catch) promise.catch(error => handlePlayFailure(error, generation, idx));
  } catch (error) { handlePlayFailure(error, generation, idx); }
}

function handlePlayFailure(error, generation, idx) {
  if (generation !== playbackGeneration || !state.playing || state.playing.idx !== idx || mediaPaused) return;
  audioDiagnostics('play() ditolak', error);
  if (error && error.name === 'NotAllowedError') {
    pauseForMediaControls();
    const status = statusOf(idx);
    if (status) status.textContent = 'Ketuk untuk melanjutkan suara';
  } else if (!error || error.name !== 'AbortError') {
    onAudioError(error, generation);
  }
  // A current AbortError can be a transient iOS interruption. The watchdog
  // will recover it; intentionally cancelled attempts have another generation.
}

function runPendingAudioStep() {
  const step = pendingAudioStep;
  if (!step || mediaPaused) return;
  clearTimeout(state.timer);
  state.timer = null;
  pendingAudioStep = null;
  if (state.playing === step.cur && canOpenSurah(state.surah)) step.action();
}
function scheduleAudio(cur, action, delay) {
  pendingAudioStep = {cur,action};
  // A locked iOS page may suspend JS as soon as the current audio ends.
  // Continue immediately in the background rather than waiting on a timer.
  if (backgroundAudio()) { runPendingAudioStep(); return; }
  state.timer = setTimeout(runPendingAudioStep,delay);
}

function onEnded(event) {
  if (event && (event.currentTarget !== audio || !audio || !audio.ended)) return;
  const cur = state.playing;
  if (!cur || pendingAudioStep || mediaPaused || !audioAttempt || !canOpenSurah(state.surah)) return;
  clearAudioWatchdog();
  const gapMs = state.gap * 1000;

  if (cur.rep < cur.target) {
    cur.rep++;
    paintRepeat(cur.idx);
    renderAudioProgress();
    scheduleAudio(cur, () => start(cur.idx, cur.sourceIndex), gapMs);
    return;
  }

  addStar(1);

  if (cur.chain && cur.idx + 1 < state.verses.length) {
    const next = cur.idx + 1;
    clearPaint(cur.idx);
    scheduleAudio(cur, () => playAyah(next, true, {round:cur.surahRound,total:cur.surahTarget}), gapMs);
    return;
  }

  // A completed full pass earns the same reward as before, even if a later
  // pass is cancelled. Advance with the existing cancellable gap timer.
  if (cur.chain) {
    addStar(5);
    markHafal(state.surah.id);
    if (cur.surahRound < cur.surahTarget) {
      clearPaint(cur.idx);
      scheduleAudio(cur, () => playAyah(0, true, {round:cur.surahRound+1,total:cur.surahTarget}), gapMs);
      return;
    }
  }
  stopAll();
  if (cur.chain) {
    toast(cur.surahTarget > 1
      ? 'Alhamdulillah! Selesai ' + cur.surahTarget + ' putaran surah'
      : 'Selesai satu surah! Kamu dapat 5 bintang');
  }
}

function onAudioError(error, generation = playbackGeneration) {
  const cur = state.playing;
  if (generation !== playbackGeneration || !cur || !canOpenSurah(state.surah) || !state.verses[cur.idx] || pendingAudioStep || mediaPaused) return;
  clearAudioWatchdog();
  audioDiagnostics('media gagal', error);
  const idx = cur.idx;
  const sources = audioCandidates(state.surah.id, state.verses[idx].no);
  const next = (cur.sourceIndex || 0) + 1;
  if (next < sources.length) {
    const status = statusOf(idx);
    if (status) status.textContent = navigator.onLine ? 'Mencoba sumber suara cadangan…' : 'Mencoba audio tersimpan cadangan…';
    start(idx, next);
    return;
  }
  stopAll();
  disposeAudio();
  const status = statusOf(idx);
  if (status) status.textContent = navigator.onLine ? 'Suara belum bisa diputar — coba lagi atau pilih qari lain' : 'Audio ayat ini belum tersimpan. Sambungkan internet lalu simpan surah.';
}

function toggleAll() {
  if (state.playing && state.playing.chain) {
    if (mediaPaused) resumeFromMediaControls(); else stopAll();
    return;
  }
  playAyah(0, true);
}

function updateAllBtn(on) {
  const b = $('btnAll');
  const paused = on && mediaPaused;
  b.className = 'btn btn--big ' + (on && !paused ? 'btn--stop' : 'btn--go');
  b.querySelector('use').setAttribute('href', on && !paused ? '#i-stop' : '#i-play');
  $('btnAllText').textContent = paused ? 'Lanjutkan' : on ? 'Berhenti' : 'Putar semua';
}

function markHafal(id) {
  const set = new Set(store.get('hafal', []));
  if (set.has(id)) return;
  set.add(id);
  store.set('hafal', Array.from(set));
  if (!sessionSuspended) renderGrid();
}

/* ---------- simpan audio untuk dipakai tanpa internet ---------- */
function isCacheableAudioResponse(response) {
  return !!response && response.status === 200 && response.type !== 'opaque';
}

async function migrateLegacyAudioCaches() {
  if (!('caches' in window)) return;
  try {
    await withDeadline(() => Promise.all(LEGACY_AUDIO_CACHES.map(name => caches.delete(name).catch(() => false))), CACHE_TIMEOUT_MS);
  } catch (error) { console.warn('Migrasi cache ditunda.', error); }
}

let scanJob = null;
let saveJob = null;
let savedNeedsRefresh = true;
function cancelSavedScan() {
  if (scanJob) scanJob.controller.abort();
  scanJob = null;
}
async function scanSaved() {
  if (!('caches' in window) || saveJob) return false;
  if (scanJob && scanJob.reciter === state.reciter) return scanJob.promise;
  cancelSavedScan();
  const job = { reciter:state.reciter, controller:new AbortController(), promise:null };
  scanJob = job;
  job.promise = (async () => {
    try {
      const next = await withDeadline(async signal => {
        const cache = await caches.open(AUDIO_CACHE);
        const requests = await cache.keys();
        const urls = new Set();
        // Small parallel batches avoid one Cache Storage request per frame
        // and avoid allocating hundreds of audio bodies at once.
        for (let i = 0; i < requests.length; i += 12) {
          if (signal.aborted) throw new Error('Scan dibatalkan');
          await Promise.all(requests.slice(i, i+12).map(async request => {
            const response = await cache.match(request);
            if (isCacheableAudioResponse(response)) urls.add(request.url);
          }));
        }
        const result = new Set();
        SURAHS.forEach(surah => {
          for (let ayah = 1; ayah <= surah.n; ayah++) {
            if (audioCandidates(surah.id, ayah, job.reciter).some(url => urls.has(url))) result.add(surah.start + ayah - 1);
          }
        });
        return result;
      }, 12000, job.controller.signal);
      if (scanJob !== job || state.reciter !== job.reciter) return false;
      const changed = next.size !== state.saved.size || [...next].some(id => !state.saved.has(id));
      state.saved = next;
      savedNeedsRefresh = false;
      return changed;
    } catch (error) {
      if (!job.controller.signal.aborted) console.warn('Tidak bisa membaca cache audio.', error);
      return false;
    } finally {
      if (scanJob === job) scanJob = null;
    }
  })();
  return job.promise;
}
async function refreshSaved() {
  const changed = await scanSaved();
  if (changed) renderGrid();
  updateSaveBtn();
  storageInfo();
}

async function fetchCacheableAudio(url, cache, parentSignal) {
  return withDeadline(async signal => {
    const response = await fetch(url, { mode:'cors', cache:'no-store', redirect:'follow', signal });
    if (!isCacheableAudioResponse(response) || signal.aborted) return false;
    // Keep the timeout active through the complete body download and cache write.
    await cache.put(url, response);
    return !signal.aborted;
  }, AUDIO_DOWNLOAD_TIMEOUT_MS, parentSignal);
}

function resetSaveMeter() {
  $('saveMeter').classList.add('hidden');
  $('saveBar').style.width = '0';
}

function cancelSave(notify = false) {
  if (!saveJob) return;
  const job = saveJob;
  saveJob = null;
  job.controller.abort();
  savedNeedsRefresh = true;
  resetSaveMeter();
  updateSaveBtn();
  if (notify) {
    toast('Penyimpanan dibatalkan. Audio yang sudah tersimpan tetap ada.');
    refreshSaved();
  }
}

async function saveSurah() {
  if (!canManageDownloads() || !canOpenSurah(state.surah)) return;
  if (saveJob) { cancelSave(true); return; }
  const s = state.surah;
  if (!s || sessionSuspended) return;
  if (!('caches' in window)) { toast('Perangkat ini belum mendukung penyimpanan offline'); return; }
  cancelSavedScan();
  const job = { surah:s, reciter:state.reciter, verses:state.verses.slice(),
                controller:new AbortController() };
  saveJob = job;
  savedNeedsRefresh = true;
  const current = () => saveJob === job && !job.controller.signal.aborted;
  $('saveMeter').classList.remove('hidden');
  $('saveBar').style.width = '0%';
  updateSaveBtn();
  let done = 0, failed = 0, fallbackUsed = 0;
  try {
    const cache = await withDeadline(() => caches.open(AUDIO_CACHE), CACHE_TIMEOUT_MS, job.controller.signal);
    for (const v of job.verses) {
      if (!current()) return;
      const candidates = audioCandidates(s.id, v.no, job.reciter);
      let stored = false;
      for (let sourceIndex = 0; sourceIndex < candidates.length && current(); sourceIndex++) {
        const url = candidates[sourceIndex];
        try {
          const existing = await withDeadline(() => cache.match(url), CACHE_TIMEOUT_MS, job.controller.signal);
          if (!current()) return;
          if (isCacheableAudioResponse(existing)) stored = true;
          else if (navigator.onLine) stored = await fetchCacheableAudio(url, cache, job.controller.signal);
          if (stored) { if (sourceIndex > 0) fallbackUsed++; break; }
        } catch (error) { if (!current()) return; }
      }
      if (!current()) return;
      if (stored) state.saved.add(v.global); else failed++;
      done++;
      $('saveBar').style.width = Math.round(done / job.verses.length * 100) + '%';
      // Avoid trying every remaining network source when connectivity was lost.
      if (failed && !navigator.onLine) break;
    }
    if (!current()) return;
    const count = done - failed;
    if (count < job.verses.length) toast(count + ' dari ' + job.verses.length + ' ayat tersedia. Ketuk simpan untuk mencoba lagi.');
    else if (fallbackUsed) toast(`Surah ${s.name} siap offline · ${fallbackUsed} ayat memakai sumber cadangan`);
    else toast(`Surah ${s.name} siap dipakai tanpa internet`);
  } catch (error) {
    if (current()) toast('Penyimpanan belum berhasil. Silakan coba lagi.');
  } finally {
    if (saveJob === job) {
      saveJob = null;
      resetSaveMeter();
      updateSaveBtn();
      renderGrid();
      refreshSaved();
    }
  }
}

function updateSaveBtn() {
  const btn = $('btnSave');
  if (!btn) return;
  const busy = !!saveJob;
  const s = state.surah;
  const ok = !!s && surahSaved(s);
  btn.classList.toggle('hidden', !canManageDownloads());
  btn.disabled = false;
  $('playerBar').classList.toggle('player-bar--focus', !canManageDownloads());
  btn.querySelector('use').setAttribute('href', busy ? '#i-stop' : ok ? '#i-saved' : '#i-download');
  btn.title = busy ? 'Batalkan penyimpanan audio' : ok ? 'Sudah tersimpan di perangkat' : 'Simpan untuk dipakai tanpa internet';
  btn.setAttribute('aria-label', btn.title);
  $('btnSaveText').textContent = busy ? 'Batalkan' : ok ? 'Tersimpan' : 'Simpan offline';
}

async function storageInfo() {
  const el = $('storageInfo');
  if (!el) return;
  let txt = state.saved.size + ' ayat audio tersimpan';
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const { usage } = await withDeadline(() => navigator.storage.estimate(), 3000);
      txt += ' · ' + (usage / 1048576).toFixed(1) + ' MB terpakai';
    }
  } catch (e) {}
  el.textContent = txt;
}

/* ---------- panel pengaturan ---------- */
function renderReciters() {
  $('pickReciter').innerHTML = RECITERS.map(r => `
    <button class="pick__opt" type="button" role="radio" data-reciter="${r.id}"
            aria-checked="${r.id === state.reciter}">
      <b>${esc(r.name)}</b><span>${esc(r.note)}</span>
    </button>`).join('');
}

// Keep the same DOM nodes while selecting targets, so touch, focus and scroll survive.
function renderFocusPicker(changedId = null) {
  const el = $('focusPicker');
  if (!el) return;
  const options = el.querySelectorAll('[data-focus]');
  if (options.length !== SURAHS.length) {
    el.innerHTML = SURAHS.map(s => `
      <button class="focus-opt" type="button" data-focus="${s.id}" aria-pressed="${state.focus.has(s.id)}">
        <span>${s.id}</span><b>${esc(s.name)}</b>${icon('i-check','ico focus-tick')}
      </button>`).join('');
  } else {
    for (const option of options) {
      const id = +option.dataset.focus;
      if (changedId !== null && id !== changedId) continue;
      const pressed = String(state.focus.has(id));
      if (option.getAttribute('aria-pressed') !== pressed) option.setAttribute('aria-pressed', pressed);
    }
  }
  const total = state.focus.size;
  const active = focusModeEnabled();
  $('focusCount').textContent = total + ' surah dipilih';
  $('btnClearFocus').disabled = total === 0;
  const use = $('btnUseFocus');
  // Do not silently disable the switch. A tap without a target explains the prerequisite.
  use.disabled = false;
  use.setAttribute('aria-checked', String(active));
  use.setAttribute('aria-label', active ? 'Nonaktifkan Mode Fokus' : 'Aktifkan Mode Fokus');
  $('focusModeStatus').textContent = active ? 'Mode Fokus aktif' : 'Belajar bebas';
  $('focusModeHint').textContent = active
    ? 'Hanya surah target yang bisa dibuka anak.'
    : total ? 'Aktifkan untuk mengunci koleksi ke target.' : 'Pilih minimal 1 surah di bawah, lalu aktifkan.';
  if (total) $('targetRow').classList.remove('needs-target');
}
function guideFocusSelection() {
  $('targetRow').classList.add('needs-target');
  $('focusModeHint').textContent = 'Pilih minimal 1 surah agar Mode Fokus bisa aktif.';
  toast('Pilih minimal 1 surah latihan terlebih dahulu');
  $('targetRow').scrollIntoView({block:'nearest',behavior:'auto'});
}

function openSheet() {
  if (sessionSuspended) return;
  parentSettingsOpen = true;
  $('programSettings').open = true;
  $('practiceSettings').open = false;
  $('offlineSettings').open = false;
  $('securitySettings').open = false;
  renderReciters();
  renderFocusPicker();
  const hideBtn = $('btnHideText');
  if (hideBtn) hideBtn.setAttribute('aria-checked', String(state.hideText));
  updateParentSecurityControls();
  renderSegs();
  storageInfo();
  $('sheet').classList.remove('hidden');
  const panel = $('sheet').querySelector('.sheet__panel');
  if (panel) panel.scrollTop = 0;
  $('focusPicker').scrollTop = 0;
  $('targetRow').classList.remove('needs-target');
  $('btnCloseSheet').focus({preventScroll:true});
}
function closeSheet(restoreFocus = true) {
  parentSettingsOpen = false;
  $('sheet').classList.add('hidden');
  if (restoreFocus) $('btnSheet').focus({preventScroll:true});
}

/* ---------- kejadian ---------- */
async function handleAppClick(e) {
  const t = e.target.closest('button');
  if (!t || sessionSuspended || t.disabled) return;
  if (!$('parentGate').classList.contains('hidden') && !t.closest('#parentGate')) return;
  if (!$('sheet').classList.contains('hidden') && !t.closest('#sheet')) return;
  if (!$('installSheet').classList.contains('hidden') && !t.closest('#installSheet')) return;
  const parentAction = t.dataset.repeat !== undefined || t.dataset.surahRepeat !== undefined || t.dataset.gap !== undefined ||
    t.dataset.speed !== undefined || t.dataset.focus !== undefined || t.dataset.reciter !== undefined ||
    ['btnHideText','btnParentProtection','btnChangeParentPin','btnSetupParentRecovery','btnClearFocus','btnUseFocus','btnClearAudio','btnResetStars'].includes(t.id);
  if (parentAction && !parentSettingsAuthorized()) return;

  if (t.dataset.emptySettings) { requestParentSettings(); return; }
  if (t.id === 'btnContinue') {
    if (state.level !== 'focus') return;
    const s = nextPracticeTarget(new Set(store.get('hafal', [])));
    if (s) openSurah(s);
    return;
  }
  if (t.id === 'btnRelockLibrary') { activateLevel('focus'); return; }
  if (t.dataset.nav) {
    if (t.dataset.nav === 'focus') requestLevelChange('focus');
    else if (t.dataset.nav === 'home') requestLevelChange('all');
    window.scrollTo({top:0,behavior:'auto'});
    return;
  }
  if (t.dataset.resetFilters) {
    if (state.level === 'focus' || browseLevelRequiresPin('all')) return;
    activateLevel('all'); return;
  }
  if (t.dataset.filter) {
    if (state.level === 'focus' || browseLevelRequiresPin('all') || !['all','offline'].includes(t.dataset.filter)) return;
    homeFilter = t.dataset.filter;
    $('levelPanel').open = false;
    renderGrid();
    return;
  }
  if (t.dataset.level) {
    if (state.level === 'focus' || browseLevelRequiresPin('all') || !LEVELS.some(l => l.key === t.dataset.level)) return;
    state.level = t.dataset.level;
    $('levelPanel').open = false;
    renderLevels(); renderGrid();
    return;
  }
  if (t.dataset.id) {
    const s = SURAHS.find(x => x.id === +t.dataset.id);
    if (s) openSurah(s);
    return;
  }
  if (t.dataset.idx !== undefined) { playAyah(+t.dataset.idx, false); return; }
  if (t.dataset.repeat && REPEATS.includes(+t.dataset.repeat)) {
    state.repeat = +t.dataset.repeat; store.set('repeat', state.repeat);
    if (state.playing) { state.playing.target = state.repeat; paintRepeat(state.playing.idx); }
    renderSegs(); return;
  }
  if (t.dataset.surahRepeat !== undefined) {
    const value = +t.dataset.surahRepeat;
    if (!REPEATS.includes(value)) return;
    state.surahRepeat = value;
    store.set('surahRepeat', value);
    renderSegs();
    if (state.playing && state.playing.chain) toast('Jumlah ulang surah berlaku saat Putar semua berikutnya');
    return;
  }
  if (t.dataset.gap !== undefined && t.dataset.gap !== '' && GAPS.includes(+t.dataset.gap)) {
    state.gap = +t.dataset.gap; store.set('gap', state.gap); renderSegs(); return;
  }
  if (t.dataset.speed && SPEEDS.includes(+t.dataset.speed)) {
    state.speed = +t.dataset.speed; store.set('speed', state.speed);
    if (audio) audio.playbackRate = state.speed;
    renderSegs(); return;
  }
  if (t.dataset.mark) {
    if (!FEATURES.memorizationMarker) return;
    const ayahNo = +t.dataset.mark;
    const current = state.surah ? getMarker(state.surah.id) : 0;
    if (!state.surah) return;
    if (current === ayahNo) {
      clearMarker(state.surah.id);
      toast('Penanda hafalan dihapus');
    } else {
      setMarker(state.surah.id, ayahNo);
      toast(`Penanda hafalan: ayat ${ayahNo}`);
    }
    renderVerses();
    renderMarkerSummary();
    renderGrid();
    return;
  }

  if (t.id === 'btnClearMarker') {
    if (state.surah) {
      clearMarker(state.surah.id);
      renderVerses();
      renderMarkerSummary();
      renderGrid();
      toast('Penanda hafalan dihapus');
    }
    return;
  }

  if (t.dataset.focus) {
    const id = +t.dataset.focus;
    if (!SURAHS.some(s => s.id === id)) return;
    if (state.focus.has(id)) state.focus.delete(id); else state.focus.add(id);
    store.set('focus', Array.from(state.focus));
    const wasModeEnabled = store.get('focusModeEnabled', false) === true;
    if (!state.focus.size && wasModeEnabled) {
      store.set('focusModeEnabled', false);
      libraryAccessGranted = false;
      activateLevel('all');
    } else if (focusModeEnabled() && state.surah && !state.focus.has(state.surah.id) && !$('viewSurah').classList.contains('hidden')) {
      backHome();
      activateLevel('focus');
    }
    renderFocusPicker(id);
    // No authenticator query or library filter rebuild on each target tap.
    if (wasModeEnabled !== focusModeEnabled()) updateParentSecurityControls();
    if (state.level === 'focus') renderGrid();
    return;
  }

  if (t.dataset.reciter) {
    if (RECITERS.some(r => r.id === t.dataset.reciter) && t.dataset.reciter !== state.reciter) {
      cancelSave();
      cancelSavedScan();
      stopAll();
      state.reciter = t.dataset.reciter; store.set('reciter', state.reciter);
      state.saved = new Set();
      savedNeedsRefresh = true;
      renderReciters(); renderSegs(); updateSaveBtn(); renderGrid();
      refreshSaved();
      toast('Suara qari diganti');
    }
    return;
  }

  switch (t.id) {
    case 'btnHideText':
      state.hideText = !state.hideText; store.set('hideText', state.hideText);
      t.setAttribute('aria-checked', String(state.hideText));
      if (state.surah) {
        const keep = state.playing ? state.playing.idx : null;
        renderVerses();
        if (keep !== null) paintPlaying(keep);
      }
      toast(state.hideText ? 'Teks ayat disembunyikan · hanya nomor ayat' : 'Teks ayat ditampilkan');
      break;
    case 'btnBack': backHome(); break;
    case 'btnAll': toggleAll(); break;
    case 'btnSave': saveSurah(); break;
    case 'btnRetryText': if (state.surah) loadText(state.surah, true); break;
    case 'btnSheet': requestParentSettings(); break;
    case 'btnCloseSheet': closeSheet(); break;
    case 'btnParentProtection': {
      if (focusModeEnabled()) { toast('Nonaktifkan Mode Fokus terlebih dahulu'); break; }
      const enabled = parentProtectionEnabled();
      if (!enabled && !hasParentPin()) {
        closeSheet(false); requestParentSettingsForPin(); break;
      }
      store.set('parentGateEnabled', !enabled);
      renderLevels(); renderGrid(); updateParentSecurityControls();
      toast(enabled ? 'Proteksi PIN dimatikan' : 'Proteksi PIN diaktifkan');
      break;
    }
    case 'btnChangeParentPin':
      beginChangeParentPin();
      break;
    case 'btnSetupParentRecovery': {
      const button = $('btnSetupParentRecovery');
      const label = $('parentRecoveryButtonText');
      if (button.disabled) break;
      button.disabled = true;
      if (label) label.textContent = 'Menunggu verifikasi perangkat…';
      try {
        await registerParentRecoveryCredential();
        toast('Pemulihan Face ID / Touch ID aktif');
      } catch (error) {
        toast(parentRecoveryFriendlyName(error));
      } finally {
        refreshParentRecoveryControls();
      }
      break;
    }
    case 'btnClearFocus':
      state.focus.clear();
      store.set('focus', []);
      store.set('focusModeEnabled', false);
      libraryAccessGranted = false;
      activateLevel('all');
      renderFocusPicker(); updateParentSecurityControls();
      toast('Target Hafalan dikosongkan · semua surah ditampilkan');
      break;
    case 'btnUseFocus':
      if (!state.focus.size) { guideFocusSelection(); break; }
      if (focusModeEnabled()) {
        store.set('focusModeEnabled', false);
        libraryAccessGranted = false;
        closeSheet(false);
        activateLevel('all');
        toast('Belajar bebas · semua surah tersedia');
      } else if (!hasParentPin() || !parentProtectionEnabled()) {
        closeSheet(false);
        parentGateState.pendingLevel = 'enable-focus';
        openParentGate(hasParentPin() ? 'unlock' : 'setup-first');
      } else {
        activateFocusMode();
      }
      break;
    case 'btnClearAudio':
      cancelSave();
      cancelSavedScan();
      try {
        if ('caches' in window) await withDeadline(() => caches.delete(AUDIO_CACHE), CACHE_TIMEOUT_MS);
        state.saved = new Set();
        savedNeedsRefresh = true;
        updateSaveBtn(); renderGrid(); refreshSaved();
        toast('Audio tersimpan sudah dihapus');
      } catch (error) { toast('Penyimpanan belum bisa dibersihkan. Coba lagi.'); }
      break;
    case 'btnResetStars':
      state.stars = 0; store.set('stars', 0); store.del('hafal');
      renderSky(); renderGrid(); toast('Bintang dimulai dari nol');
      break;
  }
}
document.addEventListener('click', handleAppClick);

$('surahSearch').addEventListener('input', e => {
  if (state.level === 'focus' || browseLevelRequiresPin('all')) return;
  homeQuery = e.target.value; renderGrid();
});
$('sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
$('parentGate').addEventListener('click', e => { if (e.target.id === 'parentGate') closeParentGate(); });
$('btnCancelParentGate').addEventListener('click', () => closeParentGate());
$('btnForgotParentPin').addEventListener('click', () => {
  if (!hasParentPin() || parentGateState.attempts < PARENT_FORGOT_VISIBLE_AFTER) return;
  setParentResetView(true);
});
$('btnBackToPin').addEventListener('click', () => setParentResetView(false));
$('btnHoldResetPin').addEventListener('pointerdown', startParentResetHold);
['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => {
  $('btnHoldResetPin').addEventListener(type, () => {
    if (!parentGateState.resetHoldDone) cancelParentResetHold();
  });
});
$('btnHoldResetPin').addEventListener('contextmenu', e => e.preventDefault());
$('parentPinInput').addEventListener('input', e => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, PARENT_PIN_LENGTH);
  setParentGateError('');
});
$('parentPinForm').addEventListener('submit', async e => {
  e.preventDefault();
  const input = $('parentPinInput');
  const submit = $('btnParentPinSubmit');
  if (!input || submit.disabled) return;
  submit.disabled = true;
  const generation = parentGateState.gateGeneration;
  try {
    await submitParentPin(input.value);
  } catch (error) {
    if (generation === parentGateState.gateGeneration) setParentGateError('PIN belum bisa diperiksa. Coba lagi.');
  } finally {
    if (generation === parentGateState.gateGeneration && !parentGateState.lockedUntil && !$('parentGate').classList.contains('hidden')) submit.disabled = false;
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (!$('parentGate').classList.contains('hidden')) closeParentGate();
    else if (!$('installSheet').classList.contains('hidden')) closeInstallSheet();
    else if (!$('sheet').classList.contains('hidden')) closeSheet();
    else if (state.playing) stopAll();
  }
});
window.addEventListener('offline', () => toast('Tanpa internet — surah yang sudah disimpan tetap bisa diputar'));
let sessionSuspended = false;
function suspendAudioSession(leavingPage = false) {
  if (sessionSuspended) {
    if (leavingPage) { stopAll(); disposeAudio(); }
    return;
  }
  sessionSuspended = true;
  cancelTextLoad();
  cancelSave();
  cancelSavedScan();
  if (!$('sheet').classList.contains('hidden')) closeSheet(false);
  if (!$('parentGate').classList.contains('hidden') && parentGateState.nativeVerification === null) closeParentGate(false);
  if (!$('installSheet').classList.contains('hidden')) $('installSheet').classList.add('hidden');

  // Security remains independent of playback. A temporary parent library
  // visit expires on lock/background, and non-target audio cannot continue.
  libraryAccessGranted = false;
  if (focusModeEnabled()) {
    if (state.level !== 'focus') {
      state.level = 'focus';
      store.set('level','focus');
      resetHomeFilters('focus');
      $('levelPanel').open = false;
      renderLevels();
    }
    if (state.surah && !canOpenSurah(state.surah)) backHome();
    renderGrid();
    updateSaveBtn();
  }
  if (leavingPage || !state.playing || !canOpenSurah(state.surah)) {
    stopAll();
    disposeAudio();
    return;
  }
  // Preserve the media element, repeat counters, and ended/error identity.
  // Only stop the foreground stall timer; never clear audioAttempt here.
  stopWatchdogTimer();
  if (!mediaPaused) {
    if (pendingAudioStep) runPendingAudioStep();
    else if (audio && audio.ended && audioAttempt) onEnded();
  }
}
function resumeAudioSession() {
  if (document.visibilityState === 'hidden' || !sessionSuspended) return;
  sessionSuspended = false;
  resetSaveMeter();
  updateSaveBtn();
  if (state.playing && canOpenSurah(state.surah)) {
    if (!mediaPaused) {
      if (pendingAudioStep) runPendingAudioStep();
      else if (audio && audio.ended && audioAttempt) onEnded();
      else if (audio && !audio.paused) armAudioWatchdog(audio,playbackGeneration,state.playing.idx);
      else pauseForMediaControls();
    }
    if (state.playing) {
      paintPlaying(state.playing.idx);
      updateAllBtn(state.playing.chain);
    }
    renderAudioProgress();
  } else {
    stopAll();
    disposeAudio();
  }
  renderSky();
  renderGrid();
  if (state.surah && !$('viewSurah').classList.contains('hidden')) {
    if (!textIsComplete(state.verses, state.surah)) loadText(state.surah);
    else setTextStatus('');
  }
  if (savedNeedsRefresh) refreshSaved();
  refreshInstallOffer();
}
// Actual navigation/closing still stops audio. Screen lock is visibilitychange.
window.addEventListener('pagehide', () => suspendAudioSession(true));
window.addEventListener('pageshow', resumeAudioSession);
window.addEventListener('focus', resumeAudioSession);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') suspendAudioSession();
  else resumeAudioSession();
});
window.addEventListener('online', () => {
  if (state.surah && !sessionSuspended && !textJob && !textIsComplete(state.verses, state.surah)) loadText(state.surah);
  if (savedNeedsRefresh && !sessionSuspended) refreshSaved();
});

/* ---------- child-friendly touch ---------- */
// Safari can ignore viewport zoom restrictions. Cancel pinch gestures only;
// never cancel a normal single-finger tap, scroll, or pointer action.
function isEditableTarget(target) {
  return !!(target && typeof target.closest === 'function' &&
    target.closest('input, textarea, [contenteditable="true"]'));
}
function preventContentSelection(event) {
  if (!isEditableTarget(event.target) && event.cancelable) event.preventDefault();
}
function preventMultiTouchZoom(event) {
  if (event.cancelable && event.touches && event.touches.length > 1) event.preventDefault();
}
function preventPinchGesture(event) {
  if (event.cancelable) event.preventDefault();
}
document.addEventListener('selectstart', preventContentSelection);
document.addEventListener('contextmenu', preventContentSelection);
document.addEventListener('dragstart', preventContentSelection);
document.addEventListener('touchstart', preventMultiTouchZoom, {passive:false});
document.addEventListener('gesturestart', preventPinchGesture, {passive:false});
document.addEventListener('gesturechange', preventPinchGesture, {passive:false});
/* ---------- pasang di layar utama ---------- */
let installTrigger = null;

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true ||
    document.referrer.startsWith('android-app://');
}

function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isIOSSafari() {
  return isIOS() && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(navigator.userAgent);
}

function hideInstallOffer() {
  $('installBanner').classList.add('hidden');
}

function showInstallOffer() {
  $('installBanner').classList.remove('hidden');
}

function refreshInstallOffer() {
  if (isStandalone()) {
    hideInstallOffer();
    return;
  }
  showInstallOffer();
}

function closeInstallSheet() {
  $('installSheet').classList.add('hidden');
  if (installTrigger) installTrigger.focus();
}

function openInstallSheet(trigger) {
  installTrigger = trigger;
  $('installIOSSteps').classList.toggle('hidden', !isIOSSafari());
  $('installIOSBrowser').classList.toggle('hidden', isIOSSafari());
  $('installSheet').classList.remove('hidden');
  $('btnCloseInstallSheet').focus();
}

async function requestInstall(trigger) {
  if (isStandalone()) { hideInstallOffer(); return; }

  if (window.__deferredInstall) {
    const promptEvent = window.__deferredInstall;
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice.catch(() => null);
    window.__deferredInstall = null;
    if (choice && choice.outcome === 'accepted') {
      hideInstallOffer();
      return;
    }
    refreshInstallOffer();
    return;
  }

  if (isIOS()) openInstallSheet(trigger);
}

window.addEventListener('installready', refreshInstallOffer);
window.addEventListener('appinstalled', () => {
  window.__deferredInstall = null;
  hideInstallOffer();
});

const installButton = $('btnInstall');
installButton.textContent = 'Pasang';
installButton.addEventListener('click', event => requestInstall(event.currentTarget));

const dismissInstallButton = $('btnDismissInstall');
if (dismissInstallButton) {
  dismissInstallButton.classList.add('hidden');
  dismissInstallButton.setAttribute('aria-hidden', 'true');
  dismissInstallButton.tabIndex = -1;
}

const standaloneQuery = window.matchMedia('(display-mode: standalone)');
if (standaloneQuery.addEventListener) standaloneQuery.addEventListener('change', refreshInstallOffer);

$('btnCloseInstallSheet').addEventListener('click', closeInstallSheet);
$('installSheet').addEventListener('click', event => {
  if (event.target.id === 'installSheet') closeInstallSheet();
});

/* ---------- mulai ---------- */
(function init() {
  libraryAccessGranted = false;
  state.focus = new Set([...state.focus].filter(id => SURAHS.some(s => s.id === id)));
  state.level = defaultBrowseLevel();
  store.set('level', state.level);
  resetHomeFilters(state.level === 'focus' ? 'focus' : 'home');
  renderSky();
  renderLevels();
  renderGrid();
  refreshInstallOffer();
  // First paint and input handling never wait for Cache Storage or networking.
  migrateLegacyAudioCaches().then(() => { if (!sessionSuspended) refreshSaved(); });
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js', { updateViaCache:'none' })
      .then(registration => {
        // Let a replacement worker wait until existing clients close normally.
        // No navigation or reload is triggered during a hafalan session.
        registration.update().catch(() => {});
      }).catch(() => {});
  }
})();