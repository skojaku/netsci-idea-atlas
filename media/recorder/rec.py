import sys, time, json, os, shutil
from playwright.sync_api import sync_playwright
OUT = sys.argv[1]; GPU = os.environ.get("CUDA_VISIBLE_DEVICES", "")
FL=["--enable-unsafe-webgpu","--enable-features=Vulkan,WebGPU","--use-angle=vulkan","--disable-vulkan-surface","--ignore-gpu-blocklist"]
URL="https://skojaku-idea-atlas.static.hf.space/helios.html?model=q8"
OVL = """
(()=>{ if(document.getElementById('fc')) return;
 const s=document.createElement('style'); s.textContent=`
 #fc{position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;transform:translate(-100px,-100px);transition:none}
 #cap{position:fixed;left:50%;bottom:34px;transform:translateX(-50%);z-index:2147483646;pointer-events:none;background:rgba(40,32,26,.93);color:#fff;
  font:600 22px/1.3 Georgia,'Libre Baskerville',serif;padding:12px 24px;border-radius:10px;max-width:900px;text-align:center;opacity:0;transition:opacity .35s}
 #cap.on{opacity:1}`; document.head.appendChild(s);
 const f=document.createElement('div'); f.id='fc';
 f.innerHTML='<svg width="22" height="22" viewBox="0 0 22 22"><path d="M2 2 L2 17 L6.5 13 L9.5 20 L12 19 L9 12 L15 12 Z" fill="#fff" stroke="#222" stroke-width="1.4" stroke-linejoin="round"/></svg>';
 document.body.appendChild(f);
 const c=document.createElement('div'); c.id='cap'; document.body.appendChild(c);
 addEventListener('mousemove',e=>{f.style.transform=`translate(${e.clientX-2}px,${e.clientY-2}px)`},true);
 addEventListener('mousedown',e=>{f.style.filter='drop-shadow(0 0 6px #b33)'},true);
 addEventListener('mouseup',e=>{f.style.filter=''},true);
})()"""
FIND = """([x0,x1,y0,y1,minD])=>{const r=document.getElementById('helios').getBoundingClientRect(),D=window.atlasDebug,X=D.GX,Y=D.GY;
 const pts=[];for(let i=0;i<X.length;i++){const q=D.mapToScreen(X[i],Y[i]);const x=q[0]+r.left,y=q[1]+r.top;if(x>x0-120&&x<x1+120&&y>y0-120&&y<y1+120)pts.push(x,y)}
 const out=[];for(let x=x0;x<x1;x+=8)for(let y=y0;y<y1;y+=8){let m=1e9;const sec=new Array(8).fill(1e9);
  for(let i=0;i<pts.length;i+=2){const dx=pts[i]-x,dy=pts[i+1]-y,d=Math.hypot(dx,dy);if(d<m)m=d;if(d<120){const k=Math.floor((Math.atan2(dy,dx)+Math.PI)/(Math.PI/4))%8;if(d<sec[k])sec[k]=d}}
  out.push([x,y,m,Math.max(...sec)])}
 return out.filter(o=>o[2]>=minD&&o[3]<(window.__sm||80)).sort((a,b)=>b[2]-a[2]).slice(0,600)}"""
