(() => {
  // One round is one trip through the words. One hand keeps the beat; the other goes across it.
  const RHYTHMS = {
    "3v2": {
      words: ["Not", "dif", "fi", "cult"],
      phrase: "Not dif-fi-cult",
      tip: 'Keep <span class="whole">dif-fi-cult</span> even.',
      clicks: "Two",
      across: { name: "three", n: 3, words: [0, 1, 3] },
      beat: { name: "two", n: 2, words: [0, 2] },
      picture:
        "A black circle. A mustard triangle touches it at Not, dif and cult. A vermilion line runs from Not straight down to fi. A hand goes round, once each time you say the words.",
    },
    "4v3": {
      words: ["pass", "the", "gol", "den", "but", "ter"],
      phrase: "pass the gol-den but-ter",
      tip: 'It’s <b>pass the <span class="whole">gol-den</span> <span class="whole">but-ter</span></b>, with room after pass and after ter.',
      clicks: "Three",
      across: { name: "four", n: 4, words: [0, 1, 3, 5] },
      beat: { name: "three", n: 3, words: [0, 2, 4] },
      picture:
        "A black circle. A vermilion square touches it at pass, the, den and ter. A mustard triangle touches it at pass, gol and but. A hand goes round, once each time you say the words.",
    },
    "5v4": {
      words: ["I’m", "look", "ing", "for", "a", "home", "to", "buy"],
      phrase: "I’m look-ing for a home to buy",
      tip: 'Each row is one beat. Leave room after <b>I’m</b> and after <b>buy</b>.',
      clicks: "Four",
      across: { name: "five", n: 5, words: [0, 1, 3, 5, 7] },
      beat: { name: "four", n: 4, words: [0, 2, 4, 6] },
      picture:
        "A black circle. A mustard pentagon touches it at I’m, look, for, home and buy. A vermilion square touches it at I’m, ing, a and to. A hand goes round, once each time you say the words.",
    },
  };
  const STEP = 4;
  const SLOWEST = 40;
  const FASTEST = 160;
  const GOAL = 8; // rounds in a row before the page offers the next speed
  const ON = 0.045; // seconds either side that count as on it
  const CLEAN = 0.08; // seconds either side that still make a clean round
  const LANE = 0.2; // seconds from the middle of the lane to its end
  const AHEAD = 0.12; // how far ahead sounds are scheduled
  const REST = 1 / 6; // where the hand waits: on its way from Not to dif

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  /* Fat letters: Futura where the phone has it, the title's drawn letters where it doesn't (Android) */

  const WIDTHS = {
    a: 72, b: 72, c: 72, d: 72, e: 72, f: 50, g: 72, h: 72, i: 30, l: 30, m: 106, n: 72, o: 72, p: 72,
    r: 52, s: 66, t: 48, u: 72, v: 82, w: 112, y: 80, F: 66, L: 64, N: 80, P: 81, R: 80, S: 80, T: 76,
    W: 128, k: 80, I: 30, "’": 30, 0: 72, 1: 44, 2: 72, 3: 72, 4: 80, 5: 72, 6: 72, 7: 72, 8: 72, 9: 72,
  };
  const EM = 0.006; // one drawn unit, in ems: a little taller than Futura, to be as heavy

  const hasFutura = (() => {
    const pen = document.createElement("canvas").getContext("2d");
    const width = (font) => {
      pen.font = `40px ${font}`;
      return pen.measureText("Not difficult").width;
    };
    return width('"Futura-CondensedExtraBold", monospace') !== width("monospace");
  })();

  function shapes(word) {
    let width = 0;
    const uses = [...word].map((c) => {
      const use = `<use href="#l-${c === "’" ? "apos" : c}" x="${width}" />`;
      width += WIDTHS[c] + 6;
      return use;
    });
    return { uses: uses.join(""), width: width - 6 };
  }

  function letter(el, text) {
    if (hasFutura) return (el.textContent = text);
    const words = text.split(/\s+/).map((word) => {
      const { uses, width } = shapes(word);
      return `<svg class="drawn" viewBox="0 -42 ${width} 176" style="width:${width * EM}em" aria-hidden="true">${uses}</svg>`;
    });
    el.innerHTML = `<span class="spoken">${text}</span>${words.join(" ")}`;
  }

  if (!hasFutura) {
    $$(".word, .pad-hand, .panel h2, .path h2, .path h3, .minutes b").forEach((el) => letter(el, el.textContent.trim()));
    $$(".calls").forEach((calls) => {
      const size = 32 * EM;
      calls.innerHTML = [...calls.children].map((call) => {
        const { uses, width } = shapes(call.textContent);
        const x = call.getAttribute("x") - (width * size) / 2;
        const y = call.getAttribute("y") - 100 * size;
        return `<g class="drawn" transform="translate(${x} ${y}) scale(${size})">${uses}</g>`;
      }).join("");
    });
  }

  const store = {
    get(key, fallback) {
      try {
        return JSON.parse(localStorage.getItem("3v2." + key)) ?? fallback;
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem("3v2." + key, JSON.stringify(value));
      } catch {}
    },
  };

  let ctx = null;
  let noise = null;
  let timer = 0;
  let playing = false;
  let rounds = [];
  let streak = 0;
  let difRuns = 0; // rounds in a row with dif early
  let recent = [];
  let step = "say";
  let rhythm = "3v2";
  let R = RHYTHMS[rhythm];
  let muted = { across: false, beat: false };
  // Each rhythm keeps its own speed. Three against two has the plain names.
  const own = (key) => (rhythm === "3v2" ? key : `${rhythm}.${key}`);
  let bpm = store.get("bpm", 60);
  let swapped = store.get("swapped", false);
  let offset = store.get("offset", 0);
  let best = store.get("best", 0);

  /* Sound: a low cajon thump for the beat, a slap for the hand across it */

  function wake() {
    if (!ctx) {
      if (navigator.audioSession) navigator.audioSession.type = "playback";
      ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
      noise = ctx.createBuffer(1, ctx.sampleRate * 0.2, ctx.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    return ctx.state === "running" ? Promise.resolve() : ctx.resume();
  }

  function envelope(t, level, length) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + length);
    g.connect(ctx.destination);
    return g;
  }

  function tone(type, from, to, t, level, length) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + length);
    o.connect(envelope(t, level, length));
    o.start(t);
    o.stop(t + length);
  }

  function rustle(kind, freq, t, level, length) {
    const s = ctx.createBufferSource();
    const f = ctx.createBiquadFilter();
    s.buffer = noise;
    f.type = kind;
    f.frequency.value = freq;
    s.connect(f).connect(envelope(t, level, length));
    s.start(t);
    s.stop(t + length);
  }

  function hitSound(part, t, level) {
    if (part === "beat") {
      tone("sine", 190, 75, t, level, 0.24);
      rustle("lowpass", 900, t, level * 0.6, 0.04);
    } else {
      rustle("bandpass", 1900, t, level, 0.09);
      tone("triangle", 340, 240, t, level * 0.5, 0.08);
    }
  }

  /* Time */

  // What is coming out of the speaker right now, not what is being scheduled.
  const heard = () => ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);

  function makeRound(start, countIn = false) {
    const length = (60 * R.beat.n) / bpm;
    const hits = [];
    for (const part of countIn ? ["beat"] : ["across", "beat"]) {
      const { n, words } = R[part];
      for (let i = 0; i < n; i++) {
        hits.push({ part, word: words[i], t: start + (i * length) / n, turn: i / n, tap: null });
      }
    }
    return { start, length, end: start + length, bpm, hits, countIn, extra: false, judged: false };
  }

  function schedule() {
    const t = ctx.currentTime;
    const last = rounds[rounds.length - 1];
    if (t > last.end - last.length / 2) rounds.push(makeRound(last.end));
    for (const r of rounds) {
      for (const h of r.hits) {
        if (h.sounded || h.t > t + AHEAD) continue;
        h.sounded = true;
        const at = Math.max(h.t, t);
        if (r.countIn) tone("square", 1100, 900, at, 0.12, 0.04);
        else if (!muted[h.part]) hitSound(h.part, at, 0.5);
      }
      if (!r.judged && heard() > r.end) judge(r);
    }
    while (rounds.length > 4) rounds.shift();
  }

  function draw() {
    if (!playing) return;
    const t = heard();
    for (const r of rounds) {
      for (const h of r.hits) {
        if (h.shown || h.t > t) continue;
        h.shown = true;
        if (r.countIn) say(["One…", "Two…", "Three…", "Four…"][Math.round(h.turn * R.beat.n)]);
        else flash(h.word);
        if (calm.matches) point(h.turn);
      }
      if (!calm.matches && t >= r.start && t < r.end) point((t - r.start) / r.length);
    }
    requestAnimationFrame(draw);
  }

  /* Judging */

  // Mute one hand and that hand is yours, while the page keeps the other going.
  // With neither or both muted, you play both.
  const yours = (part) => muted.across === muted.beat || muted[part];

  function tap(side, e) {
    const pad = $(`.hand[data-side="${side}"] .pad`);
    const part = $(`.hand[data-side="${side}"]`).dataset.role;
    pad.classList.add("down");
    setTimeout(() => pad.classList.remove("down"), 110);
    wake();
    hitSound(part, ctx.currentTime, 0.9);
    if (!playing || step === "say") return;

    const late = Math.min(Math.max((performance.now() - e.timeStamp) / 1000, 0), 0.1);
    score(part, heard() - late - offset);
  }

  function score(part, t) {
    if (!yours(part)) return;
    let near = null;
    for (const r of rounds) {
      if (r.countIn) continue;
      for (const h of r.hits) {
        if (h.part === part && (!near || Math.abs(t - h.t) < Math.abs(t - near.h.t))) near = { r, h };
      }
    }
    if (!near || Math.abs(t - near.h.t) > near.r.length / R[part].n / 2) return;
    if (near.h.tap !== null) {
      near.r.extra = true;
      return;
    }
    near.h.tap = t - near.h.t;
    recent.push(near.h.tap);
    if (recent.length > 24) recent.shift();
    mark(part, near.h.tap);
  }

  const early = (d) => (d < 0 ? "early" : "late");

  function judge(r) {
    const WORDS = R.words;
    const word = (h) => `“${WORDS[h.word]}”`;
    r.judged = true;
    if (r.changed) return;
    if (r.countIn) {
      say(step === "say" ? `Say it: ${R.phrase}.` : `And in, on ${WORDS[0]}.`);
      return;
    }
    if (step === "say") {
      streak++;
      if (streak === GOAL) say("Eight rounds said. Now give the words to your hands.");
      return showRun();
    }
    const hits = r.hits.filter((h) => yours(h.part));
    const missed = hits.filter((h) => h.tap === null);
    const worst = hits
      .filter((h) => h.tap !== null)
      .sort((a, b) => Math.abs(b.tap) - Math.abs(a.tap))[0];

    // Early dif is the hand beating the voice to it, so it gets its own advice.
    const dif = hits.find((h) => WORDS[h.word] === "dif");
    const difEarly = dif && dif.tap !== null && dif.tap < -CLEAN;
    const leftOut = difRuns > 0 && difRuns % 3 === 0;
    if (difEarly) difRuns++;
    else if (dif && dif.tap !== null) difRuns = 0;

    if (!worst) {
      streak = 0;
      say(`Come in on ${WORDS[0]} when you’re ready.`);
    } else if (missed.length) {
      streak = 0;
      if (leftOut && missed.length === 1 && missed[0] === dif) say("That’s the gap. Now put dif back, just after your voice.");
      else say(missed.length > 2 ? `Keep going. Catch the next ${WORDS[0]}.` : `Missed ${word(missed[0])}.`);
    } else if (r.extra) {
      streak = 0;
      say("One tap too many in there.");
    } else if (difEarly) {
      streak = 0;
      say(
        difRuns % 3
          ? "Dif came early. Say it first, then let the hand land."
          : "Dif is early again. Next round, say it but don’t tap it."
      );
    } else if (Math.abs(worst.tap) > CLEAN) {
      streak = 0;
      say(`${sideOf(worst.part)} hand: ${word(worst)} came ${early(worst.tap)}.`);
    } else {
      streak++;
      if (streak >= GOAL && step === "hand") {
        say("Eight clean on this hand.");
      } else if (streak >= GOAL) {
        if (r.bpm > best) {
          best = r.bpm;
          store.set(own("best"), best);
          showBest();
        }
        say(bpm < FASTEST ? `Eight clean. Go up to ${bpm + STEP} when you’re ready.` : "Eight clean.");
      } else {
        say(
          Math.abs(worst.tap) > ON
            ? `Clean. ${word(worst)} was a touch ${early(worst.tap)}.`
            : "Clean, and right on it."
        );
      }
    }
    showRun();
  }

  /* What you see */

  const say = (text) => ($("#coach").textContent = text);
  const sideOf = (part) => ((part === "across") !== swapped ? "Right" : "Left");

  function flash(word) {
    const jump = calm.matches
      ? [{ opacity: 0.4 }, { opacity: 1 }]
      : [{ transform: "translateY(-14%)" }, { transform: "none" }];
    const swell = calm.matches ? jump : [{ transform: "scale(1.7)" }, { transform: "none" }];
    $(`[data-for="${rhythm}"] .word[data-word="${word}"]`).animate(jump, { duration: 260, easing: "ease-out" });
    $(`[data-for="${rhythm}"] .spot[data-word="${word}"]`).animate(swell, { duration: 320, easing: "ease-out" });
  }

  // Where the hand is on the circle, as a share of one trip round.
  const point = (turn) => $("#sweep").setAttribute("transform", `rotate(${turn * 360} 200 200)`);

  function mark(part, d) {
    const hand = $(`.hand[data-role="${part}"]`);
    const lane = hand.querySelector(".lane");
    const dot = document.createElement("i");
    dot.className = "mark";
    dot.style.left = 50 + (Math.max(-1, Math.min(1, d / LANE)) * 42) + "%";
    lane.append(dot);
    const dots = [...lane.querySelectorAll(".mark")];
    dots.slice(0, -4).forEach((el) => el.remove());
    dots.slice(-4).reverse().forEach((el, i) => (el.style.opacity = [1, 0.45, 0.28, 0.16][i]));
    hand.querySelector(".verdict").textContent = Math.abs(d) <= ON ? "On it" : d < 0 ? "Early" : "Late";
  }

  function clearLanes() {
    $$(".mark").forEach((el) => el.remove());
    $$(".verdict").forEach((el) => (el.textContent = ""));
  }

  function showRun() {
    const n = Math.min(streak, GOAL);
    const done = streak >= GOAL;
    $("#run-label").textContent =
      step === "say" ? "Rounds said out loud, up to eight" : "Clean rounds in a row, up to eight";
    $$("#dots i").forEach((dot, i) => dot.classList.toggle("on", i < n));
    $("#faster").classList.toggle("go", done && step === "play" && bpm < FASTEST);
    $("#next").hidden = !done || step === "play";
    $("#next").textContent =
      step === "say" ? "Give it to your hands" : muted.beat ? "Now the other hand" : "Put both hands together";
  }

  function showBest() {
    $("#best").textContent = best ? `Your fastest so far: ${best} beats a minute.` : "";
  }

  function showHands() {
    $$(".hand").forEach((hand) => {
      const part = (hand.dataset.side === "right") !== swapped ? "across" : "beat";
      hand.dataset.role = part;
      hand.dataset.part = R[part].name;
      hand.classList.toggle("muted", muted[part]);
      hand.classList.toggle("theirs", !yours(part));
      hand.querySelector(".mute").textContent = `${muted[part] ? "Unmute" : "Mute"} ${hand.dataset.side}`;
      hand.querySelector(".pad-part").textContent = yours(part) ? `the ${R[part].name}` : "the page plays it";
    });
    $("#how").innerHTML = howTo();
  }

  function howTo() {
    const word = (i) => `<b>${R.words[i]}</b>`;
    if (step === "say") return `Listen once, then say it with the page for eight rounds. ${R.tip}`;
    if (step === "hand") {
      const part = muted.beat ? "beat" : "across";
      const taps = R[part].words.map(word);
      const last = taps.pop();
      return `${sideOf(part)} hand is muted, so it’s yours: tap ${taps.join(", ")} and ${last}. The page plays the other. Say every word.`;
    }
    const quiet = muted.beat ? "The page is silent now. " : "Phone flat on the table, a hand on each pad. ";
    const order = R.words.slice(1).map((_, i) => {
      const side = sideOf(R.across.words.includes(i + 1) ? "across" : "beat");
      return `${i ? side.toLowerCase() : side} on ${word(i + 1)}`;
    });
    return `${quiet}Both on ${word(0)}. ${order.join(", ")}. Keep saying it.`;
  }

  /* Controls */

  async function start() {
    await wake();
    streak = 0;
    clearLanes();
    showRun();
    rounds = [makeRound(ctx.currentTime + 0.15, true)];
    playing = true;
    letter($("#start"), "Stop");
    clearInterval(timer);
    timer = setInterval(schedule, 25);
    schedule();
    requestAnimationFrame(draw);
    // On a phone, bring the circle and both pads into view together.
    if (step !== "say" && matchMedia("(max-width: 899px)").matches) {
      $(".picture").scrollIntoView({ block: "start", behavior: calm.matches ? "auto" : "smooth" });
    }
  }

  function stop() {
    playing = false;
    clearInterval(timer);
    point(REST);
    letter($("#start"), "Play");
  }

  function rest() {
    say(`Press play. ${R.clicks} clicks, then ${step === "say" ? "it starts" : `in on ${R.words[0]}`}.`);
  }

  function go(to) {
    stop();
    step = to;
    muted = { across: false, beat: to === "hand" };
    refresh();
    rest();
  }

  // Each rhythm starts from saying it, at the speed you left it.
  function choose(to) {
    stop();
    rounds = [];
    rhythm = to;
    R = RHYTHMS[to];
    bpm = store.get(own("bpm"), 60);
    best = store.get(own("best"), 0);
    document.body.dataset.rhythm = to;
    $$("[data-rhythm-go]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.rhythmGo === to));
    $(".picture").setAttribute("aria-label", R.picture);
    letter($("#bpm"), String(bpm));
    showBest();
    go("say");
  }

  function refresh() {
    streak = 0;
    difRuns = 0;
    rounds.forEach((r) => (r.changed = !r.countIn));
    document.body.dataset.step = step;
    $$("[data-go]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.go === step));
    clearLanes();
    showHands();
    showRun();
  }

  // Works mid-play: the round you're in doesn't count, the next one does.
  function mute(next) {
    muted = next;
    step = muted.across === muted.beat ? "play" : "hand";
    refresh();
    if (!playing) return rest();
    const whose = step === "play" ? "Both hands" : `${sideOf(muted.beat ? "beat" : "across")} hand is yours`;
    say(`${whose}, from the next ${R.words[0]}.`);
  }

  function setSpeed(to) {
    bpm = Math.min(FASTEST, Math.max(SLOWEST, to));
    store.set(own("bpm"), bpm);
    streak = 0;
    letter($("#bpm"), String(bpm));
    showRun();
    if (playing) say(`${bpm} in a moment. Stay with it.`);
  }

  $("#dots").innerHTML = "<i></i>".repeat(GOAL);
  $("#next").addEventListener("click", () => {
    if (step === "say") go("hand");
    else mute({ across: muted.beat, beat: false });
  });
  $$("[data-rhythm-go]").forEach((b) => b.addEventListener("click", () => choose(b.dataset.rhythmGo)));
  $("#start").addEventListener("click", () => {
    if (!playing) return start();
    stop();
    rest();
  });
  $("#slower").addEventListener("click", () => setSpeed(bpm - STEP));
  $("#faster").addEventListener("click", () => setSpeed(bpm + STEP));
  $("#swap").addEventListener("click", () => {
    swapped = !swapped;
    store.set("swapped", swapped);
    refresh();
  });
  $$("[data-go]").forEach((b) => b.addEventListener("click", () => go(b.dataset.go)));

  $("#calibrate").addEventListener("click", () => {
    if (recent.length < 8) {
      $("#calibrated").textContent = "Play a few more rounds first, then press it again.";
      return;
    }
    offset += [...recent].sort((a, b) => a - b)[recent.length >> 1];
    store.set("offset", offset);
    recent = [];
    $("#calibrated").textContent = "Set. Your usual timing now counts as on time.";
  });
  $("#uncalibrate").addEventListener("click", () => {
    offset = 0;
    recent = [];
    store.set("offset", 0);
    $("#calibrated").textContent = "Back to how it was.";
  });

  $$(".hand").forEach((hand) => {
    const pad = hand.querySelector(".pad");
    hand.querySelector(".mute").addEventListener("click", () => {
      const { role } = hand.dataset;
      mute({ ...muted, [role]: !muted[role] });
    });
    pad.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      tap(hand.dataset.side, e);
    });
    pad.addEventListener("contextmenu", (e) => e.preventDefault());
    pad.addEventListener("keydown", (e) => {
      if ((e.key === " " || e.key === "Enter") && !e.repeat) {
        e.preventDefault();
        tap(hand.dataset.side, e);
      }
    });
  });
  addEventListener("keydown", (e) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || step === "say") return;
    if (e.key.toLowerCase() === "f") tap("left", e);
    if (e.key.toLowerCase() === "j") tap("right", e);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && playing) {
      stop();
      rest();
    }
  });
  // #5v4 opens a rhythm, #hand a step, #5v4+hand both.
  const fromHash = () => {
    for (const to of location.hash.slice(1).split("+")) {
      if (RHYTHMS[to]) choose(to);
      if ($(`[data-go="${to}"]`)) go(to);
    }
  };
  addEventListener("hashchange", fromHash);

  letter($("#bpm"), String(bpm));
  showBest();
  go("say");
  fromHash();
})();
