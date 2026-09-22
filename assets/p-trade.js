/* Trade machine.

   The one page whose numbers aren't in /data/. A trade depends on which
   players someone picks, so it can't be precomputed on the updater's schedule;
   it is scored on request by the gaa-trade container, which runs
   fflr::evaluate_trade() and nothing else (updater/trade.R).

   The rosters come from that same service rather than from a file in /data/,
   so the players offered here are exactly the ones evaluate_trade() will find.
   A roster written an hour ago would offer a player dropped since, and the
   evaluation would come back a 422.

   The whole selection lives in the query string, so a trade is a link:
   /trade/?team=KIER&with=BILL&give=4427366&receive=4685382&span=next4&base=2

   Two settings ride along with it. `span` picks the weeks: this one, the next
   four, the rest of the regular season, or hindsight (actual points for the
   weeks already played, rosters as they stood). `base` is the waiver
   baseline -- fflr lets every lineup, before and after, also start the nth
   best available player at each position, so a trade is valued above the
   waiver wire rather than above an empty slot. Before it existed (fixed
   2026-09-22) a lone QB's bye week scored 0 and whoever filled it looked
   like they'd won the trade. 0 turns it off. */

import { Plot, ownerColor, ownerTag, responsive, base, fmt,
         segmented, fail, parseStamp } from "./app.js";

const d3 = globalThis.d3;
const API = "/api/trade";
const MAX_SIDE = 8;                        // the server refuses more
const POS_ORDER = ["QB", "RB", "WR", "TE", "D/ST", "K"];
const INJURY = { Q: "Q", D: "D", O: "OUT", I: "IR", S: "SUSP" };
const ME_KEY = "gaa.trade.team";

const el = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const signed = (n) => d3.format("+.1f")(Math.abs(n) < 0.05 ? 0 : n);
const tone = (n) => (n > 0.05 ? "pos" : n < -0.05 ? "neg" : "");

const S = {
  league: null,        // the rosters payload: season, week, restThrough, deadline, players
  teams: [],
  byId: new Map(),
  give: { team: null, ids: new Set() },      // "give" is you; "receive" is them
  receive: { team: null, ids: new Set() },
  span: "rest",
  baseline: "1",       // waiver stand-in rank as a string, the segmented control's currency
  result: null,        // the last evaluation, and the selection it was for
  resultKey: null,
  pending: null,       // AbortController for the evaluation in flight
  chart: null,
};

/* ── selection ───────────────────────────────────────────────────────────── */

const other = (side) => (side === "give" ? "receive" : "give");
const ready = () => S.give.ids.size > 0 && S.receive.ids.size > 0;
/* Hindsight is scored on rosters alone: with actual points, "the best
   available player" is whoever happened to boom, which is perfect foresight
   and wipes out every trade (tried 2026-09-22 -- nine stand-ins per team in
   two weeks, every delta 0). trade.R enforces the same; this just shows it.
   The choice made is kept, and comes back when another span is picked. */
const baselineNow = () => (S.span === "played" ? "0" : S.baseline);

const selectionKey = () => [S.give.team, S.receive.team, S.span, baselineNow(),
  [...S.give.ids].sort().join(","), [...S.receive.ids].sort().join(",")].join("|");

const roster = (team) => S.league.players
  .filter((p) => p.abbrev === team)
  .sort((a, b) =>
    (a.lineupSlot === "IR") - (b.lineupSlot === "IR") ||
    POS_ORDER.indexOf(a.position) - POS_ORDER.indexOf(b.position) ||
    (b.projectedScore ?? -1) - (a.projectedScore ?? -1));

// "Dolphins D/ST" already reads as a name; everyone else goes by last name
const shortName = (p) => (p.position === "D/ST" ? `${p.firstName} D/ST` : p.lastName);

function setTeam(side, team) {
  if (S[side].team === team) return;
  S[side].team = team;
  S[side].ids.clear();
  if (S[other(side)].team === team) {
    S[other(side)].team = null;
    S[other(side)].ids.clear();
  }
  if (side === "give") try { localStorage.setItem(ME_KEY, team); } catch { /* private window */ }
  drawAll();
}

function toggle(side, id, on) {
  const ids = S[side].ids;
  if (on && ids.size >= MAX_SIDE) return false;
  on ? ids.add(id) : ids.delete(id);
  return true;
}

