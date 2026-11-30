'use strict';
// Exercises production function bodies in a deterministic, mocked browser.
// Chromium layout tests separately exercise the actual document and CSS.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('app.js','utf8');
const data = fs.readFileSync('data.js','utf8');
const worker = fs.readFileSync('sw.js','utf8').replace("importScripts('./data.js');",'');
const nodes = new Map();
function node(id) {
  if (!nodes.has(id)) {
    const cls = new Set(['sheet','parentGate','installSheet','viewSurah','textNetwork','btnRetryText','saveMeter'].includes(id)?['hidden']:[]);
    const attributes = {};
    nodes.set(id, {
      id, textContent:'', innerHTML:'', value:'', disabled:false, style:{width:'',setProperty(){}},
      dataset:{}, className:'', title:'',
      classList:{contains:k=>cls.has(k), add:(...k)=>k.forEach(x=>cls.add(x)), remove:(...k)=>k.forEach(x=>cls.delete(x)), toggle(k,v){if(v===undefined)v=!cls.has(k);if(v)cls.add(k);else cls.delete(k);return v;}},
      setAttribute(k,v){attributes[k]=String(v)}, getAttribute(k){return attributes[k]||null},
      querySelector(){return {setAttribute(){}}}, querySelectorAll(){return []},
      addEventListener(){}, removeEventListener(){}, focus(){}, scrollIntoView(){}, appendChild(){}
    });
  }
  return nodes.get(id);
}
class MockAudio {
  constructor(){this.src='';this.currentTime=0;this.duration=8;this.error=null;this.ended=false;this.paused=true;this.listeners=new Map();}
  addEventListener(type,fn){this.listeners.set(type,fn)}
  removeEventListener(type){this.listeners.delete(type)}
  play(){this.paused=false;this.ended=false;return Promise.resolve()}
  pause(){this.paused=true;}
}
const mem = new Map();
const doc = {visibilityState:'visible',referrer:'',getElementById:node,querySelectorAll:()=>[],querySelector:()=>null,
  addEventListener(){},body:{classList:{add(){},remove(){}}},createElement(){return node('new')},createElementNS(){return node('svg')}};
const mediaHandlers=new Map();
const nav={onLine:true,audioSession:{type:'auto'},mediaSession:{playbackState:'none',metadata:null,setActionHandler:(action,fn)=>mediaHandlers.set(action,fn)}};
const win={addEventListener(){},matchMedia:()=>({matches:false,addEventListener(){}}),navigator:nav,scrollTo(){}};
const fakeTimers = new Map(); let nextTimer=0, now=0;
let realTimers=false;
function setTimer(fn,ms){if(realTimers)return setTimeout(fn,ms);const id=++nextTimer;fakeTimers.set(id,{fn,at:now+ms});return id}
function clearTimer(id){fakeTimers.delete(id);if(realTimers)clearTimeout(id)}
function advance(ms){const end=now+ms;while(true){const entries=[...fakeTimers.entries()].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at);if(!entries.length)break;const [id,t]=entries[0];fakeTimers.delete(id);now=t.at;t.fn();}now=end;}
const sandbox={console:{log:console.log,warn(){}},document:doc,window:win,navigator:nav,location:{protocol:'https:',href:'https://hafizku.pages.dev/'},URL,
  MediaMetadata:class {constructor(value){Object.assign(this,value)}},
  Audio:MockAudio,AbortController,Promise,Response,Request,Headers,
  Date:{now:()=>now},performance:{now:()=>now},setTimeout:setTimer,clearTimeout:clearTimer,
  requestAnimationFrame:fn=>setTimer(fn,0),cancelAnimationFrame:clearTimer,
  localStorage:{getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)}};
