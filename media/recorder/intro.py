import sys, time, os, json, shutil
from playwright.sync_api import sync_playwright
exec(open('rec.py').read().split("FIND =")[0].split("OUT = sys.argv[1]")[0].split("import sys")[0])  # noop
src=open('rec.py').read(); a=src.index("FL=["); b=src.index("FIND =")
exec(src[a:b])   # FL, URL, OVL
OUT=sys.argv[1]; PROF="/home/skojaku/.cache/atlas-chrome-profile-fresh"; shutil.rmtree(PROF,ignore_errors=True)
RING="""(()=>{const j=document.getElementById('jobs');if(!j)return;let r=document.getElementById('ring');if(!r){r=document.createElement('div');r.id='ring';
 r.style.cssText='position:fixed;z-index:2147483645;pointer-events:none;border:3px solid #d9381e;border-radius:10px;box-shadow:0 0 0 4px rgba(217,56,30,.25)';document.body.appendChild(r);
 const t=document.createElement('div');t.id='ringt';t.textContent='\\u2190 check here';t.style.cssText='position:fixed;z-index:2147483645;pointer-events:none;color:#d9381e;font:700 20px Georgia,serif';document.body.appendChild(t)}
 const b=j.getBoundingClientRect();r.style.left=Math.max(4,b.left-6)+'px';r.style.top=(b.top-6)+'px';r.style.width=Math.max(300,b.width+12)+'px';r.style.height=(b.height+12)+'px';
 const t=document.getElementById('ringt');t.style.left=(b.left+Math.max(300,b.width)+14)+'px';t.style.top=(b.top+4)+'px'})()"""
T0=time.time(); marks=[]
def mark(n): marks.append((n,round(time.time()-T0,2))); print("MARK",n,marks[-1][1],flush=True)
with sync_playwright() as p:
    c=p.chromium.launch_persistent_context(PROF,channel="chrome",headless=True,args=FL,viewport={"width":1280,"height":720},record_video_dir=OUT,record_video_size={"width":1280,"height":720})
    pg=c.new_page(); T0=time.time()
    def caption(t): pg.evaluate("t=>{const c=document.getElementById('cap');if(!t){c.classList.remove('on');return}c.textContent=t;c.classList.add('on')}",t)
    pg.goto(URL); pg.wait_for_selector(".pk-item"); pg.evaluate("()=>document.querySelector('.pk-item').click()")
    pg.wait_for_function("()=>window.atlasDebug",timeout=300000)
    pg.evaluate("()=>document.querySelector('#guide .veil-foot button')?.click()")
    pg.evaluate(OVL)
    pg.wait_for_timeout(3000)
    ph=pg.evaluate("()=>window.AtlasModel.state.phase"); print("phase",ph,flush=True)
    if ph=="idle": pg.evaluate("()=>{window.AtlasModel.start().catch(e=>console.log(e.message))}")
    pg.wait_for_function("()=>document.querySelector('#jobs')",timeout=60000)
    pg.evaluate(RING); mark("dl_start")
    caption("First visit: the map data and the model (about 10 GB) download once, then are cached.")
    pg.mouse.move(640,360,steps=10); pg.wait_for_timeout(5000)
    caption("Watch this line, top left. It says Downloading while it works.")
    b=pg.locator("#jobs .jb-line").bounding_box(); pg.mouse.move(b['x']+60,b['y']+8,steps=30); pg.wait_for_timeout(500)
    cb=pg.locator('#jobs .jb-count').bounding_box(); pg.mouse.move(cb['x']+20,cb['y']+8,steps=15); pg.mouse.click(cb['x']+20,cb['y']+8)
    pg.wait_for_timeout(800)
    if pg.evaluate("()=>document.querySelector('#jobs .jb-line').getAttribute('aria-expanded')")!='true': pg.evaluate("()=>document.querySelector('#jobs .jb-line').click()"); print('JSCLICK',flush=True)
    for k in range(8):
        pg.wait_for_timeout(500)
        e=pg.evaluate("()=>document.querySelector('#jobs .jb-line').getAttribute('aria-expanded')"); print('EXP',k,e,flush=True)
        if e=='true': break
    mark("expanded")
    pg.wait_for_timeout(6000)
    t=time.time(); 
    while time.time()-t<420:
        st=pg.evaluate("()=>[window.AtlasModel.state.phase,window.AtlasModel.state.got,window.AtlasModel.state.total,String(window.AtlasModel.state.error||'')]")
        if st[0] in("ready","error") : break
        pg.wait_for_timeout(2000)
    print("STATE",st,flush=True); mark("ready")
    pg.wait_for_timeout(1500); pg.evaluate(RING)
    caption("When it says Ready, click any spot to decode.")
    pg.wait_for_timeout(5000); pg.screenshot(path=OUT+"/ready.png"); mark("end")
    pg.video.path(); path=pg.video.path(); c.close(); print("VIDEO",path); json.dump(marks,open(OUT+"/marks.json","w"))