/* ── the query string ────────────────────────────────────────────────────── */

function syncURL() {
  const q = new URLSearchParams();
  if (S.give.team) q.set("team", S.give.team);
  if (S.receive.team) q.set("with", S.receive.team);
  if (S.give.ids.size) q.set("give", [...S.give.ids].join(","));
  if (S.receive.ids.size) q.set("receive", [...S.receive.ids].join(","));
  if (S.span !== "rest") q.set("span", S.span);
  if (S.baseline !== "1") q.set("base", S.baseline);
  const s = q.toString();
  history.replaceState(null, "", location.pathname + (s ? `?${s}` : ""));
}

/** Rebuild a selection from a shared link, keeping only what is still true:
 *  a player traded or dropped since the link was made is quietly left out
 *  rather than sent to ESPN to fail. */
function restore() {
  const q = new URLSearchParams(location.search);
  let me = q.get("team");
  if (!me) try { me = localStorage.getItem(ME_KEY); } catch { /* no storage */ }
  const them = q.get("with");
  if (S.teams.includes(me)) S.give.team = me;
  if (S.teams.includes(them) && them !== S.give.team) S.receive.team = them;
  for (const side of ["give", "receive"]) {
    for (const id of (q.get(side) ?? "").split(",").map(Number)) {
      if (S.byId.get(id)?.abbrev === S[side].team && S[side].ids.size < MAX_SIDE) S[side].ids.add(id);
    }
  }
  // an unknown value, or one this week doesn't offer, is dropped in init()
  if (q.get("span")) S.span = q.get("span");
  if (["0", "1", "2", "3"].includes(q.get("base"))) S.baseline = q.get("base");
}

/* ── drawing the picker ──────────────────────────────────────────────────── */

function drawPicker(side) {
  const taken = S[other(side)].team;
  el(`team-${side}`).innerHTML = S.teams.map((a) =>
    `<button type="button" role="radio" class="owner" data-team="${a}" style="--owner:${ownerColor(a)}"` +
    ` aria-checked="${S[side].team === a}"${side === "receive" && a === taken ? " disabled" : ""}>${a}</button>`,
  ).join("");
}

function drawRoster(side) {
  const box = el(`roster-${side}`);
  const team = S[side].team;
  if (!team) {
    box.innerHTML = `<p class="loading">${side === "give" ? "Pick your team." : "Pick a team to trade with."}</p>`;
    return;
  }
  box.style.setProperty("--owner", ownerColor(team));
  box.innerHTML =
    `<div class="roster-head"><span></span><span>Pos</span><span>Player</span><span class="num">Wk ${S.league.week}</span></div>` +
    roster(team).map((p) => {
      const inj = p.injuryStatus && p.injuryStatus !== "A"
        ? `<span class="pl-inj">${INJURY[p.injuryStatus] ?? esc(p.injuryStatus)}</span>` : "";
      return `<label class="pl${p.lineupSlot === "IR" ? " ir" : ""}">` +
        `<input type="checkbox" value="${p.playerId}"${S[side].ids.has(p.playerId) ? " checked" : ""}>` +
        `<span class="pl-pos">${esc(p.position)}</span>` +
        `<span class="pl-name">${esc(p.firstName)} ${esc(p.lastName)}` +
        `<span class="pl-meta">${esc(p.proTeam)}</span>${inj}</span>` +
        `<span class="pl-proj num">${p.projectedScore == null ? "—" : fmt.pts(p.projectedScore)}</span>` +
        `</label>`;
    }).join("");
}

function drawSummary() {
  const side = (s) => {
    const names = [...S[s].ids].map((id) => esc(shortName(S.byId.get(id))));
    return `${ownerTag(S[s].team)} sends ${names.length ? `<b>${names.join(", ")}</b>` : '<span class="dim">nobody yet</span>'}`;
  };
  el("summary").innerHTML = S.give.team && S.receive.team
    ? `${side("give")}<span class="swap" aria-hidden="true">⇄</span>${side("receive")}`
    : "Pick two teams, then the players going each way.";

  const go = el("go");
  if (!S.pending) go.disabled = !ready();
  // A result for a different selection stays on screen, marked, rather than
  // vanishing under someone mid-comparison -- but it must not pass for this one.
  el("result").classList.toggle("stale", !!S.result && selectionKey() !== S.resultKey);
}