const context=vm.createContext(sandbox);
const run=code=>vm.runInContext(code,context);
run(data.replace('installSurahIcons();',''));
// Avoid starting the real initialization and service-worker registration.
run(source.slice(0,source.indexOf('/* ---------- mulai ---------- */')));
function ok(code,label){assert.ok(run(code),label);console.log('PASS '+label);}
(async()=>{
  ok("SURAHS.length===38 && SURAHS[0].id===1 && defaultBrowseLevel()==='all'",'38 surahs and default browse mode');
  ok("state.reciter==='ar.alafasy' && state.speed===1 && state.hideText===false && state.repeat===1 && state.surahRepeat===1 && state.gap===1",'new install uses requested practice defaults');
  run("store.set('reciter','ar.husary');store.set('speed',0.9);store.set('hideText',true);store.set('repeat',5);store.set('surahRepeat',3);store.set('gap',0)");
  ok("(()=>{const s=loadPracticeSettings();return s.reciter==='ar.husary'&&s.speed===0.9&&s.hideText===true&&s.repeat===5&&s.surahRepeat===3&&s.gap===0})()",'saved practice choices survive release including zero gap');
  run("store.set('reciter','unknown');store.set('speed',99);store.set('hideText',null);store.set('repeat',0);store.set('surahRepeat',99);store.set('gap',99)");
  ok("JSON.stringify(loadPracticeSettings())===JSON.stringify(PRACTICE_DEFAULTS)",'invalid saved settings fall back to requested defaults');
  run("['reciter','speed','hideText','repeat','surahRepeat','gap'].forEach(k=>store.del(k));");
  run("state.focus.add(1);store.set('focusModeEnabled',true)");
  ok("defaultBrowseLevel()==='focus' && browseLevelRequiresPin('all') && !browseLevelRequiresPin('focus')",'focus restriction retained');
  run("store.set('focusModeEnabled',false)");
  run("state.surah=SURAHS[0];state.verses=Array.from({length:7},(_,i)=>({no:i+1,global:i+1}));state.repeat=1;state.gap=1");
  run("playAyah(0,true)");
  ok("state.playing.idx===0 && state.playing.sourceIndex===0 && !!audioAttempt",'audio starts synchronously on tap');
  advance(12000);
  ok("state.playing.sourceIndex===1 && !!audioAttempt",'stalled audio advances to fallback');
  const currentGeneration=run("playbackGeneration");
  run("onAudioError(new Error('stale attempt'),"+(currentGeneration-1)+")");
  ok("state.playing.sourceIndex===1",'stale audio error ignored');
  run("audio.currentTime=2");advance(1000);advance(11000);
  ok("state.playing.sourceIndex===1",'actual audio progress resets watchdog');
  run("audio.ended=true;onEnded({currentTarget:audio})");
  ok("state.timer!==null && audioAttempt===null",'watchdog suspended during deliberate gap');
  advance(1000);
  ok("state.playing.idx===1 && !!audioAttempt",'next ayah after deliberate gap');
  run("stopAll();disposeAudio()");
  ok("state.playing===null && audioAttempt===null && audio===null",'stop clears media and watchdog');
  advance(50000);
  ok("state.playing===null",'cancelled watchdog cannot restart playback');
  run("playAyah(0,false);audio.currentTime=2;document.visibilityState='hidden';suspendAudioSession()");
  ok("sessionSuspended && !!state.playing && !!audioAttempt && audio.currentTime===2 && audioWatchdog===null && !audio.paused",'screen lock preserves current audio and attempt');
  ok("navigator.audioSession.type==='playback' && navigator.mediaSession.playbackState==='playing' && navigator.mediaSession.metadata.title.includes('Al-Fatihah')",'lock-screen media metadata and playback category');
  const lockedAudio=run("audio");
  advance(60000);
  ok("state.playing.idx===0 && audioAttempt.generation===playbackGeneration",'no background watchdog falsely restarts audio');
  mediaHandlers.get('pause')();
  ok("mediaPaused && audio.paused && navigator.mediaSession.playbackState==='paused' && audio.currentTime===2",'lock-screen pause retains position');
  mediaHandlers.get('play')();
  assert.equal(run("audio"),lockedAudio);
  ok("!mediaPaused && !audio.paused && audio.currentTime===2 && !!audioAttempt",'lock-screen play resumes same audio and position');
  run("state.verses.forEach(v=>v.ar='text');savedNeedsRefresh=false;document.visibilityState='visible';resumeAudioSession()");
  assert.equal(run("audio"),lockedAudio);
  ok("!sessionSuspended && !!state.playing && !audio.paused && !!audioWatchdog && audio.currentTime===2",'unlock keeps audio and restores watchdog');
  run("stopAll();disposeAudio()");
  ok("state.playing===null && navigator.mediaSession.playbackState==='none' && navigator.audioSession.type==='auto'",'stop releases media session');
  run("state.surah=SURAHS.find(s=>s.id===108);state.verses=Array.from({length:3},(_,i)=>({no:i+1,global:state.surah.start+i,ar:'text'}));state.repeat=3;state.surahRepeat=3;state.gap=1;toggleAll();audio.ended=true;onEnded({currentTarget:audio})");
  ok("!!pendingAudioStep && state.timer!==null && state.playing.rep===2",'foreground deliberate gap queued');
  run("document.visibilityState='hidden';suspendAudioSession()");
  ok("!pendingAudioStep && state.timer===null && state.playing.rep===2 && !!audioAttempt",'lock during gap continues immediately');
  // Every remaining ayah repetition and full-surah round advances without a JS timer.
  const lockedSequence=[];
  for(let i=1;i<27;i++){
    lockedSequence.push(Array.from(run("[state.playing.surahRound,state.playing.idx,state.playing.rep]")));
    if(i===9) {
      run("onAudioError(new Error('background fallback'))");
      ok("state.playing.surahRound===2 && state.playing.idx===0 && state.playing.sourceIndex===1",'hidden audio fallback retains counters');
    }
    run("audio.ended=true;onEnded({currentTarget:audio})");
    assert.equal(run("state.timer"),null);
  }
  const expectedLocked=[];
  for(let r=1;r<=3;r++)for(let a=0;a<3;a++)for(let n=1;n<=3;n++)expectedLocked.push([r,a,n]);
  assert.deepEqual(lockedSequence,expectedLocked.slice(1));
  ok("state.playing===null && !audioAttempt && navigator.mediaSession.playbackState==='none'",'locked three-round session ends without restart');
  run("document.visibilityState='visible';resumeAudioSession();state.repeat=1;state.surahRepeat=1;state.surah=SURAHS[0];state.verses=Array.from({length:7},(_,i)=>({no:i+1,global:i+1,ar:'text'}));toggleAll();audio.ended=true;onEnded({currentTarget:audio});pauseForMediaControls()");
  ok("mediaPaused && !!pendingAudioStep && state.timer===null",'pause during gap holds next step');
  run("document.visibilityState='hidden';suspendAudioSession()");
  advance(3000);
  ok("mediaPaused && state.playing.idx===0 && !!pendingAudioStep",'locked paused gap does not advance');
  mediaHandlers.get('play')();
  ok("!mediaPaused && state.playing.idx===1 && !pendingAudioStep",'lock-screen resume advances queued next ayah');
  mediaHandlers.get('stop')();
  ok("state.playing===null && pendingAudioStep===null && !audioAttempt",'lock-screen stop cancels the session');
  run("document.visibilityState='visible';resumeAudioSession();toggleAll();suspendAudioSession(true)");
  ok("state.playing===null && audio===null",'actual navigation disposes playback');
  run("resumeAudioSession()");
  ok("!sessionSuspended && state.playing===null && audio===null",'return after navigation does not autoplay');
  // Full-surah and per-ayah repeats compose without restarting the audio element.
  run("state.surah=SURAHS.find(s=>s.id===108);state.verses=Array.from({length:state.surah.n},(_,i)=>({no:i+1,global:state.surah.start+i}));state.repeat=3;state.surahRepeat=3;state.gap=1;toggleAll()");
  const expectedSequence=[];
  const actualSequence=[];
  const initialStars=run("state.stars");
  for(let round=1;round<=3;round++) {
    for(let ayah=0;ayah<3;ayah++) {
      for(let repeat=1;repeat<=3;repeat++) {
        expectedSequence.push([round,ayah,repeat]);
        actualSequence.push(Array.from(run("[state.playing.surahRound,state.playing.idx,state.playing.rep]")));
        ok("state.playing.surahTarget===3 && !!audioAttempt",'surah repeat retains session and audio attempt');
        if(round===2 && ayah===0 && repeat===1) {
          run("onAudioError(new Error('fallback test'))");
          ok("state.playing.surahRound===2 && state.playing.idx===0 && state.playing.rep===1 && state.playing.sourceIndex===1",'fallback retains round and ayah counters');
          ok("$('audioProgressLabel').textContent.includes('Surah 2/3')",'current surah round shown');
        }
        run("audio.ended=true;onEnded({currentTarget:audio})");
        if(round!==3 || ayah!==2 || repeat!==3) {
          ok("state.timer!==null && audioAttempt===null",'configured gap between repetitions');
          advance(1000);
        }
      }
    }
  }
  assert.deepEqual(actualSequence,expectedSequence);
  ok("state.playing===null && state.timer===null && audioAttempt===null",'three complete rounds stop automatically');
  assert.equal(run("state.stars"),initialStars+3*(3+5));
  ok("store.get('hafal',[]).includes(108)",'completion and rewards are recorded');
  run("state.repeat=1;state.surahRepeat=3;toggleAll()");
  for(let i=0;i<3;i++){
    run("audio.ended=true;onEnded({currentTarget:audio})");
    if(i<2)advance(1000);
  }
  ok("state.timer!==null && state.playing.surahRound===1",'last ayah schedules next full pass');
  run("toggleAll()");advance(10000);
  ok("state.playing===null && state.timer===null",'stop cancels pending surah restart');
  run("playAyah(1,false)");
  ok("!state.playing.chain && state.playing.surahTarget===1",'single ayah tap does not start a surah loop');
  run("audio.ended=true;onEnded({currentTarget:audio})");advance(10000);
  ok("state.playing===null && state.timer===null",'single ayah stops normally');
  run("state.repeat=1;state.surahRepeat=1;stopAll();disposeAudio();state.surah=SURAHS[0];state.verses=Array.from({length:7},(_,i)=>({no:i+1,global:i+1,ar:'text'}))");
  fakeTimers.clear();realTimers=true;
  assert.equal(await run("withDeadline(()=>Promise.resolve(42),50)"),42);
  await assert.rejects(run("withDeadline(()=>new Promise(()=>{}),15)"),{name:'TimeoutError'});
  console.log('PASS bounded operation settles on timeout');
  await assert.rejects(run("(()=>{const c=new AbortController();const p=withDeadline(()=>new Promise(()=>{}),5000,c.signal);c.abort();return p})()"),{name:'AbortError'});
  console.log('PASS bounded operation settles on cancel');
  win.caches=sandbox.caches={open:async()=>{throw new Error('quota or cache failure')}};
  await run("saveSurah()");
  ok("saveJob===null && !$('btnSave').disabled && $('saveMeter').classList.contains('hidden')",'offline save cache failure restores controls');
  sandbox.caches.open=()=>new Promise(()=>{});
  const pending=run("saveSurah()");
  ok("!!saveJob && $('btnSaveText').textContent==='Batalkan' && !$('btnSave').disabled",'pending save is cancellable');
  run("cancelSave()");
  await pending;
  ok("saveJob===null && $('btnSaveText').textContent==='Simpan offline'",'cancelled offline save restores button');
  ok("verseArabic(1,0,BASMALAH_AR)===BASMALAH_AR",'Fatihah basmalah remains verse one');
  // Text timeout and request identity are checked with an immediate failed fetch.
  sandbox.fetch=async()=>{throw new Error('network failure')};
  run("state.verses.forEach(v=>delete v.ar)");
  await run("loadText(state.surah)");
  ok("textJob===null && !$('btnRetryText').classList.contains('hidden')",'text failure leaves retry available');
  // Exercise the actual click dispatcher and PIN submission, not a separate policy model.
  const click = async (id, dataset={}, section='') => {
    const button=node(id);
    button.dataset=dataset;
    button.closest=selector=>selector==='button'||selector==='#'+section?button:null;
    sandbox.testEvent={target:button};
    await run('handleAppClick(testEvent)');
    delete sandbox.testEvent;
  };
  // Start from a clean parent state; retain the earlier audio/offline tests.
  run("backHome();state.focus=new Set([114,113]);store.set('focus',[114,113]);store.set('focusModeEnabled',false);store.set('parentGateEnabled',false);store.del('parentPinHash');store.del('parentPinSalt');activateLevel('all');store.set('hafal',[114])");
  ok("state.level==='all' && !browseLevelRequiresPin('all') && $('goalPanel').classList.contains('hidden')",'free library is the default and does not mix practice dashboard');
  await click('navFocus',{nav:'focus'});
  ok("state.level==='focus' && $('homeTitle').textContent==='Hafalanku' && $('browseTools').classList.contains('hidden')",'practice page is separate');
  ok("nextPracticeTarget(new Set([114])).id===113",'continue prioritizes unfinished target');
  run("homeFilter='offline';homeQuery='110';renderGrid()");
  ok("($('grid').innerHTML.match(/data-id=/g)||[]).length===2 && $('grid').innerHTML.includes('data-id=\"113\"') && $('grid').innerHTML.includes('data-id=\"114\"')",'practice ignores stale search and offline filters');
  await click('navSurah',{nav:'home'});
  ok("state.level==='all' && !libraryAccessGranted",'free mode library does not need a grant');
  await click('btnSheet');
  ok("parentSettingsAuthorized()",'parent controls accessible when PIN intentionally disabled in free mode');
  run("state.focus.clear();store.set('focus',[]);renderFocusPicker()");
  ok("!$('btnUseFocus').disabled && $('focusModeHint').textContent.includes('minimal 1')",'empty target has responsive switch and guidance');
  await click('btnUseFocus',{},'sheet');
  ok("!focusModeEnabled() && parentSettingsAuthorized() && $('targetRow').classList.contains('needs-target')",'empty target tap explains prerequisite without closing settings');
  await click('target114',{focus:'114'},'sheet');
  await click('target113',{focus:'113'},'sheet');
  ok("state.focus.size===2 && !$('btnUseFocus').disabled && !$('targetRow').classList.contains('needs-target')",'target selection immediately enables ready state');
  await click('btnUseFocus',{},'sheet');
  ok("!focusModeEnabled() && parentGateState.pendingLevel==='enable-focus' && !$('parentGate').classList.contains('hidden')",'focus cannot activate without a PIN');
  await run("submitParentPin('1234')");
  await run("submitParentPin('1234')");
  ok("focusModeEnabled() && hasParentPin() && parentProtectionEnabled() && state.level==='focus' && !libraryAccessGranted",'PIN creation enables locked focus');
  ok("$('navLibraryLock').classList.contains('hidden')===false && $('navParentLock').classList.contains('hidden')===false",'both protected destinations show locks');
  ok("!canOpenSurah(SURAHS[0]) && canOpenSurah(SURAHS.find(s=>s.id===114))",'only target surahs accessible');
  await click('injectedCard',{id:'1'});
  ok("state.surah===null && state.level==='focus'",'direct non-target card action blocked');
  await click('injectedFilter',{filter:'offline'});
  await click('injectedLevel',{level:'all'});
  ok("state.level==='focus' && homeFilter==='all'",'hidden filter controls cannot widen scope');
  await click('injectedRepeat',{repeat:'10'},'sheet');
  ok("state.repeat===1",'closed settings cannot change repetition');
  await click('injectedSurahRepeat',{surahRepeat:'10'},'sheet');
  ok("state.surahRepeat===1",'closed settings cannot change surah repetition');
  await click('navSurah',{nav:'home'});
  ok("state.level==='focus' && !libraryAccessGranted && parentGateState.pendingLevel==='all'",'library opens PIN prompt, not catalog');
  await run("submitParentPin('0000')");
  ok("!libraryAccessGranted && state.level==='focus' && parentGateState.attempts===1",'incorrect PIN does not unlock');
  run("closeParentGate()");
  ok("!libraryAccessGranted && state.level==='focus'",'cancel PIN stays in practice');
  await click('navSurah',{nav:'home'});
  await run("submitParentPin('1234')");
  ok("libraryAccessGranted && state.level==='all' && canOpenSurah(SURAHS[0]) && !$('libraryAccessBanner').classList.contains('hidden')",'correct PIN grants temporary library visit');
  await click('libraryLevel',{level:'2'});
  ok("libraryAccessGranted && state.level==='2'",'authorized library filters need no extra PIN');
  await click('navFocus',{nav:'focus'});
  ok("!libraryAccessGranted && state.level==='focus' && browseLevelRequiresPin('all')",'returning to Hafalan revokes access');
  await click('navSurah',{nav:'home'});
  await run("submitParentPin('1234')");
  run("suspendAudioSession();resumeAudioSession()");
  ok("!libraryAccessGranted && state.level==='focus' && browseLevelRequiresPin('all')",'background revokes access and resume preserves focus');
  // Temporary library access never permits non-target audio after lock.
  await click('navSurah',{nav:'home'});
  await run("submitParentPin('1234')");
  run("store.set('text:1',Array.from({length:7},()=>({ar:'text',latin:'',id:''})));openSurah(SURAHS[0]);toggleAll();document.visibilityState='hidden';suspendAudioSession()");
  ok("!libraryAccessGranted && state.level==='focus' && state.surah===null && state.playing===null && audio===null",'background stops unauthorized non-target surah');
  run("document.visibilityState='visible';resumeAudioSession()");
  // Opening a target and playing it requires no PIN; offline button hidden in child mode.
  run("store.set('text:114',Array.from({length:6},()=>({ar:'text',latin:'',id:''})))");
  await click('targetCard',{id:'114'});
  ok("state.surah.id===114 && $('btnSave').classList.contains('hidden') && !canManageDownloads()", 'child player exposes practice, not download controls');
  await click('btnAll');
  ok("!!state.playing && state.playing.idx===0 && store.get('lastPracticedTarget',0)===114",'child can play selected target');
  run("document.visibilityState='hidden';suspendAudioSession()");
  ok("state.level==='focus' && state.surah.id===114 && !!state.playing && !libraryAccessGranted",'authorized focus target plays while locked');
  run("document.visibilityState='visible';resumeAudioSession()");
  run("stopAll();backHome()");
  await click('btnSheet');
  await run("submitParentPin('1234')");
  ok("parentSettingsAuthorized() && $('btnParentProtection').disabled",'focus requires PIN even in parent settings');
  await click('parentRepeat',{repeat:'5'},'sheet');
  ok("state.repeat===5",'authorized parent can configure repetition');
  await click('parentSurahRepeat',{surahRepeat:'5'},'sheet');
  ok("state.surahRepeat===5 && store.get('surahRepeat',1)===5",'authorized parent can save whole surah repeat');
  await click('invalidSurahRepeat',{surahRepeat:'99'},'sheet');
  ok("state.surahRepeat===5",'invalid whole surah repeat ignored');
  await click('btnUseFocus',{},'sheet');
  ok("!focusModeEnabled() && state.level==='all' && !parentSettingsAuthorized() && state.focus.size===2",'disabling focus restores library without deleting targets');
  // A second activation with an existing authenticated PIN should work immediately.
  await click('btnSheet');
  await run("submitParentPin('1234')");
  await click('btnUseFocus',{},'sheet');
  ok("focusModeEnabled() && state.level==='focus' && !libraryAccessGranted",'focus can be re-enabled with existing PIN');
  ok("(()=>{let n=0;const e={cancelable:true,touches:[{}],preventDefault(){n++}};preventMultiTouchZoom(e);return n===0})()",'single-finger touch remains native');
  ok("(()=>{let n=0;const e={cancelable:true,touches:[{},{}],preventDefault(){n++}};preventMultiTouchZoom(e);return n===1})()",'pinch touch is blocked');
  ok("(()=>{let n=0;preventPinchGesture({cancelable:true,preventDefault(){n++}});preventPinchGesture({cancelable:false,preventDefault(){n++}});return n===1})()",'Safari multi-touch gesture cancellation is bounded');
  ok("(()=>{let n=0;preventContentSelection({target:{closest:()=>null},cancelable:true,preventDefault(){n++}});return n===1})()",'content selection is blocked');
  ok("(()=>{let n=0;preventContentSelection({target:{closest:()=>({})},cancelable:true,preventDefault(){n++}});return n===0})()",'input editing is retained');
  run("stopAll();disposeAudio();cancelTextLoad();cancelSavedScan();clearTimeout(toast._t)");
  assert.ok(!worker.includes('client.navigate(')&&!worker.includes('self.skipWaiting('),'no forced worker navigation');
  console.log('PASS safe service-worker activation');
  const wc=vm.createContext({APP_VERSION:'10.2.0',AUDIO_CACHE_NAME:'hafiz-audio-v2',AUDIO_HOSTS:[],
    self:{addEventListener(){},clients:{claim:async()=>{}},location:{origin:'https://example.test'}},
    fetch:async()=>{throw new Error('offline')},caches:{open:async()=>({match:async()=>new Response('cached shell')})},
    AbortController,Request,Response,Headers,URL,setTimeout,clearTimeout,console});
  vm.runInContext(worker,wc);
  const fallback=await vm.runInContext("navigateSafely(new Request('https://example.test/'))",wc);
  assert.equal(await fallback.text(),'cached shell');
  console.log('PASS offline navigation falls back to cached shell');
  console.log('Stability checks passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
