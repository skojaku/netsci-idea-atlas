// Rotating usage tips (top left). One chip at a time, changes every 7 s, click = next, stops after two rounds
// (unless hovered); hidden while a window is open or once the chat has messages.
(() => {
  const TIPS = [
    "<b>Click an empty spot</b> on the map: the model writes about what would sit there.",
    "<b>Hold Shift and drag</b> a loop around dots: a window describes those papers.",
    "<b>Click a dot</b> to read the paper and decode it.",
    "Try typing <b>papers by Mark Newman</b> in the chat box.",
    "Try <b>compare epidemic with brain</b>: blue = more of A, yellow = more of B.",
    "Drag <b>up to</b> (or press ▶) to watch the field grow year by year.",
    "<b>Colour</b> the dots by field or by year.",
    "<b>Pair an agent</b> lets Claude Code or similar drive the map.",
  ];
  const box = document.getElementById("tips"), chip = document.getElementById("tip");
  if (!box || !chip) return;
  let i = Math.floor(Math.random() * TIPS.length), shown = 0, timer = null;
  const blocked = () => !!document.querySelector(".veil:not([hidden])") ||
    !!document.querySelector("#talk-log > :not(.hello)");
  function show() {
    box.hidden = blocked();
    if (box.hidden) return;
    chip.classList.remove("on");
    setTimeout(() => { chip.innerHTML = TIPS[i % TIPS.length]; i++; shown++; chip.classList.add("on"); }, 350);
  }
  function tick() {
    if (shown >= TIPS.length * 2 && !chip.matches(":hover")) { box.hidden = true; return; }
    if (!chip.matches(":hover")) show();
    timer = setTimeout(tick, 7000);
  }
  chip.onclick = () => { clearTimeout(timer); show(); timer = setTimeout(tick, 9000); };
  setTimeout(tick, 2500);
})();