T0=time.time(); marks=[]
def mark(n): marks.append((n, round(time.time()-T0,2))); print("MARK",n,marks[-1][1],flush=True)
with sync_playwright() as p:
    c = p.chromium.launch_persistent_context("/home/skojaku/.cache/atlas-chrome-profile-rec", channel="chrome", headless=True, args=FL,
        viewport={"width":1280,"height":720}, record_video_dir=OUT, record_video_size={"width":1280,"height":720})
    pg = c.new_page(); T0=time.time()
    pg.on("pageerror", lambda e: print("PE:", e, flush=True))
    cur=[640,360]
    def move(x,y,steps=30):
        pg.mouse.move(x,y,steps=steps); cur[:]=[x,y]
    def caption(t):
        pg.evaluate("t=>{const c=document.getElementById('cap');if(!t){c.classList.remove('on');return}c.textContent=t;c.classList.add('on')}", t)
    def click(x,y):
        move(x,y); pg.wait_for_timeout(250); pg.mouse.down(); pg.wait_for_timeout(120); pg.mouse.up()
    pg.goto(URL)
    pg.wait_for_selector(".pk-item"); pg.evaluate("()=>document.querySelector('.pk-item').click()")
    pg.wait_for_function("()=>window.atlasDebug",timeout=300000)
    pg.wait_for_timeout(2500)
    pg.evaluate("()=>document.querySelector('#guide .veil-foot button')?.click()")
    pg.evaluate("()=>window.AtlasModel.start().catch(e=>console.log('E',e.message))")
    pg.wait_for_function("()=>window.AtlasModel.state.phase==='ready'",timeout=600000)
    pg.evaluate(OVL); pg.wait_for_timeout(1500)
    mark("overview")
    move(900,350,20); caption("Each dot is one paper. Papers on similar topics sit close together."); move(700,300,60); pg.wait_for_timeout(3500)
    mark("colour")
    caption("Colour the dots by field.")
    b=pg.locator('#colour button[data-c="field"]').bounding_box(); click(b['x']+b['width']/2,b['y']+b['height']/2); pg.wait_for_timeout(3500)
    caption("Or by year. Purple is old, orange is new.")
    b=pg.locator('#colour button[data-c="year"]').bounding_box(); click(b['x']+b['width']/2,b['y']+b['height']/2); pg.wait_for_timeout(3500)
    b=pg.locator('#colour button[data-c="grey"]').bounding_box(); click(b['x']+b['width']/2,b['y']+b['height']/2); pg.wait_for_timeout(500)
    mark("zoom")
    caption("Scroll to zoom in. Drag to pan. Region labels give way to paper titles.")
    zx,zy=700,330; move(zx,zy,40)
    for _ in range(4): pg.mouse.wheel(0,-300); pg.wait_for_timeout(350)
    pg.wait_for_timeout(2500)
    pg.screenshot(path=OUT+"/zoomed.png")
    mark("find1a"); spots=pg.evaluate(FIND,[420,1000,180,560,5]); mark("find1b"); print("SPOTS",spots[:5],flush=True)
    json.dump(spots,open(OUT+"/spots.json","w"))
    def decode(spot, cap, hold=5, mixed=False):
        caption(cap)
        cands=spot if isinstance(spot[0],list) else [spot]
        for sp_ in cands[:8]:
            mark("click"); click(sp_[0],sp_[1]); pg.wait_for_timeout(700)
            if pg.inner_text("#insp-badge").strip().lower()=="point": break
            print("HIT PAPER, retry",sp_,flush=True)
            pg.keyboard.press("Escape"); pg.wait_for_timeout(500)
        t=time.time()
        pg.wait_for_timeout(1500)
        last=""; stable=0
        while time.time()-t<120:
            pg.wait_for_timeout(1000)
            o=pg.inner_text("#out"); busy=pg.evaluate("()=>!!document.querySelector('#out.busy-cursor')||!!document.querySelector('#out .stage-t')")
            if not busy and len(o)>40: break
        mark("text"); print("DECODED",repr(o),int(time.time()-t),flush=True)
        pg.wait_for_timeout(2500)
        if mixed:
            caption("Mixed papers: the 8 nearest papers whose codes were blended.")
            s=pg.locator("#mix summary"); bb=s.bounding_box(); click(bb['x']+30,bb['y']+8); pg.wait_for_timeout(hold*1000)
        else: pg.wait_for_timeout(hold*1000)
        return o
    mark("decode1")
    sp=spots[0]
    o1=decode(spots,"Click an empty spot. The app mixes the nearest papers and writes what belongs there, on your own GPU.",mixed=True)
    pg.screenshot(path=OUT+"/decode1.png")
    pg.keyboard.press("Escape"); pg.wait_for_timeout(600)
    far=[o for o in spots if ((o[0]-sp[0])**2+(o[1]-sp[1])**2)**.5>230 and o[2]>=5]
    print("FAR",len(far),far[:3],flush=True)
    spots2=far or spots[5:]
    mark("decode2")
    o2=decode(spots2,"Another empty spot, another topic.",hold=6)
    pg.screenshot(path=OUT+"/decode2.png")
    pg.keyboard.press("Escape"); pg.wait_for_timeout(600)
    json.dump({"o1":o1,"o2":o2,"marks":marks},open(OUT+"/decodes.json","w"))
    mark("search")
    caption("Add a condition to find papers. First, a word in the title.")
    pg.evaluate("()=>document.querySelector('#fc')"); 
    b=pg.locator('#add-cond').bounding_box(); click(b['x']+b['width']/2,b['y']+b['height']/2); pg.wait_for_timeout(600)
    pg.locator('#scope').select_option(label="Title") if False else None
    move(900,100,15)
    pg.locator('#search').click(); pg.keyboard.type("epidemic",delay=120); pg.keyboard.press("Enter"); pg.wait_for_timeout(2500)
    caption("Matching papers glow red.")
    pg.wait_for_timeout(3500)
    pg.screenshot(path=OUT+"/search.png")
    mark("years")
    pg.locator('#filter-x').click() if pg.locator('#filter-x').is_visible() else None
    pg.wait_for_timeout(800)
    caption("Move the year slider to see the field grow over time.")
    sl=pg.locator('#year-t'); bb=sl.bounding_box(); move(bb['x']+bb['width']-6,bb['y']+bb['height']/2,25)
    lo,hi=pg.evaluate("()=>{const e=document.getElementById('year-t');return [+e.min,+e.max]}")
    for k in range(0,46):
        v=round(hi-(hi-lo)*0.0-k*(hi-2000)/45) if hi>2000 else hi
        pg.evaluate("v=>{const e=document.getElementById('year-t');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}",v)
        pg.mouse.move(bb['x']+bb['width']*(v-lo)/(hi-lo),bb['y']+bb['height']/2); pg.wait_for_timeout(110)
    pg.wait_for_timeout(2500)
    pg.screenshot(path=OUT+"/years.png")
    mark("end")
    caption("")
    pg.set_content('<body style="margin:0;background:#fcfbf7;display:flex;height:100vh;align-items:center;justify-content:center;flex-direction:column;font-family:Georgia,serif;color:#4a3b2c"><div style="font-size:54px">Idea Atlas</div><div style="font-size:24px;margin-top:20px;color:#8a7458">Try it: skojaku-idea-atlas.static.hf.space/helios.html</div></body>')
    pg.wait_for_timeout(4000)
    mark("done")
    path=pg.video.path(); c.close(); print("VIDEO",path,flush=True)
    json.dump(marks,open(OUT+"/marks.json","w"))
