// Emberbuoy: one chosen sky drives the whole page. Nothing here is ever sent anywhere.
(function () {
  const PLACE = 32;
  const WHOLE_RAFT = 210;

  const root = document.documentElement;
  const $ = (id) => document.getElementById(id);
  const form = $("book-form");
  const proofs = document.querySelectorAll(".proofs button");

  // Nothing before opening day can be picked, and nothing in the past
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const opening = new Date(2027, 1, 6);
  const first = today > opening ? today : opening;
  let month = new Date(first.getFullYear(), first.getMonth(), 1);
  let day = null;

  const longDay = (d) => d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

  function drawMonth() {
    cut($("cal-month"), month.toLocaleDateString("en-GB", { month: "long", year: "numeric" }));
    $("cal-prev").disabled = month <= first;

    const days = $("cal-days");
    days.textContent = "";
    const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    for (let n = 1; n <= count; n++) {
      const date = new Date(month.getFullYear(), month.getMonth(), n);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cal-day";
      b.textContent = n;
      b.disabled = date < first;
      b.setAttribute("aria-label", longDay(date));
      b.setAttribute("aria-pressed", String(!!day && +date === +day));
      // Weeks start on Monday
      if (n === 1) b.style.gridColumnStart = ((date.getDay() + 6) % 7) + 1;
      b.addEventListener("click", () => {
        day = date;
        days.querySelectorAll(".cal-day").forEach((d) => d.setAttribute("aria-pressed", String(d === b)));
        update();
      });
      days.append(b);
    }
  }

  function turn(step) {
    month = new Date(month.getFullYear(), month.getMonth() + step, 1);
    drawMonth();
  }

  function update() {
    const sky = form.elements.sky.value;
    const places = form.elements.places.value;
    const whole = places === "whole";
    const n = whole ? 8 : Number(places);
    const price = whole ? WHOLE_RAFT : n * PLACE;

    root.dataset.sky = sky;
    proofs.forEach((p) => p.setAttribute("aria-pressed", String(p.dataset.sky === sky)));
    document.querySelectorAll("#hats .hat").forEach((hat, i) => hat.classList.toggle("on", i < n));

    cut($("t-sky"), sky[0].toUpperCase() + sky.slice(1));
    cut($("t-day"), day ? longDay(day) : "Pick a day");
    $("t-start").textContent = form.querySelector(".sky-pick[data-sky=" + sky + "] time").textContent;
    cut($("t-price"), "$" + price);
    $("t-sum").textContent = whole
      ? "The whole raft, all eight places"
      : n === 1 ? "1 place at $" + PLACE : n + " places at $" + PLACE + " each";

    // Seven or eight single places cost more than the whole raft, so say so
    const extra = price - WHOLE_RAFT;
    $("saving").textContent = !whole && extra > 0
      ? "The whole raft is $" + extra + " less than " + n + " single places."
      : "";
  }

  $("cal-prev").addEventListener("click", () => turn(-1));
  $("cal-next").addEventListener("click", () => turn(1));
  form.addEventListener("change", update);
  proofs.forEach((p) => p.addEventListener("click", () => {
    form.elements.sky.value = p.dataset.sky;
    update();
  }));
  form.addEventListener("submit", (e) => e.preventDefault());

  // A link can open on a chosen session, e.g. index.html?sky=night&places=whole
  const asked = new URLSearchParams(location.search);
  ["sky", "places"].forEach((name) => {
    const option = [...form.elements[name]].find((o) => o.value === asked.get(name));
    if (option) option.checked = true;
  });

  drawMonth();
  update();
})();