function drawAll() {
  drawPicker("give");
  drawPicker("receive");
  drawRoster("give");
  drawRoster("receive");
  drawSummary();
  syncURL();
}

/* ── evaluating ──────────────────────────────────────────────────────────── */

/** The weeks each span covers, the same way trade.R's span_weeks() resolves
 *  them -- the page only labels them; the server decides. */
function spanWeeks(span, L = S.league) {
  const { week, restThrough: end } = L;
  if (span === "played") return [1, week - 1];
  if (span === "next4") return [week, Math.max(week, Math.min(week + 3, end))];
  if (span === "rest") return [week, Math.max(week, end)];
  return [week, week];
}
const spanLabel = (span) => {
  const [a, b] = spanWeeks(span);
  return a === b ? `week ${a}` : `weeks ${a}–${b}`;
};

const BASELINES = [
  { value: "0", label: "None", help: "Score only the players on each roster; an empty slot counts as 0" },
  { value: "1", label: "Best", help: "Every lineup may also start the best available player at each position" },
  { value: "2", label: "2nd best", help: "The second-best available player: someone else may claim the best" },
  { value: "3", label: "3rd best", help: "A conservative waiver wire" },
];

/** One line under the settings saying what they add up to, in words. */
function settingsNote() {
  const b = Number(baselineNow());
  const weeks = S.span === "played"
    ? `Actual points for ${spanLabel("played")}, with each roster as it stood that week.`
    : `ESPN's projections for ${spanLabel(S.span)}.`;
  const base = S.span === "played"
    ? "Hindsight is rosters only: in hindsight the best available player is whoever happened to have a big week."
    : b === 0
    ? "Rosters only: a slot nobody can fill that week counts as 0."
    : `Any lineup can also start the ${["", "best", "second-best", "third-best"][b]} available player at each position, so a trade has to beat the waiver wire.`;
  el("settings-note").textContent = `${weeks} ${base}`;
}

/** Grey out the baseline in hindsight, rather than hide it, so the setting
 *  someone chose is still visibly there to come back to. */
function lockBaseline() {
  const locked = S.span === "played";
  el("baseline").querySelectorAll("button").forEach((b) => {
    b.disabled = locked;
    b.setAttribute("aria-pressed", String(b.dataset.value === baselineNow()));
  });
  el("baseline").title = locked ? "Hindsight is scored on rosters alone" : "";
}

function onSetting() {
  lockBaseline();
  settingsNote();
  drawSummary();
  syncURL();
}

async function evaluate() {
  if (!ready()) return;
  S.pending?.abort();
  const ctl = new AbortController();
  S.pending = ctl;
  const key = selectionKey();
  const q = new URLSearchParams({
    team: S.give.team,
    give: [...S.give.ids].join(","),
    receive: [...S.receive.ids].join(","),
    span: S.span,
    baseline: baselineNow(),
  });

  const go = el("go");
  go.disabled = true;
  go.textContent = "Scoring…";
  const box = el("result");
  box.hidden = false;
  box.classList.add("busy");
  // Measured on the Pi, 2026-09-22: a single week is about a second; the rest
  // of the season with the waiver pool is closer to twenty. Say so, rather than
  // leave a spinner that looks hung.
  const [a, b] = spanWeeks(S.span);
  el("verdict").innerHTML = `<span class="loading">Scoring ${spanLabel(S.span)}…` +
    `${b - a >= 4 ? " this can take a quarter of a minute." : ""}</span>`;

  try {
    const res = await fetch(`${API}/evaluate?${q}`, { signal: ctl.signal });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const hint = S.span === "played"
        ? "Hindsight can only score players who were on the same roster in every week already played."
        : "The rosters may have changed since this page loaded — reload and pick again.";
      throw new Error(res.status === 422
        ? `${body.error ?? "ESPN refused the trade"}. ${hint}`
        : body.error ?? `The trade server answered HTTP ${res.status}.`);
    }
    S.result = body;
    S.resultKey = key;
    drawResult();
  } catch (err) {
    if (err.name === "AbortError") return;
    S.result = null;
    S.resultKey = null;
    el("verdict").textContent = "";
    el("tiles").innerHTML = "";
    el("weekly-card").hidden = true;
    el("detail").innerHTML = "";
    fail(el("warn"), err);
  } finally {
    if (S.pending === ctl) {
      S.pending = null;
      box.classList.remove("busy");
      go.textContent = "Evaluate";
      drawSummary();
    }
  }
}

