#!/usr/bin/env python3
"""Deterministic browser QA: real app HTML/CSS/assets and production render functions.

External audio/text fetches and account state are isolated from this layout test.
No package installation is required; GitHub-hosted Ubuntu runners ship Chrome.
"""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
chrome = next((shutil.which(x) for x in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser") if shutil.which(x)), None)
if not chrome:
    raise SystemExit("Chrome/Chromium required for layout QA")

app = (ROOT / "app.js").read_text()
index = (ROOT / "index.html").read_text()
render = app[app.index("const SURAH_ART_THEMES"):app.index("function renderSegs")]
picker = app[app.index("function renderFocusPicker("):app.index("function guideFocusSelection(")]
segments = app[app.index("function renderSegs()"):app.index("function renderVerses()")]
setup = r"""
const $ = id => document.getElementById(id);
const state = {level:'all', focus:new Set([114,113,112]), verses:[],repeat:1,surahRepeat:1,gap:1,speed:1,reciter:'ar.alafasy'};
const REPEATS=[1,3,5,10],GAPS=[0,1,2,4],SPEEDS=[0.75,0.9,1,1.15];
const store = {get:(key, fallback)=>key==='hafal'?[114,105]:fallback};
const FEATURES = {memorizationMarker:false};
const icon = (id, cls='ico') => '<svg class="'+cls+'" aria-hidden="true"><use href="#'+id+'"></use></svg>';
const esc = s => String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const surahSaved = s => s.id===114 || s.id===113;
let libraryAccessGranted=false, sessionSuspended=false;
const focusModeEnabled=()=>false, browseLevelRequiresPin=()=>false, canOpenSurah=s=>!!s, parentProtectionEnabled=()=>true;
const nextPracticeTarget=hafal=>SURAHS.find(s=>state.focus.has(s.id)&&!hafal.has(s.id))||null;
const stopAll=()=>{}, renderVerses=()=>{}, renderMarkerSummary=()=>{}, updateSaveBtn=()=>{}, renderAudioProgress=()=>{}, loadText=()=>{}, cancelTextLoad=()=>{}, cancelSave=()=>{}, setTextStatus=()=>{};
"""
checks = r"""
renderGrid();
// Production uses lazy images; eagerly decode in this all-cards geometry fixture.
const initialImages = [...document.querySelectorAll('#grid .card__sym')];
const lazyCount = initialImages.filter(img => img.loading === 'lazy').length;
initialImages.forEach(img => { img.loading = 'eager'; });
window.runLayoutQA = function() {
  const rect = e => e.getBoundingClientRect();
  const assert = (ok,msg) => {if(!ok) throw new Error(innerWidth+'px: '+msg);};
  const close = (a,b) => Math.abs(a-b)<1.5;
  const cards = [...document.querySelectorAll('#grid .card')];
  assert(cards.length===38,'38 cards');
  assert(lazyCount===32,'32 offscreen-friendly lazy images');
  assert(+cards[0].dataset.id===1,'Al-Fatihah first');
  const artPaths=new Set(), artBounds=new Map();
  const expectedHeight=rect(cards[0]).height;
  const gridRect=rect($('grid'));
  for (const card of cards) {
    const id=+card.dataset.id;
    const labels=rect(card.querySelector('.card__labels'));
    const art=rect(card.querySelector('.card__art'));
    const copy=rect(card.querySelector('.card__copy'));
    const footer=rect(card.querySelector('.card__meta'));
    const box=rect(card);
    const img=card.querySelector('.card__sym');
    const ir=rect(img);
    assert(img.complete && img.naturalWidth===384 && img.naturalHeight===384,'loaded artwork '+id);
    artPaths.add(img.getAttribute('src'));
    assert(labels.bottom<=art.top+1 && art.bottom<=copy.top+1 && copy.bottom<=footer.top+1,'separate regions '+id);
    assert(box.left>=gridRect.left-1 && box.right<=gridRect.right+1,'card within grid '+id);
    assert(close(box.height,expectedHeight),'consistent card height '+id);
    assert(close((art.left+art.right)/2,(ir.left+ir.right)/2) && close((art.top+art.bottom)/2,(ir.top+ir.bottom)/2),'centered icon '+id);
    for(const sel of ['.card__copy','.card__ar','.card__name','.card__meaning']){
      const e=card.querySelector(sel);
      assert(e.scrollWidth<=e.clientWidth+2,'no horizontal clipping '+id+' '+sel);
    }
    // Check visible artwork rather than the square transparent canvas.
    const canvas=document.createElement('canvas');canvas.width=384;canvas.height=384;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0);
    const pixels=ctx.getImageData(0,0,384,384).data;
    let left=384,top=384,right=0,bottom=0;
    for(let y=0;y<384;y++)for(let x=0;x<384;x++)if(pixels[(y*384+x)*4+3]>30){
      left=Math.min(left,x);right=Math.max(right,x+1);top=Math.min(top,y);bottom=Math.max(bottom,y+1);
    }
    assert(right>left && bottom>top,'nonempty artwork '+id);
    assert(left>=46 && top>=46 && right<=338 && bottom<=338,'12 percent safe margins '+id);
    assert(ir.left>=art.left+5 && ir.right<=art.right-5 && ir.top>=art.top+5 && ir.bottom<=art.bottom-5,'whole image inside panel '+id);
    artBounds.set(id,{left,top,right,bottom});
    assert(ir.left+left*ir.width/384>=art.left-1.5 && ir.right-(384-right)*ir.width/384<=art.right+1.5 &&
      ir.top+top*ir.height/384>=art.top-1.5 && ir.bottom-(384-bottom)*ir.height/384<=art.bottom+1.5,'visible artwork fits '+id);
  }
  assert(artPaths.size===38,'unique artwork paths');
  const columns=cards.filter(c=>close(rect(c).top,rect(cards[0]).top)).length;
  assert(columns===(innerWidth<=620?2:innerWidth<=760?3:4),'responsive columns '+columns);
  for(const s of SURAHS){
    openSurah(s);
    const visual=rect(document.querySelector('.hero__visual'));
    const identity=rect(document.querySelector('.hero__text'));
    const hero=rect($('hero'));
    const ir=rect($('heroSym'));
    const b=artBounds.get(s.id);
    assert(visual.right<=identity.left+1,'detail artwork and text do not overlap '+s.id);
    assert(ir.left>=visual.left+7 && ir.right<=visual.right-7 && ir.top>=visual.top+7 && ir.bottom<=visual.bottom-7,'whole detail image inside panel '+s.id);
    assert(visual.left>=hero.left && identity.right<=hero.right+1,'detail within hero '+s.id);
    assert(close((ir.left+ir.right)/2,(visual.left+visual.right)/2),'centered detail artwork '+s.id);
    assert(ir.left+b.left*ir.width/384>=visual.left-1.5 && ir.right-(384-b.right)*ir.width/384<=visual.right+1.5 &&
      ir.top+b.top*ir.height/384>=visual.top-1.5 && ir.bottom-(384-b.bottom)*ir.height/384<=visual.bottom+1.5,'visible detail artwork fits '+s.id);
    assert($('heroSym').getAttribute('src')===surahArt(s) && $('heroNumber').textContent==='Surah '+s.id,'correct detail identity '+s.id);
    assert($('heroName').textContent===s.name && $('heroAr').textContent===s.ar,'correct detail text '+s.id);
    for(const id of ['heroAr','heroName','heroMeta']){
      const e=$(id);assert(e.scrollWidth<=e.clientWidth+2,'no detail text clipping '+s.id+' '+id);
    }
  }
  backHome();
  state.level='focus';homeQuery='110';renderGrid();
  const targetCards=[...document.querySelectorAll('#grid .card')];
  assert(targetCards.length===3 && targetCards.every(c=>state.focus.has(+c.dataset.id)),'focus ignores stale filters and only shows targets');
  assert($('browseTools').classList.contains('hidden') && !$('goalPanel').classList.contains('hidden') && !$('btnContinue').classList.contains('hidden'),'distinct focus dashboard');
  assert($('homeTitle').textContent==='Hafalanku','focus heading');
  const nav=[...document.querySelectorAll('.dock .nav-btn')];
  assert(nav.length===3 && nav.every(b=>rect(b).width>=44 && rect(b).height>=44),'three accessible navigation targets');
  assert(nav.map(b=>b.textContent.trim()).join('|')==='Surah|Hafalan|Orang Tua','distinct navigation labels');
  for (const button of nav) {
    const tile=rect(button.querySelector('.nav-symbol')), art=rect(button.querySelector('.nav-symbol>.ico'));
    assert(close(art.width,24)&&close(art.height,24),'uniform navigation icon size');
    assert(close((tile.left+tile.right)/2,(art.left+art.right)/2)&&close((tile.top+tile.bottom)/2,(art.top+art.bottom)/2),'centered navigation icon');
  }
  $('navLibraryLock').classList.remove('hidden');
  assert(rect($('navLibraryLock')).width<24,'compact lock badge');
  const rightIcon=$('btnContinue').querySelector('.continue-chevron');
  assert(rightIcon.querySelector('use').getAttribute('href')==='#i-chevron-right' && close(rect(rightIcon).width,16)&&close(rect(rightIcon).height,16),'continue uses forward chevron: '+rightIcon.querySelector('use').getAttribute('href')+' '+rect(rightIcon).width+'x'+rect(rightIcon).height);
  $('sheet').classList.remove('hidden');
  const panel=$('sheet').querySelector('.sheet__panel');
  $('programSettings').open=true;
  const toggle=$('btnUseFocus');
  const priorTargets=new Set(state.focus);
  state.focus.clear();
  renderFocusPicker();
  assert(!toggle.disabled && $('focusModeHint').textContent.includes('minimal 1'),'empty target switch responds');
  assert($('focusPicker').querySelectorAll('[data-focus]').length===38,'all target choices rendered');
  const first=$('focusPicker').querySelector('[data-focus="1"]');
  state.focus.add(1);
  renderFocusPicker(1);
  assert(first===$('focusPicker').querySelector('[data-focus="1"]') && first.getAttribute('aria-pressed')==='true','target tap keeps existing DOM node');
  state.focus=priorTargets;
  renderFocusPicker();
  let labelClicks=0;
  toggle.addEventListener('click',()=>labelClicks++,{once:true});
  document.querySelector('label[for="btnUseFocus"]').click();
  assert(labelClicks===1,'tap on focus label activates same switch');
  assert(rect(toggle).width>=44&&rect(toggle).height>=44,'focus switch touch target');
  assert(getComputedStyle($('heroName')).userSelect==='none','ordinary text cannot be selected');
  assert(getComputedStyle($('surahSearch')).userSelect==='text','search text remains editable');
  assert(getComputedStyle($('sheet').querySelector('.sheet__head')).position==='sticky','parent header remains visible');
  assert(getComputedStyle($('focusPicker')).overflowY==='auto','target list scrolls natively');
  toggle.setAttribute('aria-checked','false');
  const track=getComputedStyle(toggle,'::before');
  assert(track.backgroundColor==='rgb(202, 213, 218)','inactive toggle uses neutral track');
  toggle.setAttribute('aria-checked','true');
  assert(getComputedStyle(toggle,'::before').backgroundColor==='rgb(15, 118, 110)','active toggle uses emerald track');
  assert(panel.scrollWidth<=panel.clientWidth+2,'parent settings horizontal fit');
  assert(close(rect($('btnCloseSheet')).width,44),'close button is consistent');
  $('programSettings').open=false;
  $('practiceSettings').open=true;
  renderSegs();
  const surahRepeats=[...$('segSurahRepeat').querySelectorAll('button')];
  assert(surahRepeats.map(b=>b.dataset.surahRepeat).join(',')==='1,3,5,10','surah repeat choices');
  assert(surahRepeats.every(b=>rect(b).height>=44 && rect(b).width>=44),'whole surah repeat touch targets');
  assert(panel.scrollWidth<=panel.clientWidth+2,'repeat settings fit mobile panel');
  state.surahRepeat=5;renderSegs();
  assert($('segSurahRepeat').querySelector('[aria-pressed="true"]').dataset.surahRepeat==='5','surah repeat selection updates');
  $('sheet').classList.add('hidden');
  assert(document.querySelectorAll('.parent-group').length===4,'four settings groups');
  assert(!$('viewSurah').querySelector('[data-repeat], [data-surah-repeat], [data-gap], #segRepeat, #segSurahRepeat, #segGap, #segSpeed'),'training controls moved out of child player');
  return 'PASS '+innerWidth+'px: 38 cards, 38 details, navigation and controls';
};
"""
# Use actual index and stylesheet cascade, but block external font requests for deterministic testing.
# Local browser fallback fonts are intentionally tested, not remote network availability.
frame = re.sub(r'<link[^>]+https://fonts\.[^>]+>', '', index)
frame, replaced = re.subn(r'<script src="\./app\.js\?v=[^"]+"></script>', lambda _: '<script>'+setup+render+segments+picker+checks+'</script>', frame)
assert replaced==1, 'app script anchor missing'

runner = """<!doctype html><meta charset="utf-8"><body><pre id="result">PENDING</pre><script>
const widths=[320,390,430,768];
Promise.all(widths.map(width=>new Promise(resolve=>{
  const frame=document.createElement('iframe');
  frame.style.cssText='display:block;border:0;width:'+width+'px;height:900px';
  frame.onload=()=>{try{resolve(frame.contentWindow.runLayoutQA())}catch(error){resolve('FAIL '+width+'px: '+error.message)}};
  frame.src='/__layout_frame?width='+width;document.body.append(frame);
}))).then(results=>{
  document.getElementById('result').textContent=results.join(' | ');
  document.body.dataset.result=results.every(s=>s.startsWith('PASS '))?'pass':'fail';
});
</script></body>"""

class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,directory=str(ROOT),**kwargs)
    def log_message(self,*args):
        pass
    def do_GET(self):
        if self.path.startswith('/__layout_frame'):
            body=frame.encode()
        elif self.path.startswith('/__layout_test'):
            body=runner.encode()
        else:
            return super().do_GET()
        self.send_response(200)
        self.send_header('Content-Type','text/html; charset=utf-8')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)

server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
Thread(target=server.serve_forever,daemon=True).start()
try:
    with TemporaryDirectory() as profile:
        result=subprocess.run([
            chrome,'--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
            '--disable-background-networking','--no-first-run','--no-default-browser-check',
            '--user-data-dir='+profile,'--window-size=1024,900','--virtual-time-budget=12000','--dump-dom',
            f'http://127.0.0.1:{server.server_port}/__layout_test'
        ],capture_output=True,text=True,timeout=60)
        output=result.stdout
        message=re.search(r'<pre id="result">([^<]*)</pre>',output)
        print(message.group(1) if message else output[-2000:])
        if result.returncode or 'data-result="pass"' not in output:
            print(result.stderr[-2000:],file=sys.stderr)
            sys.exit(1)
finally:
    server.shutdown()
