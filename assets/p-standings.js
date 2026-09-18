import { Plot, ownerColor, ownerTag, loadJSON, responsive, base, fmt, sortableTable, viridis, throughWeek, playedScores } from "./app.js";

const d3 = globalThis.d3;

const POLL_MS = 5 * 60 * 1000;   // standings refresh hourly upstream; this is ample

const banner = document.getElementById("banner");

const note = (cls, html) =>
  `<div class="${cls}" style="margin-bottom:1.5rem">${html}</div>`;

/** Everything the page needs, or null if the updater hasn't produced it. */
async function load() {
  const [status, standings, sim, scores, odds, schedule] = await Promise.all([
    loadJSON("/data/status.json", { fresh: true }).catch(() => null),
    loadJSON("/data/standings.json", { fresh: true }).catch(() => null),
    loadJSON("/data/sim.json", { fresh: true }).catch(() => null),
    loadJSON("/data/scores.json", { fresh: true }).catch(() => null),
    loadJSON("/data/odds.json", { fresh: true }).catch(() => null),
    loadJSON("/data/schedule.json").catch(() => null),
  ]);
  return { status, standings, sim, scores, odds, schedule };
}

/* ESPN's `wins` already includes the median game -- a team can be 2-0 after a
   single week. Expected wins only ever reaches 1 per week, so comparing the two
   directly would be meaningless. Derive the head-to-head and median components
   separately from the week-level scores. */
function derive(scores) {
  if (!scores?.length) return new Map();

  const byWeek = d3.group(scores, (d) => d.scoringPeriodId);
  const acc = new Map();
  const bump = (abbrev, k, v = 1) => {
    const r = acc.get(abbrev) ?? { abbrev, h2h: 0, med: 0, xw: 0, weeks: 0, pts: [] };
    r[k] += v;
    acc.set(abbrev, r);
  };

  for (const [, week] of byWeek) {
    const median = d3.median(week, (d) => d.points);
    const byMatchup = d3.group(week, (d) => d.matchupId);
    for (const row of week) {
      const pair = byMatchup.get(row.matchupId) ?? [];
      const opp = pair.find((p) => p.teamId !== row.teamId);
      bump(row.abbrev, "h2h", opp && row.points > opp.points ? 1 : 0);
      bump(row.abbrev, "med", row.points > median ? 1 : 0);
      bump(row.abbrev, "xw", row.expectedWins);
      bump(row.abbrev, "weeks", 1);
      acc.get(row.abbrev).pts.push(row.points);
    }
  }
  return acc;
}