/* ── the result ──────────────────────────────────────────────────────────── */

function totals(rows, team) {
  const r = rows.filter((d) => d.abbrev === team);
  return {
    abbrev: team,
    weeks: r.length,
    before: d3.sum(r, (d) => d.scoreBefore),
    after: d3.sum(r, (d) => d.scoreAfter),
    delta: d3.sum(r, (d) => d.delta),
    better: r.filter((d) => d.delta > 0.05).length,
    worse: r.filter((d) => d.delta < -0.05).length,
    // waiver stand-ins started, summed over the weeks: the number that says
    // how much of a team's lineup the baseline is propping up, before and after
    waiverBefore: d3.sum(r, (d) => standins(d.replacementsBefore).length),
    waiverAfter: d3.sum(r, (d) => standins(d.replacementsAfter).length),
    // the same bench player is usually the cut every week; list each once
    dropped: [...new Set(r.flatMap((d) => d.dropped ? d.dropped.split(", ") : []))],
  };
}

/** evaluate_trade() lists stand-ins as "Name (replacement), ...". */
const STANDIN = " (replacement)";
const standins = (s) => (s ? s.split(", ").filter((n) => n.endsWith(STANDIN)) : []);

/** Hindsight gets the past conditional: it's a trade that wasn't made. */
function verdict(sides, past) {
  const [a, b] = sides;
  const [gets, wins, both] = past
    ? ["would have got", "would have won", "Both teams would have got"]
    : ["gets", "wins", "Both teams get"];
  if (!b) return `${ownerTag(a.abbrev)} ${gets} ${a.delta >= 0 ? "better" : "worse"}`;
  // Not zero-sum: each side's best lineup is rebuilt around what it has left,
  // so a trade can help both teams, or neither.
  const wash = (s) => Math.abs(s.delta) < 0.5 * s.weeks;
  if (wash(a) && wash(b)) return past ? "It would have been a wash" : "A wash";
  if (a.delta > 0 && b.delta > 0) return `${both} better`;
  if (a.delta < 0 && b.delta < 0) return `${both} worse`;
  const win = a.delta > b.delta ? a : b;
  return `${ownerTag(win.abbrev)} ${wins} this trade`;
}

function drawResult() {
  const R = S.result;
  const span = spanLabel(R.span);
  const teams = [R.team, R.partner].filter(Boolean);
  const sides = teams.map((t) => totals(R.rows, t));
  const multi = sides[0].weeks > 1;

  el("verdict").innerHTML = verdict(sides, R.actual);

  el("warn").innerHTML = [
    ...R.warnings.map((w) => `<p><span class="badge warn">ESPN</span> ${esc(w[0].toUpperCase() + w.slice(1))}.</p>`),
    ...sides.filter((s) => s.dropped.length).map((s) =>
      `<p>${ownerTag(s.abbrev)} ends up over the roster limit and would have to cut ` +
      `<b>${s.dropped.map(esc).join(", ")}</b>, the lowest-projected bench player${s.dropped.length > 1 ? "s" : ""} ` +
      `— it doesn't change the score, since they wouldn't start.</p>`),
  ].join("");
  el("warn").className = "trade-notes";

  const kind = R.actual ? "actual" : "projected";
  el("tiles").innerHTML = sides.map((s) => {
    const n = multi
      ? `${fmt.pts(s.before / s.weeks)} → ${fmt.pts(s.after / s.weeks)} a week · better in ${s.better} of ${s.weeks}`
      : `${fmt.pts(s.before)} → ${fmt.pts(s.after)} ${kind}`;
    // Only worth a line when the baseline is on and it did something: a team
    // leaning on the waiver wire before and not after is what a trade that
    // fills a hole looks like, and the count says so in plain numbers.
    const waiver = R.baseline > 0 && (s.waiverBefore || s.waiverAfter)
      ? `<div class="n waiver">waiver starts ${s.waiverBefore} → ${s.waiverAfter}</div>` : "";
    return `<div class="tile trade-tile" style="--owner:${ownerColor(s.abbrev)}">` +
      `<div class="k">${ownerTag(s.abbrev)} · ${span}${R.actual ? " · actual" : ""}</div>` +
      `<div class="v ${tone(s.delta)}">${signed(s.delta)}</div>` +
      `<div class="n">${n}</div>${waiver}</div>`;
  }).join("");

  el("weekly-card").hidden = !multi;
  if (multi) S.chart ? S.chart.redraw() : (S.chart = responsive(el("weekly"), drawWeekly));

  drawDetail(R, teams);
  el("method").innerHTML = methodNote(R);

  drawSummary();
}

