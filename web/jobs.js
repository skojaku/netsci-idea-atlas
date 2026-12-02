// One place for everything that runs in the background: a strip under the header with one progress
// bar (the job in front) and the number of jobs; a click opens the whole queue. Every slow step adds
// a job here: opening an atlas, loading data, downloading and starting the model, each answer.
//
//   const j = Jobs.add("Downloading the model", { quiet: 0 });
//   j.set("0.4 / 2.2 GB", 0.18);   // text, fraction (null = no known size)
//   j.wait("behind 1 answer");      // waiting, not running
//   j.done() / j.fail("message")
//   Jobs.track(label, promise, { quiet: 300 })   // a promise as a job (shown only if it takes > quiet ms)
//   Jobs.note(key, text)            // standing facts for the idle line ("Model ready on your GPU")
"use strict";

window.Jobs = (() => {
  const jobs = [];
  const notes = new Map();
  let seq = 0, open = false, raf = 0, el = null;

  function mount() {
    if (el) return;
    el = document.createElement("div");
    el.id = "jobs";
    el.innerHTML = `<button type="button" class="jb-line" aria-expanded="false">
        <span class="jb-dot"></span><span class="jb-text"></span><span class="jb-count"></span></button>
      <div class="jb-bar"><i></i></div><ol class="jb-list" hidden></ol>`;
    const header = document.querySelector("header");
    if (header) header.after(el); else document.body.prepend(el);
    el.querySelector(".jb-line").onclick = () => { open = !open; render(); };
    document.addEventListener("click", (e) => { if (open && !el.contains(e.target)) { open = false; render(); } });
  }
  const visible = () => jobs.filter((j) => !j.hiddenUntil || j.hiddenUntil <= performance.now() || j.state !== "running" && j.state !== "waiting");
  const secs = (j) => `${((performance.now() - j.t0) / 1000).toFixed(0)} s`;
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function render() {
    raf = 0;
    if (!document.body) return;
    mount();
    const vis = visible().filter((j) => !j.quietGone);
    const live = vis.filter((j) => j.state === "running" || j.state === "waiting");
    const front = live.find((j) => j.state === "running") || live[0] || vis.find((j) => j.state === "error");
    const line = el.querySelector(".jb-text"), count = el.querySelector(".jb-count"), bar = el.querySelector(".jb-bar i");
    el.className = front ? front.state : "idle";
    if (front) {
      line.innerHTML = `<b>${esc(front.label)}</b>${front.text ? ` · ${esc(front.text)}` : ""}`;
      const f = front.frac;
      bar.style.width = f == null ? "" : `${Math.round(100 * Math.min(1, f))}%`;
      bar.classList.toggle("indet", front.state === "running" && f == null);
    } else {
      line.textContent = ["Ready", ...notes.values()].join(" · ");
      bar.style.width = "0"; bar.classList.remove("indet");
    }
    const more = live.length - (front && live.includes(front) ? 1 : 0);
    count.textContent = live.length ? `${live.length} job${live.length === 1 ? "" : "s"}${more ? ` (${more} more)` : ""} ${open ? "▴" : "▾"}`
      : vis.length ? `${open ? "▴" : "▾"}` : "";
    const list = el.querySelector(".jb-list");
    list.hidden = !open || !vis.length;
    el.querySelector(".jb-line").setAttribute("aria-expanded", String(open));
    if (open) {
      list.innerHTML = vis.map((j) => `<li class="${j.state}">
          <div class="jl"><b>${esc(j.label)}</b><span>${j.state === "waiting" ? "waiting" : j.state === "running" ? secs(j) : j.state === "error" ? "failed" : "done"}</span></div>
          ${j.text ? `<div class="jt">${esc(j.text)}</div>` : ""}
          ${j.state === "running" ? `<div class="jb-bar"><i class="${j.frac == null ? "indet" : ""}" style="width:${j.frac == null ? "" : Math.round(100 * Math.min(1, j.frac)) + "%"}"></i></div>` : ""}
        </li>`).join("");
    }
  }
  const later = () => { if (!raf) raf = requestAnimationFrame(render); };
  setInterval(() => { if (open && jobs.some((j) => j.state === "running")) later(); }, 1000);   // elapsed times

  function add(label, { quiet = 0 } = {}) {
    const j = { id: ++seq, label, text: "", frac: null, state: "running", t0: performance.now(),
      hiddenUntil: quiet ? performance.now() + quiet : 0 };
    if (quiet) setTimeout(later, quiet + 10);
    jobs.push(j);
    const api = {
      set(text, frac = j.frac) { j.text = text; j.frac = frac; j.state = "running"; later(); return api; },
      wait(text) { j.text = text; j.state = "waiting"; later(); return api; },
      label(l) { j.label = l; later(); return api; },
      done(text) {
        if (j.state === "done") return;
        j.state = "done"; j.frac = 1; if (text !== undefined) j.text = text;
        if (j.hiddenUntil > performance.now()) j.quietGone = true;     // finished before it was shown
        setTimeout(() => { jobs.splice(jobs.indexOf(j), 1); later(); }, 2500);
        later();
      },
      fail(msg) {
        j.state = "error"; j.text = msg;
        setTimeout(() => { const k = jobs.indexOf(j); if (k >= 0) jobs.splice(k, 1); later(); }, 20000);
        later();
      },
    };
    later();
    return api;
  }
  async function track(label, promise, opts) {
    const j = add(label, opts);
    try { const v = await promise; j.done(); return v; } catch (e) { j.fail(e.message); throw e; }
  }
  function note(key, text) { if (text) notes.set(key, text); else notes.delete(key); later(); }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", later); else later();
  return { add, track, note };
})();