function render({ status, standings, sim, scores, odds: oddsHistory, schedule }) {
  if (!standings?.length) {
    banner.innerHTML = note("error",
      "No current-season data yet. The archive is still available under " +
      '<a href="/history/">History</a> and <a href="/records/">Records</a>.');
    return;
  }

  // staleness is worth surfacing: numbers that look live but aren't are worse
  // than numbers that admit they're old
  if (status?.status === "stale") {
    banner.innerHTML = note("error",
      `Upstream has been failing since ${status.staleSince ?? "a while ago"}. ` +
      "Showing the last good numbers.");
  } else if (status?.mode === "offseason") {
    banner.innerHTML = note("badge", "Offseason — final standings.");
  } else {
    banner.innerHTML = "";
  }

  if (status?.season) {
    document.getElementById("eyebrow").textContent = throughWeek(status, scores);
  }

  // cumulative columns: complete weeks only, never the one still on the field
  const extra = derive(playedScores(scores, status));
  const odds = new Map((sim ?? []).map((d) => [d.abbrev, d]));

  const rows = standings.map((s) => {
    const e = extra.get(s.abbrev);
    return {
      ...s,
      h2h: e?.h2h ?? null,
      med: e?.med ?? null,
      xw: e?.xw ?? null,
      luck: e ? e.h2h - e.xw : null,
      odds: odds.get(s.abbrev)?.playoffPct ?? null,
      streak: (s.streakType === "WIN" ? "W" : "L") + s.streakLength,
    };
  });

  const signed = (v) => v === null ? "—" :
    `<span style="color:${v > 0 ? "var(--pos)" : v < 0 ? "var(--neg)" : "inherit"}">` +
    `${v > 0 ? "+" : ""}${v.toFixed(1)}</span>`;

  sortableTable("#standings", {
    sort: "playoffSeed",
    desc: false,
    rows,
    columns: [
      { key: "playoffSeed", label: "#", num: true, asc: true, cell: (r) => r.playoffSeed },
      { key: "abbrev", label: "Manager", asc: true,
        cell: (r) => ownerTag(r.abbrev) },
      { key: "wins", label: "Record", num: true,
        help: "ESPN's record, which counts the median game as a second win each week",
        cell: (r) => fmt.rec(r.wins, r.losses, r.ties) },
      { key: "h2h", label: "H2H", num: true,
        help: "Head-to-head wins only",
        cell: (r) => r.h2h ?? "—" },
      { key: "med", label: "Med", num: true,
        help: "Weeks scoring above the league median",
        cell: (r) => r.med ?? "—" },
      { key: "xw", label: "xW", num: true,
        help: "Expected wins: weekly rank against the whole league",
        cell: (r) => r.xw === null ? "—" : r.xw.toFixed(1) },
      { key: "luck", label: "Luck", num: true,
        help: "Head-to-head wins minus expected wins",
        cell: (r) => signed(r.luck) },
      { key: "pointsFor", label: "PF", num: true, cell: (r) => fmt.pts(r.pointsFor) },
      { key: "pointsAgainst", label: "PA", num: true, cell: (r) => fmt.pts(r.pointsAgainst) },
      { key: "streakLength", label: "Streak", num: true,
        value: (r) => (r.streakType === "WIN" ? 1 : -1) * r.streakLength,
        cell: (r) => `<span style="color:${r.streakType === "WIN" ? "var(--pos)" : "var(--neg)"}">${r.streak}</span>` },
      { key: "odds", label: "Odds", num: true,
        help: "ESPN's simulated chance of making the playoffs",
        cell: (r) => r.odds === null ? "—" : fmt.pct(r.odds) },
    ],
  });

  /* ── playoff odds ─────────────────────────────────────────────────────── */

  if (sim?.length) {
    const ranked = [...sim].sort((a, b) => b.playoffPct - a.playoffPct);
    const CUT = 4;   // top four make the winners' bracket

    /* Odds are a probability, so the ramp is pinned to the full 0-1 domain
       rather than the season's observed spread. That keeps a given colour
       meaning the same thing in week 2 and week 12, at the cost of never
       using the ends of the ramp early on. */
    const oddsColor = viridis([0, 1]);

    responsive("#odds", (width, t) => {
      const narrow = width < 520;
      const ml = narrow ? 52 : 44, mr = 16, mt = 18, mb = narrow ? 34 : 42;
      const rowH = 30;
      const height = narrow ? rowH * ranked.length + mt + mb : 320;

      const pct = { tickFormat: "%", grid: true, domain: [0, 1], label: null };
      const cat = { label: null, domain: ranked.map((d) => d.abbrev), tickSize: 0,
                    padding: narrow ? 0.34 : 0.3 };

      const svg = Plot.plot({
        ...base(),
        width,
        height,
        marginLeft: ml, marginRight: mr, marginTop: mt, marginBottom: mb,
        ...(narrow ? { x: pct, y: cat } : { y: pct, x: cat }),
        marks: [
          narrow
            // A hairline edge so a near-zero bar is still a visible shape:
            // the bottom of the viridis ramp sits at ~1.75:1 against this
            // background, which is too faint to read as a bar on its own.
            // (The ggplot original used color = "black" for the same reason.)
            ? Plot.barX(ranked, { x: "playoffPct", y: "abbrev",
                fill: (d) => oddsColor(d.playoffPct), rx: 2,
                stroke: t.border, strokeWidth: 1 })
            : Plot.barY(ranked, { x: "abbrev", y: "playoffPct",
                fill: (d) => oddsColor(d.playoffPct), rx: 2,
                stroke: t.border, strokeWidth: 1 }),

          Plot.text(ranked, narrow
            ? { x: "playoffPct", y: "abbrev", text: (d) => fmt.pct(d.playoffPct),
                textAnchor: "start", dx: 5, fill: t.muted, fontSize: 10 }
            : { x: "abbrev", y: "playoffPct", text: (d) => fmt.pct(d.playoffPct),
                textAnchor: "middle", dy: -7, fill: t.muted, fontSize: 10 }),

          narrow ? Plot.ruleX([0], { stroke: t.border }) : Plot.ruleY([0], { stroke: t.border }),
        ],
      });

      /* The playoff cut line.
         Plot silently ignores `dx`, `insetLeft` and friends on rule marks, and a
         band scale's `apply()` returns the band's LEFT edge -- so a
         `Plot.ruleX([fourthTeam])` lands on the 4th bar itself, not in the gap
         after it. There is no native way to offset it, so the divider is drawn
         straight onto the returned SVG at the measured boundary: one bandwidth
         past the 4th band, plus half the inter-band gap. */
      const band = svg.scale(narrow ? "y" : "x");
      const at = band.apply(ranked[CUT - 1].abbrev)
               + band.bandwidth
               + (band.step - band.bandwidth) / 2;

      const NS = "http://www.w3.org/2000/svg";
      const cut = document.createElementNS(NS, "line");
      if (narrow) {
        cut.setAttribute("x1", ml); cut.setAttribute("x2", width - mr);
        cut.setAttribute("y1", at); cut.setAttribute("y2", at);
      } else {
        cut.setAttribute("x1", at); cut.setAttribute("x2", at);
        cut.setAttribute("y1", mt); cut.setAttribute("y2", height - mb);
      }
      cut.setAttribute("stroke", t.fg);
      cut.setAttribute("stroke-width", "1.5");
      cut.setAttribute("stroke-dasharray", "3,3");
      cut.setAttribute("opacity", "0.75");
      svg.append(cut);

      return svg;
    });
  }

  /* ── odds over time ───────────────────────────────────────────────────
     ESPN only serves its latest simulation, so this history is whatever the
     updater has recorded: a snapshot each time ESPN's odds changed, stamped
     with the last completed week (0 = preseason). The x axis is time, ticked
     at the moment each week completed; weeks still to come are spaced a week
     apart, so the axis spans the whole regular season from the start and the
     lines visibly fill in rather than rescaling. */

  // "-0400" is what R writes and Safari won't parse it; "-04:00" is ISO
  const when = (s) => new Date(s.replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
  const season = status?.season ?? d3.max(oddsHistory ?? [], (d) => d.seasonId);
  const trend = (oddsHistory ?? [])
    .filter((d) => d.seasonId === season)
    .map((d) => ({ ...d, t: when(d.taken) }));
  const trendEl = document.querySelector("#odds-trend");
  const trendCard = trendEl.closest(".card");
  trendCard.hidden = !trend.length;

  if (trend.length) {
    const WEEK = 7 * 24 * 3600 * 1000;
    const regWeeks = d3.max(schedule ?? [], (d) => d.matchupPeriodId) ?? 13;
    const lastT = d3.max(trend, (d) => d.t);
    const latest = trend.filter((d) => +d.t === +lastT);
    const snapshots = new Set(trend.map((d) => +d.t)).size;

    // tick each week where it was first seen complete, then project forward
    const firstSeen = d3.rollup(trend, (v) => d3.min(v, (d) => d.t), (d) => d.week);
    const lastWeek = d3.max(firstSeen.keys());
    const ticks = [...firstSeen].map(([week, t]) => ({ week, t }));
    for (let w = lastWeek + 1; w <= regWeeks; w++) {
      ticks.push({ week: w, t: new Date(+firstSeen.get(lastWeek) + (w - lastWeek) * WEEK) });
    }
    const tickAt = new Map(ticks.map((d) => [+d.t, d.week]));
    const domain = [d3.min(ticks, (d) => d.t), new Date(+d3.max(ticks, (d) => d.t) + WEEK / 4)];

    trendCard.querySelector(".odds-note")?.remove();
    if (firstSeen.size < 3) {
      trendCard.insertAdjacentHTML("afterbegin",
        `<p class="loading odds-note" style="margin:0 0 .5rem;padding:0">ESPN only publishes its latest odds, ` +
        `so this is recorded as the season goes &mdash; a new point each time ESPN reruns its ` +
        `simulation, starting ${d3.timeFormat("%B %-d")(d3.min(trend, (d) => d.t))}.</p>`);
    }

    const stamp = d3.timeFormat("%a %b %-d, %-I:%M %p");
    responsive("#odds-trend", (width, t) => {
      const height = Math.min(360, Math.max(260, width * 0.5));
      const mt = 14, mb = 36;

      /* End labels, pushed apart so ten teams bunched near 50% stay legible.
         Works in pixels, then maps back to the data domain for Plot. */
      const MIN_GAP = 12;
      const y = d3.scaleLinear([0, 1], [height - mb, mt]);
      const labels = [...latest].sort((a, b) => b.playoffPct - a.playoffPct)
        .map((d) => ({ ...d, py: y(d.playoffPct) }));
      for (let i = 1; i < labels.length; i++) {
        labels[i].py = Math.max(labels[i].py, labels[i - 1].py + MIN_GAP);
      }
      // if that ran off the bottom, shift the whole stack back up
      const over = labels.length ? labels.at(-1).py - (height - mb) : 0;
      if (over > 0) labels.forEach((l) => { l.py -= over; });
      labels.forEach((l) => { l.ly = y.invert(l.py); });

      const narrow = width < 520;
      const svg = Plot.plot({
        ...base(),
        width,
        height,
        marginTop: mt, marginBottom: mb, marginLeft: 44, marginRight: 52,
        x: { type: "time", domain, label: "After week →", labelAnchor: "right", grid: true,
             ticks: ticks.filter((d) => !narrow || d.week % 2 === 0).map((d) => d.t),
             tickFormat: (t) => { const w = tickAt.get(+t); return w === 0 ? "Pre" : w; } },
        y: { domain: [0, 1], tickFormat: "%", grid: true, label: null },
        marks: [
          Plot.ruleY([0], { stroke: t.border }),
          // odds hold until ESPN reruns the sim, so each line steps rather than slopes
          Plot.line(trend, { x: "t", y: "playoffPct", z: "abbrev",
                             stroke: (d) => ownerColor(d.abbrev), strokeWidth: 2, curve: "step-after" }),
          // every snapshot while they're sparse; once they pile up, just the latest
          Plot.dot(snapshots <= 6 ? trend : latest, { x: "t", y: "playoffPct", r: 3,
                            fill: (d) => ownerColor(d.abbrev), stroke: t.surface, strokeWidth: 1 }),
          Plot.text(labels, { x: "t", y: "ly", text: "abbrev", textAnchor: "start", dx: 8,
                              fontSize: 10, fontWeight: 600, fill: (d) => ownerColor(d.abbrev) }),
          Plot.tip(trend, Plot.pointer({
            x: "t", y: "playoffPct",
            title: (d) => `${d.abbrev} · ${stamp(d.t)}\n${fmt.pct(d.playoffPct)} to make the playoffs`,
          })),
        ],
      });

      /* Ten crossing lines are unreadable as a whole, so whichever team the
         pointer is on is lifted and the rest dimmed. Plot re-emits the pointed
         datum as the SVG's value on every "input" event; each owner's colour is
         unique, so it identifies that team's line, dots and label. */
      const marks = svg.querySelectorAll(
        'g[aria-label="line"] path, g[aria-label="dot"] circle, g[aria-label="text"] text');
      svg.addEventListener("input", () => {
        const on = svg.value ? ownerColor(svg.value.abbrev) : null;
        for (const el of marks) {
          const c = el.getAttribute("stroke") ?? el.getAttribute("fill");
          el.style.opacity = !on || c === on ? "" : "0.15";
        }
      });
      return svg;
    });
  }

  /* ── luck ─────────────────────────────────────────────────────────────── */

  const lucky = rows.filter((r) => r.xw !== null);
  const weeks = scores?.length ? new Set(scores.map((d) => d.scoringPeriodId)).size : 0;
  const luckNote = document.querySelector("#luck").closest(".card");
  if (lucky.length && weeks < 4) {
    // with one or two weeks played every point sits on an integer, which looks
    // like a broken chart rather than a thin one -- say so
    luckNote.insertAdjacentHTML("afterbegin",
      `<p class="loading" style="margin:0 0 .5rem">Only ${weeks} week${weeks === 1 ? "" : "s"} played &mdash; this separates out as the season goes on.</p>`);
  }
  if (lucky.length) {
    const max = Math.ceil(d3.max(lucky, (r) => Math.max(r.h2h, r.xw))) + 0.4;
    responsive("#luck", (width, t) => Plot.plot({
      ...base(),
      width,
      height: Math.min(width, 420),
      marginLeft: 46,
      x: { label: "Expected wins →", domain: [-0.3, max], grid: true },
      // head-to-head wins are whole numbers; decimal ticks imply a precision
      // that doesn't exist
      y: { label: "↑ Head-to-head wins", domain: [-0.3, max], grid: true,
           ticks: d3.range(0, Math.ceil(max) + 1) },
      aspectRatio: null,
      marks: [
        // equal line: on it, your record matches your scoring
        Plot.link([{}], { x1: -0.3, y1: -0.3, x2: max, y2: max,
                          stroke: t.dim, strokeDasharray: "4,4" }),
        Plot.dot(lucky, { x: "xw", y: "h2h", r: 6,
                          fill: (d) => ownerColor(d.abbrev), stroke: t.surface, strokeWidth: 1.5 }),
        Plot.text(lucky, { x: "xw", y: "h2h", text: "abbrev",
                           dy: -12, fontSize: 10, fontWeight: 600, fill: t.fg,
                           stroke: t.surface, strokeWidth: 3, paintOrder: "stroke" }),
      ],
    }));
  }
}

let current = await load();
render(current);

setInterval(async () => {
  try { render(await load()); } catch (e) { console.error(e); }
}, POLL_MS);