/** One row per week, the two teams side by side under a header row of owner
 *  chips, so a week reads across: what the trade did to each lineup at once.
 *  A plain table rather than sortableTable(), which rebuilds its whole <thead>
 *  on every sort and so can't carry the group row -- and week order is the
 *  one worth reading this in. evaluate_trade()'s `byes` is left out: it was
 *  a mostly empty column costing the width the lineups need. */
function drawDetail(R, teams) {
  const byWeek = d3.group(R.rows, (d) => d.scoringPeriodId, (d) => d.abbrev);
  const weeks = [...byWeek.keys()].sort((a, b) => a - b);
  // a stand-in keeps its name but loses fflr's suffix for a quieter tag
  const names = (s) => (s ?? "").split(", ").map((n) => n.endsWith(STANDIN)
    ? `<span class="standin" title="Replacement-level stand-in from the waiver wire">${esc(n.slice(0, -STANDIN.length))}<em>waiver</em></span>`
    : esc(n)).join(", ");

  const lineup = (d) => {
    if (!d?.startersIn && !d?.startersOut) return '<span class="dim">no change</span>';
    return (d.startersIn ? `<span class="in">+ ${names(d.startersIn)}</span>` : "") +
      (d.startersOut ? `<span class="out">− ${names(d.startersOut)}</span>` : "");
  };
  const side = (d) => d
    ? `<td class="num grp">${fmt.pts(d.scoreBefore)}</td>` +
      `<td class="num">${fmt.pts(d.scoreAfter)}</td>` +
      `<td class="num"><span class="${tone(d.delta)}">${signed(d.delta)}</span></td>` +
      `<td class="txt lineup">${lineup(d)}</td>`
    : '<td class="grp" colspan="4"></td>';

  el("detail").innerHTML =
    "<thead>" +
      `<tr class="grp-head"><th></th>${teams.map((t) =>
        `<th class="grp txt" colspan="4">${ownerTag(t)}</th>`).join("")}</tr>` +
      `<tr><th>Wk</th>${teams.map(() =>
        '<th class="grp">Before</th><th>After</th><th>Δ</th><th class="txt">Lineup</th>').join("")}</tr>` +
    "</thead><tbody>" +
    weeks.map((w) => {
      const wk = byWeek.get(w);
      return `<tr><td class="num">${w}</td>${teams.map((t) => side(wk.get(t)?.[0])).join("")}</tr>`;
    }).join("") +
    "</tbody>";
}

/** The fine print, for the settings this result was actually scored with --
 *  which needn't be the ones on screen, if they've been changed since. */
function methodNote(R) {
  const b = R.baseline;
  const points = R.actual
    ? "the points each player actually scored, with each roster as it stood that week"
    : "ESPN&rsquo;s own weekly projections";
  const base = b > 0
    ? ` Every lineup, before and after, may also start one stand-in per position: the ${["", "best", "second-best", "third-best"][b]} ` +
      "available player that week, from today&rsquo;s most-rostered free agents and waivers " +
      "(marked <em class=\"standin-key\">waiver</em> in the table). A stand-in is on both sides of the comparison, " +
      "so it only matters where a roster would otherwise start someone worse &mdash; a lone QB on bye, a hurt kicker. " +
      "Today&rsquo;s waiver wire is a guess at later weeks&rsquo;, not a forecast, and the roster spot a pickup costs is ignored."
    : " Only rostered players count, so a slot nobody on the roster can fill that week scores 0.";
  const caveat = R.actual
    ? " Hindsight flatters the waiver baseline: it picks whichever free agent happened to score best."
    : " Projections weeks out are rougher than this week&rsquo;s.";
  return `Scored by <a href="https://github.com/k5cents/fflr">fflr</a>&rsquo;s <code>evaluate_trade()</code>: ` +
    `for each week, both teams&rsquo; best legal starting lineup under this league&rsquo;s roster settings, from ${points}, ` +
    `with and without the trade. Points, not wins.${base}${caveat}`;
}

/** Each side's change in projected starting points, week by week. Bars rather
 *  than lines: the weeks are separate lineups, not a trend, and a bye week is
 *  one bar standing apart from its neighbours, which a line would smooth over. */
function drawWeekly(width, t) {
  const R = S.result;
  const teams = [R.team, R.partner].filter(Boolean);
  return Plot.plot({
    ...base(),
    width,
    height: 260,
    marginLeft: 44,
    marginBottom: 36,
    fx: { label: "Week", axis: "bottom", padding: 0.18 },
    x: { domain: teams, axis: null, paddingInner: 0.08 },
    y: { label: `Δ ${R.actual ? "actual" : "projected"} pts`, grid: true, tickFormat: (d) => (d ? d3.format("+")(d) : "0") },
    color: { domain: teams, range: teams.map(ownerColor), legend: true },
    marks: [
      Plot.ruleY([0], { stroke: t.muted }),
      Plot.barY(R.rows, {
        fx: "scoringPeriodId", x: "abbrev", y: "delta", fill: "abbrev",
        channels: { Before: "scoreBefore", After: "scoreAfter" },
        tip: { format: { fx: true, x: true, fill: false, y: "+.1f", Before: ".1f", After: ".1f" } },
      }),
    ],
  });
}

/* ── start ───────────────────────────────────────────────────────────────── */

function eyebrow(L) {
  const bits = [L.season, `week ${L.week}`];
  const deadline = parseStamp(L.deadline);
  if (deadline) {
    const day = deadline.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    bits.push(deadline < new Date() ? `trade deadline passed ${day}` : `trade deadline ${day}`);
  }
  el("eyebrow").textContent = bits.join(" · ");
}

async function init() {
  try {
    const res = await fetch(`${API}/rosters`);
    if (!res.ok) throw new Error(`The trade server isn't answering right now (HTTP ${res.status}).`);
    S.league = await res.json();
  } catch (err) {
    fail(el("roster-give"), err.name === "TypeError"
      ? new Error("The trade server isn't answering right now.") : err);
    return;
  }

  const L = S.league;
  S.teams = [...new Set(L.players.map((p) => p.abbrev))].sort();
  S.byId = new Map(L.players.map((p) => [p.playerId, p]));
  eyebrow(L);
  restore();

  // Only the spans that mean something this week: "next 4" is dropped when
  // it would be the same weeks as "rest", and hindsight before week 2.
  const spans = [{ value: "week", label: `Week ${L.week}`, help: "This week's projections" }];
  if (L.restThrough > L.week + 3) {
    spans.push({ value: "next4", label: "Next 4", help: `Weeks ${L.week}–${L.week + 3}` });
  }
  if (L.restThrough > L.week) {
    spans.push({ value: "rest", label: "Rest of season", help: `Weeks ${L.week}–${L.restThrough}, each scored separately` });
  }
  if (L.week > 1) {
    spans.push({ value: "played", label: "Hindsight",
                 help: `Actual points, ${spanLabel("played")}, as if the trade had been made before them` });
  }
  if (!spans.some((s) => s.value === S.span)) S.span = spans.some((s) => s.value === "rest") ? "rest" : "week";
  segmented(el("span"), spans, (v) => { S.span = v; onSetting(); }, S.span);
  segmented(el("baseline"), BASELINES, (v) => { S.baseline = v; onSetting(); }, S.baseline);
  lockBaseline();
  settingsNote();

  for (const side of ["give", "receive"]) {
    el(`team-${side}`).addEventListener("click", (e) => {
      const b = e.target.closest("button[data-team]");
      if (b && !b.disabled) setTeam(side, b.dataset.team);
    });
    el(`roster-${side}`).addEventListener("change", (e) => {
      const box = e.target.closest("input[type=checkbox]");
      if (!box) return;
      if (!toggle(side, Number(box.value), box.checked)) box.checked = false;
      drawSummary();
      syncURL();
    });
  }
  el("go").addEventListener("click", evaluate);

  drawAll();
  // a shared link arrives complete; score it rather than make them press go
  if (ready()) evaluate();
}

init();
