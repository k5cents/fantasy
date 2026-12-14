/* One matchup, live: /matchup/KIER/ is whoever KIER plays this week.

   Built per manager rather than per pair (2026-12-04): a pair's page would be
   dead forty weeks in forty-five, and "my matchup" wants to be one bookmark
   that is right every Sunday. The named manager is always the left-hand side
   and the upper bar, so the page reads the same way all season.

   The current week comes from the same files /live/ reads -- live.json,
   players.json, and now games.json -- and is simulated with the same draws
   (sim.js), kept player by player for the two rosters here. Everything about
   HOW the week got where it is comes from /data/log/, the updater's
   append-on-change record, which Caddy already serves and nothing read until
   now. `?week=12` rebuilds a settled week from the log alone, which goes back
   to week 4 of 2026 and no further. Next week's number is there too, once its
   opponents are known: the best lineup each roster could field by ESPN's
   projections, from ahead.json, and labelled as that (see `nextWeek`).

   Like /live/, there is no build-time snapshot and the page repaints itself
   on the updater's cadence. */

import { Plot, ownerColor, ownerVar, loadJSON, loadHistory, loadPositions, responsive, base, fmt,
         seasonRecords, playedScores, parseStamp, rivalryHref, stampSynced, textOn,
         POSITIONS, posLabel, regularWeeks, isPlayoffWeek, periodOf, periodWeeks,
         bracketGames, roundBanked, thisWeek } from "./app.js?v=202612142217";
import { SEED, addAhead, cutOf, simulate } from "./sim.js?v=202612142217";

const d3 = globalThis.d3;
const el = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const ME = el("mu").dataset.owner;
const ASK = +new URLSearchParams(location.search).get("week") || null;
const POLL = { live: 60e3, rest: 5 * 60e3 };
const ML = 52;   // as /live/, so the hero's axis sits where that page's does

/* ESPN's order down a lineup card. */
const SLOT_ORDER = ["QB", "RB", "RB/WR", "WR", "WR/TE", "TE", "FLEX", "OP", "D/ST", "K", "BE"];
const slotRank = (s) => { const i = SLOT_ORDER.indexOf(s); return i < 0 ? 99 : i; };
const INJ = { QUESTIONABLE: "Q", DOUBTFUL: "D", OUT: "O", INJURY_RESERVE: "IR", SUSPENSION: "SUS" };

/* proTeamId -> abbreviation, a copy of PRO_TEAMS in updater/players.R. The
   current week doesn't need it -- players.json carries `nfl` -- but the log
   records ids alone, and a replayed week has nothing else to name a team by. */
const NFL = { 1: "ATL", 2: "BUF", 3: "CHI", 4: "CIN", 5: "CLE", 6: "DAL", 7: "DEN", 8: "DET",
  9: "GB", 10: "TEN", 11: "IND", 12: "KC", 13: "LV", 14: "LAR", 15: "MIA", 16: "MIN", 17: "NE",
  18: "NO", 19: "NYG", 20: "NYJ", 21: "PHI", 22: "ARI", 23: "PIT", 24: "LAC", 25: "SF",
  26: "SEA", 27: "TB", 28: "WSH", 29: "CAR", 30: "JAX", 33: "BAL", 34: "HOU" };

/* "Sun 1:00", in the reader's own zone -- ESPN's `detail` is always Eastern. */
const dayTime = (d) =>
  `${d.toLocaleDateString([], { weekday: "short" })} ` +
  d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]\.?M\.?/i, "");
const clockTime = (d) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/* "Amon-Ra St. Brown" -> "St. Brown"; a defence is its nickname. */
const last = (n) => (/ D\/ST$/.test(n) ? n.replace(/ D\/ST$/, "") : n.split(" ").slice(1).join(" ") || n);
const signed = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + fmt.pts(Math.abs(v));

const M = {};   // the matchup as last absorbed; every draw function reads it

/* ── the log ─────────────────────────────────────────────────────────────── */

async function csv(path) {
  try {
    // no-cache, not a cache-buster: Caddy sends an ETag, so an unchanged file
    // is a 304 and a minute's poll of four CSVs costs four headers
    const res = await fetch(path, { cache: "no-cache" });
    return res.ok ? d3.csvParse(await res.text()) : [];
  } catch { return []; }
}

async function loadLog(season, week) {
  const stem = `/data/log/${season}-w${String(week).padStart(2, "0")}`;
  const [players, games, teams, lines] = await Promise.all(
    ["players", "games", "teams", "lines"].map((k) => csv(`${stem}-${k}.csv`)));
  const t = (d) => +parseStamp(d.taken);
  const num = (v) => (v === "" || v == null ? null : +v);
  return {
    players: players.map((d) => ({ t: t(d), teamId: +d.teamId, playerId: +d.playerId,
      name: d.name, slot: d.slot, pos: d.pos, proTeam: +d.proTeam,
      proj: num(d.proj) ?? 0, actual: num(d.actual) })),
    games: games.map((d) => ({ t: t(d), gameId: d.gameId, teamA: +d.teamA, teamB: +d.teamB,
      state: d.state, period: +d.period, clock: +d.clock })),
    teams: teams.map((d) => ({ t: t(d), teamId: +d.teamId, matchupId: +d.matchupId,
      scored: num(d.totalPointsLive) ?? 0, proj: num(d.totalProjectedPointsLive) ?? 0,
      toPlay: num(d.toPlay) ?? 0, winProb: num(d.winProb) })),
    // from 2026-12-04; an older week simply has none
    lines: lines.map((d) => ({ t: t(d), teamId: +d.teamId, playerId: +d.playerId, line: d.line })),
  };
}

/* The share of a game still to play, as nfl_games() in the updater has it. */
const leftOf = (g) =>
  g.state === "pre" ? 1 : g.state === "post" ? 0
  : Math.max(0, Math.min(1, ((4 - Math.min(g.period, 4)) * 900 + (g.period > 4 ? 0 : g.clock)) / 3600));

/* A settled week, in the current week's shapes, from the last row of
   everything in its log. A player dropped mid-week keeps his last row -- the
   log records changes, and leaving is not one -- so a roster that churned can
   show a man too many. */
function fromLog(log, xw) {
  const tl = new Map(); for (const d of log.teams) tl.set(d.teamId, d);
  const gl = new Map(); for (const g of log.games) gl.set(g.gameId, g);
  const gameOf = new Map();
  for (const g of gl.values()) { gameOf.set(g.teamA, g); gameOf.set(g.teamB, g); }
  const pl = new Map(); for (const p of log.players) pl.set(`${p.teamId}|${p.playerId}`, p);
  const ln = new Map(); for (const l of log.lines) ln.set(`${l.teamId}|${l.playerId}`, l.line);

  const live = [...tl.values()].map((d) => ({
    abbrev: xw.get(d.teamId), teamId: d.teamId, matchupId: d.matchupId,
    totalPointsLive: d.scored, totalProjectedPointsLive: d.proj, toPlay: d.toPlay,
    winProb: d.winProb }));
  const players = [...pl.values()].map((p) => {
    const g = gameOf.get(p.proTeam);
    const opp = g ? (g.teamA === p.proTeam ? g.teamB : g.teamA) : null;
    return { ...p, abbrev: xw.get(p.teamId), gameId: g?.gameId ?? null, opp,
      state: g ? g.state : "bye", left: g ? leftOf(g) : 0,
      nfl: NFL[p.proTeam], vs: opp ? NFL[opp] : null,
      line: ln.get(`${p.teamId}|${p.playerId}`) ?? null };
  });
  return { live, players };
}

/* ── the week, replayed ──────────────────────────────────────────────────
   The log walked once, start to finish, keeping the two rosters as they stood
   at every moment something about them changed: a score, a lineup slot, a
   game clock one of their starters was under. Each frame is what the page
   would have shown then -- every starter's live projection, which is his
   points plus his pre-game projection times the share of his game left, the
   sum ESPN's own running projection is.

   Time is the awkward axis. A week is four days of nothing with eleven hours
   of football in it, so the x scale `u` runs on game windows only -- the
   kickoffs either roster has a starter in, merged where they overlap -- with
   a fixed gap between them. Anything between windows (a Saturday lineup swap)
   lands on the next kickoff, which is when it starts to matter.

   The same walk collects the scoring: every change in a starter's points. */
function timeline(log, ids) {
  const spans = new Map();
  for (const g of log.games) {
    const s = spans.get(g.gameId) ?? { gameId: g.gameId, teamA: g.teamA, teamB: g.teamB };
    if (g.state === "in") { s.start ??= g.t; s.lastIn = g.t; }
    /* A game is over when its clock stops, not when the log says "post": the
       updater is asleep by the end of a late game and writes the final at
       eight the next morning, which made week 12's Wednesday-night kickoff an
       eleven-hour window. The clock moves every pass, so the last "in" row is
       the whistle to within a minute. */
    if (g.state === "post" && s.start != null && s.end == null) s.end = Math.min(g.t, s.lastIn + 5 * 60e3);
    s.last = g.t;
    spans.set(g.gameId, s);
  }
  const gameOf = new Map();
  for (const s of spans.values()) { gameOf.set(s.teamA, s.gameId); gameOf.set(s.teamB, s.gameId); }

  /* Only the games these two rosters have a starter in (2026-12-04): a
     window of someone else's football is a flat stretch of chart, and week
     12's Wednesday and Friday games put two of them on the axis. */
  const theirs = new Set(log.players.filter((d) => ids.has(d.teamId) && d.slot !== "BE").map((d) => d.proTeam));
  const ours = (s) => theirs.has(s.teamA) || theirs.has(s.teamB);

  const windows = [];
  for (const s of [...spans.values()].filter((s) => s.start != null && ours(s)).sort((x, y) => x.start - y.start)) {
    const end = s.end ?? s.last;
    const w = windows[windows.length - 1];
    if (w && s.start <= w.end + 20 * 60e3) w.end = Math.max(w.end, end);
    else windows.push({ start: s.start, end });
  }
  const active = d3.sum(windows, (w) => w.end - w.start);
  const GAP = Math.max(12 * 60e3, 0.035 * active);
  let acc = 0;
  for (const w of windows) { w.u = acc; acc += w.end - w.start + GAP; w.label = dayTime(new Date(w.start)); }
  const uMax = Math.max(0, acc - GAP);
  const u = (t) => {
    for (const w of windows) {
      if (t <= w.start) return w.u;
      if (t <= w.end) return w.u + (t - w.start);
    }
    return uMax;
  };

  const pState = new Map(), gState = new Map(), tState = new Map(), prev = new Map();
  const frames = [], events = [];
  const mine = () => new Set([...pState.values()].filter((p) => p.slot !== "BE").map((p) => p.proTeam));

  const snap = (teamId) => {
    const ps = [...pState.values()].filter((p) => p.teamId === teamId && p.slot !== "BE").map((p) => {
      const gameId = gameOf.get(p.proTeam) ?? null;
      const gs = gameId && gState.get(gameId);
      const left = !gameId ? 0 : gs ? leftOf(gs) : 1;
      const got = p.actual ?? 0;
      return { ...p, gameId, left, got, live: got + p.proj * left };
    });
    return { ps, byId: new Map(ps.map((p) => [p.playerId, p])),
             scored: d3.sum(ps, (p) => p.got), proj: d3.sum(ps, (p) => p.live),
             espn: tState.get(teamId)?.winProb ?? null };
  };

  // three sorted streams, merged on time
  const P = log.players.filter((d) => ids.has(d.teamId));
  const T = log.teams.filter((d) => ids.has(d.teamId));
  const G = log.games;
  let ip = 0, ig = 0, it = 0;
  for (;;) {
    const t = Math.min(P[ip]?.t ?? Infinity, G[ig]?.t ?? Infinity, T[it]?.t ?? Infinity);
    if (t === Infinity) break;
    let dirty = false;
    for (; P[ip]?.t === t; ip++) {
      const d = P[ip], key = `${d.teamId}|${d.playerId}`;
      const was = prev.get(key);
      if (d.slot !== "BE" && d.actual != null && was !== undefined && (was ?? 0) !== d.actual) {
        events.push({ t, teamId: d.teamId, playerId: d.playerId, name: d.name, pos: d.pos,
                      delta: d.actual - (was ?? 0), total: d.actual });
      }
      prev.set(key, d.actual);
      pState.set(key, d); dirty = true;
    }
    for (; T[it]?.t === t; it++) { tState.set(T[it].teamId, T[it]); dirty = true; }
    const pros = mine();
    for (; G[ig]?.t === t; ig++) {
      gState.set(G[ig].gameId, G[ig]);
      if (pros.has(G[ig].teamA) || pros.has(G[ig].teamB)) dirty = true;
    }
    if (!dirty || !windows.length) continue;
    const f = { t, u: u(t) };
    for (const [id, abbrev] of ids) f[abbrev] = snap(id);
    // frames that land on the same instant of the scale -- everything before
    // the first kickoff, everything between windows -- keep only the last
    if (frames.length && frames[frames.length - 1].u === f.u) frames[frames.length - 1] = f;
    else frames.push(f);
  }

  const kick = new Map([...spans.values()].filter((s) => s.start != null).map((s) => [s.gameId, new Date(s.start)]));
  return { frames, windows, uMax, events, kick };
}

/* The scoring worth a line: one play's worth of points or a loss of them.
   ESPN posts a touchdown in pieces -- the yards, then the six -- so a
   player's changes inside two and a half minutes are one entry. */
function feedOf(tl, log, ids) {
  const merged = [];
  for (const e of tl.events) {
    const m = merged.findLast?.((x) => x.playerId === e.playerId && x.teamId === e.teamId);
    if (m && e.t - m.t < 150e3) { m.delta += e.delta; m.total = e.total; m.t = e.t; }
    else merged.push({ ...e });
  }
  const lines = d3.group(log.lines, (d) => `${d.teamId}|${d.playerId}`);
  return merged
    .filter((e) => e.delta >= 3.5 || e.delta <= -1.5)
    .map((e) => {
      const ls = lines.get(`${e.teamId}|${e.playerId}`) ?? [];
      const at = d3.bisector((d) => d.t).right(ls, e.t + 120e3) - 1;
      return { ...e, abbrev: ids.get(e.teamId), line: at >= 0 ? ls[at].line : null };
    })
    .reverse();
}

/* ── our win%, through the week ──────────────────────────────────────────
   ESPN's win probability is in the log because ESPN serves it. Ours never
   was: it is drawn in the browser and nothing wrote it down. But the log has
   everything the draw is made FROM, so the week is re-simulated at each
   point the score moved -- the two rosters only, a tenth of the usual draws,
   today's model applied to then's rosters. Cached by moment, since history
   doesn't change between polls. */
const replays = new Map();
const REPLAY_SIMS = 2000, REPLAY_MAX = 90;

function replay() {
  const { a, b, tl, model } = M;
  if (!b || !tl?.frames.length) return [];
  let picks = [], was = null;
  for (const f of tl.frames) {
    if (!was || f[a.abbrev].scored !== was[a.abbrev].scored || f[b.abbrev].scored !== was[b.abbrev].scored ||
        f[a.abbrev].proj !== was[a.abbrev].proj && tl.windows.some((w) => w.u === f.u)) picks.push(f);
    was = f;
  }
  const end = tl.frames[tl.frames.length - 1];
  if (picks.length > REPLAY_MAX) {
    const step = picks.length / REPLAY_MAX;
    picks = d3.range(REPLAY_MAX).map((i) => picks[Math.floor(i * step)]);
  }
  if (picks[picks.length - 1] !== end) picks.push(end);

  return picks.map((f) => {
    const key = `${M.week}|${a.abbrev}|${f.t}|${M.playoff?.ahead?.key ?? ""}`;
    if (!replays.has(key)) {
      const pair = [a, b];
      // a frame is this week's players; a playoff round adds its banked week,
      // or the one still to come as it looks now -- nothing logged what ESPN
      // projected for it at the time
      const rows = pair.map((s, i) => ({ abbrev: s.abbrev, opp: pair[1 - i].abbrev, matchupId: 0,
        scored: f[s.abbrev].scored + s.prior, remaining: f[s.abbrev].proj - f[s.abbrev].scored, toPlay: 1,
        aheadFins: s.aheadFins }));
      const players = pair.flatMap((s) => f[s.abbrev].ps.map((p) => ({ ...p, abbrev: s.abbrev })));
      replays.set(key, simulate(rows, players, model, { sims: REPLAY_SIMS, trust: true }).pWin[0]);
    }
    return { u: f.u, t: f.t, p: replays.get(key) };
  });
}

/* ── shaping ─────────────────────────────────────────────────────────────── */

/* live.json's rows, or the log's in the same shape, for simulate(). */
const weekRows = (live) => live.map((d, i) => {
  const scored = +d.totalPointsLive || 0;
  const proj = Math.max(+d.totalProjectedPointsLive || 0, scored);   // as /live/
  return { i, abbrev: d.abbrev, teamId: d.teamId, matchupId: d.matchupId, scored, proj,
    remaining: proj - scored, toPlay: +d.toPlay || 0,
    winProb: d.winProb == null ? null : +d.winProb, final: proj - scored < 0.01, prior: 0 };
});

/* Next week, if it can be shown: its games from schedule.json and its lineups
   from ahead.json. Null when either is missing. Only next week, because that
   is as far as the opponents go: ESPN pairs a playoff round when the one
   before it ends. */
function nextWeek({ status, schedule, ahead }) {
  const week = (status?.week ?? NaN) + 1;
  const games = (schedule ?? []).filter((d) => d.seasonId === status?.season &&
    d.matchupPeriodId === periodOf(status, week));
  const players = (ahead ?? []).filter((p) => p.seasonId === status?.season && p.week === week);
  const has = new Set(players.map((p) => p.abbrev));
  return games.length && games.every((g) => has.has(g.abbrev)) ? { week, games, players } : null;
}

/* Its rows. Nothing has been scored, so a roster is its projection -- except
   in a playoff round's second week, where the week in play comes first: what
   it has banked is `prior`, what it still has coming `priorLeft`, and its
   draws go in as `aheadFins` just as next week's do on the current page. Both
   pages therefore add the same two sets of draws and say the same win%. */
function nextRows({ games, players }, D) {
  const { status, model } = D, week = status.week;
  const mean = d3.rollup(players, (v) => d3.sum(v, (p) => +p.proj || 0), (p) => p.abbrev);
  const rows = games.map((g, i) => ({ i, abbrev: g.abbrev, teamId: g.teamId, matchupId: g.matchupId,
    scored: 0, proj: mean.get(g.abbrev), remaining: mean.get(g.abbrev), toPlay: 9,
    winProb: null, final: false, prior: 0, priorLeft: 0 }));
  if (!isPlayoffWeek(status, week) || periodOf(status, week) !== periodOf(status, week + 1)) return rows;
  if (!Array.isArray(D.live) || !D.live.length) return null;   // half a round is not a score
  const now = weekRows(D.live), prior = roundBanked(status, D.scores, week);
  const ps = thisWeek(now, D.players, week, prior).players;
  const sim = simulate(now, ps, model, { fins: d3.range(now.length) });
  for (const d of rows) {
    const i = now.findIndex((x) => x.abbrev === d.abbrev);
    if (i < 0) return null;
    d.prior = d.scored = prior(d.abbrev) + now[i].scored;
    d.priorLeft = now[i].remaining;
    d.proj += d.prior + d.priorLeft;
    d.aheadFins = [sim.fins.get(i).map((x) => x - now[i].scored)];
  }
  return rows;
}

function absorb(D) {
  const { status, week, cur, log, model } = D;
  const next = nextWeek(D), future = !cur && week > (status?.week ?? Infinity);
  if (future && next?.week !== week) return false;
  const season = status?.season;
  const xw = new Map((D.xw ?? []).filter((d) => d.seasonId === season).map((d) => [d.teamId, d.abbrev]));
  let live = cur ? D.live : null, players = cur ? D.players : null;
  if (future) players = next.players;
  else if (!cur) ({ live, players } = fromLog(log, xw));
  if (!future && (!Array.isArray(live) || !live.length)) return false;

  const rows = future ? nextRows(next, D) : weekRows(live);
  if (!rows) return false;

  /* A playoff week: the matchup is the round, two NFL weeks added, so the
     score, the humps and Win% are the banked first week plus this one, as on
     /live/ (which explains thisWeek() and addAhead()). The rosters, Totals and the week's
     own charts stay this week's players -- the banked week is one number. */
  M.playoff = null;
  let simPlayers = players;
  if (isPlayoffWeek(status, week)) {
    const period = periodOf(status, week), weeks = periodWeeks(status, period);
    if (!future) {   // nextRows() has been through this already
      const prior = roundBanked(status, D.scores, week);
      simPlayers = thisWeek(rows, players, week, prior).players;
      for (const d of rows) {
        d.prior = prior(d.abbrev);
        d.scored += d.prior; d.proj += d.prior;
      }
    }
    const rest = addAhead(rows, weeks.filter((w) => w > week),
                          { ahead: D.ahead, reg: playedScores(D.scores, status), model });
    /* Looking back at a round's first week, the second only goes into the
       win% line, which is what we'd have said then; the score is the week's. */
    if (!cur && !future) for (const d of rows) delete d.ahead;
    for (const d of rows) {
      d.proj += d.ahead ?? 0;
      d.final = d.remaining < 0.01 && !d.ahead;
    }
    M.playoff = { ahead: rest, period, weeks, round: period - regularWeeks(status), leg: weeks.indexOf(week) + 1,
                  games: bracketGames(status, D.scores, D.standings, period) };
  }
  for (const pair of d3.group(rows, (d) => d.matchupId).values()) {
    pair.forEach((r, i) => { r.opp = pair[1 - i]?.abbrev ?? null; });
  }
  const started = d3.sum(rows, (d) => d.scored - d.prior) > 0;
  const allFinal = started && rows.every((d) => d.final);

  Object.assign(M, { status, season, week, cur, future, next, model, log, rows, started, allFinal,
    scores: D.scores, standings: D.standings, odds: D.odds });
  M.matchups = [...d3.group(rows, (d) => d.matchupId).values()];
  const a = rows.find((d) => d.abbrev === ME);
  if (!a) { M.a = M.b = null; return true; }
  if (M.playoff) {
    // named only where the ladder agrees with ESPN's own pairing
    const g = M.playoff.games.get(a.abbrev);
    M.playoff.game = g && g.opp === a.opp ? g : null;
  }
  const b = rows.find((d) => d.abbrev === a.opp) ?? null;
  const ids = new Map([a, b].filter(Boolean).map((d) => [d.teamId, d.abbrev]));

  /* A player dropped mid-week never leaves the log, which records changes and
     leaving isn't one, so the replay carried him to the end as a tenth starter
     with his projection still to come: on 2026-12-14 two of them put the win%
     line at 90% under a header saying 94%. This week's roster says who went.
     He can't have scored -- a player who has kicked off is locked -- so all
     that is lost is his projection before he was dropped. */
  const on = cur && players?.length ? new Set(players.map((p) => `${p.teamId}|${p.playerId}`)) : null;
  const kept = on ? { ...log, players: log.players.filter((p) => on.has(`${p.teamId}|${p.playerId}`)) } : log;
  M.tl = timeline(kept, ids);
  M.feed = feedOf(M.tl, log, ids);

  /* The NFL week. games.json when the updater writes one; a replayed week
     has only the kickoffs the log saw happen. */
  M.games = cur && Array.isArray(D.games)
    ? D.games.map((g) => ({ ...g, kick: new Date(g.kickoff) })).sort((x, y) => x.kick - y.kick)
    : null;
  const gameById = new Map((M.games ?? []).map((g) => [g.gameId, g]));
  const kickOf = (id) => gameById.get(id)?.kick ?? M.tl.kick.get(id) ?? null;

  /* Kickoff windows -- Thursday, Sunday at one, at four, at night, Monday --
     as the starts within forty minutes of each other. */
  const kicks = [...new Set([...(M.games ?? []).map((g) => +g.kick), ...[...M.tl.kick.values()].map(Number),
    ...(future ? players.filter((p) => p.kickoff).map((p) => +new Date(p.kickoff)) : [])])]
    .sort((x, y) => x - y);
  const slots = [];
  for (const k of kicks) {
    const w = slots[slots.length - 1];
    if (!w || k - w.start > 40 * 60e3) slots.push({ start: k, label: dayTime(new Date(k)) });
  }
  const slotOf = (kick) => (kick ? slots.findLast((w) => w.start <= +kick) ?? null : null);
  // The log first sees a game "in" a pass or two after it starts; where the
  // scoreboard knows the kickoff, the axis should say 8:15 and not 8:18.
  for (const w of M.tl.windows) {
    const near = d3.least(slots, (k) => Math.abs(k.start - w.start));
    if (near && Math.abs(near.start - w.start) < 40 * 60e3) w.label = near.label;
  }

  const dress = (p) => {
    const proj = +p.proj || 0, got = p.actual == null ? 0 : +p.actual;
    // no scoreboard, no clock: a player with points has played, and that is
    // all that can be said
    const left = p.left ?? (p.actual == null ? 1 : 0);
    const kick = kickOf(p.gameId) ?? (p.kickoff ? new Date(p.kickoff) : null);
    return { ...p, proj, got, left, liveProj: got + proj * left, delta: got - proj * (1 - left),
      game: gameById.get(p.gameId) ?? null, kick, slotW: slotOf(kick),
      played: p.state === "in" || p.state === "post" || (p.state == null && p.actual != null) };
  };
  const side = (row) => {
    if (!row) return null;
    const ps = (players ?? []).filter((p) => p.abbrev === row.abbrev).map(dress);
    const starters = ps.filter((p) => p.slot !== "BE")
      .sort((x, y) => slotRank(x.slot) - slotRank(y.slot) || y.proj - x.proj);
    const bench = ps.filter((p) => p.slot === "BE")
      .sort((x, y) => (y.played ? y.got : y.proj) - (x.played ? x.got : x.proj));
    // the order the week is played in, for the charts that stack it
    const order = [...starters].sort((x, y) =>
      (x.kick ? +x.kick : Infinity) - (y.kick ? +y.kick : Infinity) || slotRank(x.slot) - slotRank(y.slot));
    return { ...row, starters, bench, order,
      pre: d3.sum(starters, (p) => p.proj), sum: d3.sum(starters, (p) => p.liveProj),
      benchPts: d3.sum(bench, (p) => p.got) };
  };
  M.a = side(a); M.b = side(b);
  M.pair = [M.a, M.b].filter(Boolean);
  M.slots = slots;

  /* The whole league is drawn, not just this game: the median is the other
     half of the week and it is everybody's scores. */
  M.sim = !(cur || future) || allFinal ? null : simulate(rows, simPlayers, model, {
    keep: (p) => ids.has(p.teamId), fins: M.pair.map((d) => d.i),
    ...(future ? { trust: true, seed: SEED + week } : {}) });
  M.left = null;
  if (M.sim?.byPlayer && M.b) leftToPlay();

  const all = M.pair.flatMap((s) => [...s.starters, ...s.bench]);
  M.scale = Math.max(10, d3.max(all, (p) => Math.max(p.got, p.liveProj, p.proj, p.hi ?? 0)) || 0) * 1.04;
  return true;
}

/* What the kept draws say about the football still to come: each live
   starter's own range, how much the matchup turns on him, and how much of it
   is decided in each kickoff window. */
function leftToPlay() {
  const { sim, a, b } = M;
  const fa = sim.fins.get(a.i), fb = sim.fins.get(b.i), n = sim.sims;
  const byKey = new Map(M.pair.flatMap((s) => s.starters.map((p) => [`${p.abbrev}|${p.playerId}`, p])));
  const live = [];
  for (const q of sim.live) {
    const p = q.out && byKey.get(`${q.abbrev}|${q.playerId}`);
    if (!p) continue;
    const sorted = Float32Array.from(q.out).sort();
    const med = d3.quantileSorted(sorted, 0.5);
    p.lo = p.got + d3.quantileSorted(sorted, 0.1);
    p.hi = p.got + d3.quantileSorted(sorted, 0.9);
    /* Leverage: how much likelier the named manager is to win in the draws
       where this player beat his own median than in the ones where he
       didn't. Positive for his own players, negative for the opponent's, and
       it already knows about shared games -- a quarterback and the defence
       across from him move together in the draws themselves. */
    let up = 0, upW = 0, dn = 0, dnW = 0;
    for (let s = 0; s < n; s++) {
      const w = fa[s] > fb[s];
      if (q.out[s] >= med) { up++; upW += w; } else { dn++; dnW += w; }
    }
    p.lev = (up ? upW / up : 0) - (dn ? dnW / dn : 0);
    p.out = q.out;
    live.push(p);
  }

  /* Each window's share of what is still undecided: the variance of the
     margin its players add. Games are drawn independently, so the windows'
     variances sum to the whole (near enough -- a window is whole games). */
  const wins = d3.groups(live.filter((p) => p.slotW), (p) => p.slotW.start).sort((x, y) => x[0] - y[0])
    .map(([start, ps]) => {
      const d = new Float64Array(n);
      for (const p of ps) { const sgn = p.abbrev === a.abbrev ? 1 : -1; for (let s = 0; s < n; s++) d[s] += sgn * p.out[s]; }
      return { start, label: ps[0].slotW.label, v: d3.variance(d) ?? 0,
        stake: M.pair.map((s) => ({ abbrev: s.abbrev, label: ps[0].slotW.label,
          pts: d3.sum(ps.filter((p) => p.abbrev === s.abbrev), (p) => p.proj * p.left),
          n: ps.filter((p) => p.abbrev === s.abbrev).length })) };
    });
  // a playoff round's other week is undecided too, and no window's to claim
  const later = !a.aheadFins ? 0 : d3.variance(d3.range(n), (s) =>
    d3.sum(a.aheadFins, (x) => x[s]) - d3.sum(b.aheadFins, (x) => x[s])) ?? 0;
  const tot = d3.sum(wins, (w) => w.v) + later || 1;
  for (const w of wins) w.share = w.v / tot;
  M.left = { live: live.sort((x, y) => Math.abs(y.lev) - Math.abs(x.lev)), wins };
}

/* This week's two games for a side, by probability while there is football
   left and by result once there isn't. */
function odds(s) {
  const { sim, rows } = M;
  if (sim) return { win: s.opp == null ? null : sim.pWin[s.i], med: sim.pMed[s.i], dist: [...sim.joint[s.i]], live: true };
  const opp = rows.find((d) => d.abbrev === s.opp);
  const rank = d3.sum(rows, (d) => d.scored > s.scored);
  const win = opp ? +(s.scored > opp.scored) : null, med = +(rank < cutOf(rows.length));
  return { win, med, dist: [0, 1, 2].map((k) => +((win ?? 0) + med === k)), live: false };
}

/* ── chrome ──────────────────────────────────────────────────────────────── */

const href = (abbrev) => `/matchup/${abbrev}/${M.cur ? "" : `?week=${M.week}`}`;
const chip = (abbrev, extra = "") =>
  `<span class="owner" style="--owner:${ownerVar(abbrev)}">${abbrev}${extra}</span>`;
const note = (cls, html) => `<div class="${cls}" style="margin-bottom:1.5rem">${html}</div>`;

function chrome() {
  const { status, week, cur, future, next, a, b } = M;
  const state = future ? "projected" : !cur ? "replayed from the log" : M.allFinal ? "final" : M.started ? "" : "not started";
  const wk = (n, label) => `<a href="/matchup/${ME}/${n === status?.week ? "" : `?week=${n}`}">${label}</a>`;
  const po = M.playoff;
  el("meta").innerHTML = [
    po ? `${M.season} · ${po.game?.name ?? "playoffs"} · round ${po.round}, week ${po.leg} of ${po.weeks.length}`
      : `${M.season} · week ${week}`, state,
    [week > 1 ? wk(week - 1, "‹ prev") : "", week < (status?.week ?? week) ? wk(week + 1, "next ›") : cur && next ? wk(week + 1, "future ›") : ""]
      .filter(Boolean).join(" "),
  ].filter(Boolean).join(" · ");

  el("title").innerHTML =
    a ? `${chip(a.abbrev)}${b ? `<span class="vs">v</span>${chip(b.abbrev)}` : ""}` : chip(ME);

  el("switch").innerHTML = M.matchups.map((pair) => {
    const here = pair.some((d) => d.abbrev === ME);
    const first = pair.find((d) => d.abbrev === ME) ?? pair[0];
    return `<a href="${href(first.abbrev)}"${here ? ' aria-current="page"' : ""}>` +
      [first, ...pair.filter((d) => d !== first)].map((d) => `${chip(d.abbrev)}<span class="num">${fmt.pts(future ? d.proj : d.scored)}</span>`).join("") + `</a>`;
  }).join("");

  el("banner").innerHTML =
    status?.status === "stale"
      ? note("error", `Upstream has been failing since ${status.staleSince ?? "a while ago"}. ` +
          "These numbers are the last good ones, not live.")
    : !a ? note("error", `${esc(ME)} has no matchup in week ${week}.`)
    : future ? note("badge warn", `Optimal lineups by ESPN's projections, not the ones managers have set`)
    : "";
  el("lineup-flag").hidden = !future;
  for (const id of ["s-duel", "s-rosters", "s-totals", "s-time"]) el(id).hidden = !a;
  // nobody has moved off a projection yet, and there is no week to look back through
  if (future) el("s-time").hidden = true;
  el("drift-a").closest(".card").hidden = !!future;
}

/* The scoreboard line above the humps: who, how many, how likely. The win
   bar is the humps' filled shares and nothing more -- it is there because a
   single number is quicker to read across a room than two areas are. Med%
   and ESPN's win% came off 2026-12-04: /live/ carries both, and here they
   were two more rows of numbers between the score and the chart. */
function score() {
  const { a, b } = M;
  const rec = new Map((M.standings ?? []).map((d) => [d.abbrev, d]));
  const sideHTML = (s, cls) => {
    const st = rec.get(s.abbrev);
    return `<div class="mu-side ${cls}" style="--owner:${ownerVar(s.abbrev)}">` +
      `<a class="mu-name" href="/manager/${s.abbrev}/">${s.abbrev}</a>` +
      `<div class="mu-sub">${st ? `${fmt.rec(st.wins, st.losses, st.ties)} · ${fmt.ord(st.playoffSeed)}` : ""}</div>` +
      // a playoff round's first week, already in the score beside it
      (s.prior > 0 ? `<div class="mu-sub">${fmt.pts(s.prior)} ${s.priorLeft > 0 ? "so far " : ""}in week ${M.playoff.weeks[0]}</div>` : "") +
      (M.future ? `<div class="mu-sub">${fmt.pts(s.remaining)} projected in week ${M.week}</div>` : "") +
      (s.ahead ? `<div class="mu-sub">${fmt.pts(s.ahead)} projected in week ${M.playoff.ahead.weeks.join("–")}</div>` : "") + `</div>` +
      `<div class="mu-pts ${cls}"><b>${fmt.pts(s.scored)}</b>` +
      `<small>${s.final ? "final" : fmt.pts(s.proj)}</small></div>`;
  };
  if (!b) { el("score").innerHTML = sideHTML(a, "a") + `<div class="mu-mid"><div class="mu-pct sub"><span>bye</span></div></div>`; return; }

  const oa = odds(a), ob = odds(b);
  const pct = (v) => (v == null ? "—" : fmt.pct(v));
  el("score").innerHTML = sideHTML(a, "a") +
    `<div class="mu-mid">` +
      `<div class="mu-pct"><b>${pct(oa.win)}</b><span>${oa.live ? "win" : a.aheadFins ? `week ${M.week}` : "result"}</span><b>${pct(ob.win)}</b></div>` +
      `<div class="mu-winbar" role="img" aria-label="${a.abbrev} ${pct(oa.win)}, ${b.abbrev} ${pct(ob.win)}">` +
        `<span style="width:${(100 * (oa.win ?? 0.5)).toFixed(1)}%;background:${ownerVar(a.abbrev)}"></span>` +
        `<span style="background:${ownerVar(b.abbrev)}"></span></div>` +
    `</div>` + sideHTML(b, "b");
}

/* ── the duel ────────────────────────────────────────────────────────────
   /live/'s Matchups row for this one game, with the room a single game can
   have: both rosters' simulated finishes over each other, each hump filled
   where that draw won. The median band and line came off 2026-12-04: the
   median race has its own chart on /live/ and its % in the score above, and
   here they only crowded the two humps. */
function duel(width, t) {
  const narrow = width < 480;
  const { a, sim } = M, pair = M.pair;
  const hist = sim ? sim.h2hHist.filter((d) => d.matchupId === a.matchupId) : [];
  const xMax = Math.max(d3.max(hist, (d) => d.x) ?? 0, d3.max(pair, (d) => d.proj) || 1) * 1.03;
  const BAR = 0.09, GAP = 0.025, TOP = 1.14;
  const y1 = (d) => (d.abbrev === a.abbrev ? BAR + GAP : 0);
  const mid = (d) => y1(d) + BAR / 2;
  // a label on each hump, at its peak: whose it is and how often it wins
  const peaks = !sim ? [] : pair.map((s) => {
    const top = d3.greatest(hist.filter((d) => d.abbrev === s.abbrev && d.kind === "hit"), (d) => d.total);
    return top && { ...s, x: top.x, y: top.total, p: sim.pWin[s.i] };
  }).filter(Boolean).sort((p, q) => p.x - q.x);

  return Plot.plot({
    ...base(),
    // with nothing left to draw it is two bars, and needs no more
    width, height: !sim ? 120 : narrow ? 190 : 250,
    marginLeft: ML, marginRight: 14, marginTop: 8, marginBottom: 30,
    x: { domain: [0, xMax], grid: true, label: "Points →", ticks: narrow ? 4 : 8 },
    y: { axis: null, domain: [0, TOP] },
    marks: [
      Plot.rect(pair, { x1: 0, x2: "scored", y1, y2: (d) => y1(d) + BAR,
        fill: (d) => ownerColor(d.abbrev), rx: 2 }),
      // a playoff round: where the banked week ends and this one begins, as on /live/
      Plot.ruleX(pair.filter((d) => d.prior > 0), { x: "prior", y1, y2: (d) => y1(d) + BAR,
        stroke: t.surface, strokeWidth: 2 }),
      Plot.areaY(hist, { x: "x", y1: "lo", y2: (d) => d.lo + d.h, z: (d) => `${d.abbrev}-${d.kind}`,
        curve: "basis", fill: (d) => ownerColor(d.abbrev),
        fillOpacity: (d) => (d.kind === "hit" ? 0.5 : 0.12) }),
      Plot.lineY(hist.filter((d) => d.kind === "hit"), { x: "x", y: "total", z: "abbrev", curve: "basis",
        stroke: (d) => ownerColor(d.abbrev), strokeOpacity: 0.85, strokeWidth: 1.5 }),
      // anchored away from each other, so two humps on the same spot still
      // get a label apiece
      ...peaks.map((p, i) => Plot.text([p], { x: "x", y: "y", dy: -9,
        textAnchor: peaks.length < 2 ? "middle" : i ? "start" : "end", dx: peaks.length < 2 ? 0 : i ? 6 : -6,
        text: (d) => `${d.abbrev} ${fmt.pct(d.p)}`, fontSize: 11, fontWeight: 700,
        fill: ownerColor(p.abbrev), stroke: t.surface, strokeWidth: 3 })),
      Plot.text(pair, { x: 0, y: mid, text: "abbrev", textAnchor: "end", dx: -8,
        fontSize: 11, fontWeight: 700, fill: (d) => ownerColor(d.abbrev) }),
      Plot.ruleX([0], { stroke: t.border }),
    ],
  });
}

/* ── rosters ─────────────────────────────────────────────────────────────
   Slot against slot, the bars growing out from the middle so a line of the
   card is a small game of its own. A bar is the player's week on one scale:
   solid for the points he has, faint out to where his projection now says he
   finishes, a tick where it said he would before kickoff, and a hairline over
   the middle 80% of his simulated finishes. */
function barHTML(p, side) {
  if (!p) return `<div></div>`;
  const pc = (v) => `${Math.max(0, Math.min(100, (100 * v) / M.scale)).toFixed(1)}%`;
  const got = Math.max(0, p.got), to = Math.max(got, p.liveProj);
  return `<div class="mu-bar" dir="${side === "a" ? "rtl" : "ltr"}" style="--owner:${ownerVar(p.abbrev)}">` +
    `<span class="got" style="width:${pc(got)}"></span>` +
    (to > got ? `<span class="more" style="inset-inline-start:${pc(got)};width:${pc(to - got)}"></span>` : "") +
    (p.hi != null ? `<span class="rng" style="inset-inline-start:${pc(Math.max(0, p.lo))};width:${pc(p.hi - Math.max(0, p.lo))}"></span>` : "") +
    (p.proj > 0 ? `<span class="pre" style="inset-inline-start:${pc(p.proj)}"></span>` : "") + `</div>`;
}

function statusOf(p) {
  if (p.state === "bye") return "Bye";
  if (p.state === "in") {
    return `<span class="on">${esc(p.game?.detail ?? "Live")}</span>` + (p.line ? ` · ${esc(p.line)}` : "");
  }
  if (p.state === "post" || (p.state == null && p.played)) return esc(p.line ?? "Final");
  return [p.vs, p.kick ? dayTime(p.kick) : ""].filter(Boolean).map(esc).join(" · ");
}

function whoHTML(p, side) {
  if (!p) return `<div class="mu-who ${side}"></div>`;
  const inj = INJ[p.injury];
  return `<div class="mu-who ${side}">` +
    // both forms, and the stylesheet picks: a phone has room for a surname
    `<div class="nm"><span class="n"><span class="full">${esc(p.name)}</span>` +
    `<span class="short">${esc(last(p.name))}</span></span>` +
    (inj ? `<span class="pl-inj">${inj}</span>` : "") +
    `<span class="tm">${[p.slot === "BE" || p.slot === "FLEX" ? p.pos : "", p.nfl].filter(Boolean).join(" ")}</span></div></div>`;
}

function ptsHTML(p, side) {
  if (!p) return `<div class="mu-num ${side}"></div>`;
  const main = p.played ? fmt.pts(p.got) : "–";
  const sub = p.state === "bye" ? ""
    : !p.played ? fmt.pts(p.proj)
    : p.left > 0 ? fmt.pts(p.liveProj)
    : `<span class="${p.delta >= 0 ? "up" : "dn"}">${signed(p.delta)}</span>`;
  return `<div class="mu-num ${side}"><b${p.played ? "" : ' class="dim"'}>${main}</b><small>${sub}</small></div>`;
}

const rowHTML = (x, y, slot, cls = "") =>
  `<div class="mu-row ${cls}">${whoHTML(x, "a")}${barHTML(x, "a")}${ptsHTML(x, "a")}` +
  `<div class="mu-slot">${slot}</div>${ptsHTML(y, "b")}${barHTML(y, "b")}${whoHTML(y, "b")}</div>`;

/* The bench folds away, shut by default: it is the least read part of the
   page and on a phone it doubled the table's length. The choice is kept
   across visits and survives the minute's repaint, which rewrites the rows,
   because it lives on #rosters as a class rather than on the rows. */
const BENCH_KEY = "gaa-bench-open";
let benchOpen = false;
try { benchOpen = localStorage.getItem(BENCH_KEY) === "1"; } catch { /* no storage */ }
let benchWired = false;

function wireBench(box) {
  if (benchWired) return;
  benchWired = true;
  const flip = () => {
    benchOpen = !benchOpen;
    try { localStorage.setItem(BENCH_KEY, benchOpen ? "1" : "0"); } catch { /* private window */ }
    box.classList.toggle("bench-shut", !benchOpen);
    box.querySelector(".mu-row.head.bench")?.setAttribute("aria-expanded", String(benchOpen));
  };
  box.addEventListener("click", (e) => { if (e.target.closest(".mu-row.head.bench")) flip(); });
  box.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.closest(".mu-row.head.bench")) { e.preventDefault(); flip(); }
  });
}

function rosters() {
  const { a, b } = M;
  const box = el("rosters");
  wireBench(box);
  box.classList.toggle("bench-shut", !benchOpen);
  if (!a.starters.length && !(b?.starters.length)) {
    el("rosters").innerHTML = `<p class="loading" style="padding:0">No rosters for this week yet.</p>`;
    return;
  }
  const zip = (xs, ys) => d3.range(Math.max(xs.length, ys.length)).map((i) => [xs[i], ys[i]]);
  // this week's, in a playoff round too: the rows under it are this week's players
  const tot = (s, cls) => s
    ? `<div class="mu-num ${cls}"><b>${fmt.pts(s.scored - s.prior)}</b><small>${s.remaining < 0.01 ? "" : fmt.pts(s.scored - s.prior + s.remaining)}</small></div>` : `<div></div>`;
  const benchTot = (s, cls) => s
    ? `<div class="mu-num ${cls}"><b class="dim">${fmt.pts(s.benchPts)}</b></div>` : `<div></div>`;
  const head = (label, x, y) =>
    `<div class="mu-row head"><div class="mu-who a">${a ? chip(a.abbrev) : ""}</div><div></div>${x}` +
    `<div class="mu-slot">${label}</div>${y}<div></div><div class="mu-who b">${b ? chip(b.abbrev) : ""}</div></div>`;

  el("rosters").innerHTML =
    head(M.playoff ? `<span style="white-space:nowrap">wk ${M.week}</span>` : "", tot(a, "a"), tot(b, "b")) +
    zip(a.starters, b?.starters ?? []).map(([x, y]) => rowHTML(x, y, (x ?? y).slot)).join("") +
    (a.bench.length || b?.bench.length
      ? head(`<span class="caret" aria-hidden="true"></span>Bench`, benchTot(a, "a"), benchTot(b, "b"))
          .replace(`<div class="mu-row head">`,
            `<div class="mu-row head bench" role="button" tabindex="0" aria-expanded="${benchOpen}">`) +
        zip(a.bench, b?.bench ?? []).map(([x, y]) => rowHTML(x, y, "BE", "bench")).join("")
      : "");
}

/* ── totals ──────────────────────────────────────────────────────────────
   How a roster's number is made: every starter's live projection end to end,
   in the order the week is played, banked points solid and the rest faint.
   The bar's end IS the projection in the header. The pregame tick came off
   2026-12-04: beside the live total it read as a second total, and the
   ledger underneath already says how far each roster has moved. A starter in the red (a defence can be)
   starts the bar left of zero, so the end is still the true sum. */
function build(width, t) {
  const narrow = width < 520;
  const pair = M.pair;
  const segs = [], cuts = [], labels = [];
  for (const s of pair) {
    let x = d3.sum(s.order, (p) => Math.min(0, p.liveProj));
    let run = null;
    /* A playoff round's first week, banked: one segment, so the bar still
       ends at the round's projection in the score above. */
    const before = s.prior + (s.priorLeft ?? 0);   // not over yet, seen from next week
    if (before > 0) {
      const wk = M.playoff.weeks[0];
      segs.push({ abbrev: s.abbrev, x1: x, xb: x + s.prior, x2: x + before,
        p: { name: `Week ${wk}`, label: `Week ${wk}`, slot: "banked", got: s.prior, left: s.priorLeft ?? 0, liveProj: before } });
      x += before;
      cuts.push({ abbrev: s.abbrev, x });
    }
    for (const p of s.order) {
      const w = Math.max(0, p.liveProj), got = Math.min(w, Math.max(0, p.got));
      if (w <= 0) continue;
      const key = p.slotW?.label ?? "bye";
      if (run?.key !== key) {
        if (run) cuts.push({ abbrev: s.abbrev, x });
        run = { abbrev: s.abbrev, key, x1: x, x2: x };
        labels.push(run);
      }
      segs.push({ abbrev: s.abbrev, p, x1: x, xb: x + got, x2: x + w });
      x += w; run.x2 = x;
    }
    // and its second, not played yet: the same one segment, all of it faint
    if (s.ahead) {
      const label = `Week ${M.playoff.ahead.weeks.join("–")}`;
      cuts.push({ abbrev: s.abbrev, x });
      segs.push({ abbrev: s.abbrev, x1: x, xb: x, x2: x + s.ahead,
        p: { name: label, label, slot: "to come", got: 0, left: 1, liveProj: s.ahead } });
      x += s.ahead;
    }
    s.end = x;
  }
  const lo = Math.min(0, d3.min(segs, (d) => d.x1) ?? 0);
  const hi = Math.max(d3.max(pair, (s) => s.end) || 1, 1) * 1.02;
  const ml = ML, mr = 54, rowH = narrow ? 58 : 66;
  const ppu = (width - ml - mr) / (hi - lo);
  const band = rowH * 0.56;
  const fit = (d) => Math.floor(((d.x2 - d.x1) * ppu - 6) / 6.1);
  const title = (d) => `${d.p.name} (${d.p.slot})\n${fmt.pts(d.p.got)} scored` +
    (d.p.left > 0 ? `, ${fmt.pts(d.p.liveProj)} projected` : "");

  return Plot.plot({
    ...base(),
    width, height: pair.length * rowH + 44,
    marginLeft: ml, marginRight: mr, marginTop: 8, marginBottom: 30,
    x: { domain: [lo, hi], grid: true, label: "Points →", ticks: narrow ? 4 : 8 },
    y: { domain: pair.map((s) => s.abbrev), axis: null, padding: 0.44 },
    marks: [
      Plot.barX(segs, { x1: "xb", x2: "x2", y: "abbrev", fill: (d) => ownerColor(d.abbrev),
        fillOpacity: 0.26, insetLeft: 0.75, insetRight: 0.75, title }),
      Plot.barX(segs.filter((d) => d.xb > d.x1), { x1: "x1", x2: "xb", y: "abbrev",
        fill: (d) => ownerColor(d.abbrev), insetLeft: 0.75, insetRight: 0.75, title }),
      // a wider break between one kickoff window and the next
      Plot.tickX(cuts, { x: "x", y: "abbrev", stroke: t.surface, strokeWidth: 4 }),
      Plot.text(segs.filter((d) => fit(d) >= 4), { x: (d) => (d.x1 + d.x2) / 2, y: "abbrev",
        text: (d) => { const n = d.p.label ?? last(d.p.name), k = fit(d); return n.length > k ? `${n.slice(0, k - 1)}…` : n; },
        fontSize: 10, fontWeight: 600, pointerEvents: "none",
        fill: (d) => ((d.x1 + d.x2) / 2 < d.xb ? textOn(ownerColor(d.abbrev)) : t.fg) }),
      Plot.text(labels.filter((d) => (d.x2 - d.x1) * ppu > 34), { x: (d) => (d.x1 + d.x2) / 2, y: "abbrev",
        text: (d) => (d.key === "bye" ? "" : d.key), dy: band / 2 + 9, fontSize: 9, fill: t.muted }),
      Plot.text(pair, { x: "end", y: "abbrev",
        text: (s) => fmt.pts(s.end), textAnchor: "start", dx: 6, fontSize: 11, fontWeight: 700, fill: t.fg }),
      Plot.text(pair, { x: lo, y: "abbrev", text: "abbrev", textAnchor: "end", dx: -8,
        fontSize: 11, fontWeight: 700, fill: (d) => ownerColor(d.abbrev) }),
      Plot.ruleX([0], { stroke: t.border }),
    ],
  });
}

/* Who moved it: each starter's live projection against his pre-game one. The
   bars of a side sum to the gap between its dashed tick and its bar's end
   above. A player yet to kick off has moved nothing and gets no bar; one
   still playing is drawn faint, because his isn't done moving. */
const drift = (which) => (width, t) => {
  const s = M[which];
  if (!s) return document.createElement("div");
  const ps = s.starters.filter((p) => p.state !== "bye" || p.proj > 0);
  // half as much again, for the number at the end of the longest bar
  const lim = Math.max(6, d3.max(M.pair.flatMap((x) => x.starters), (p) => Math.abs(p.delta)) || 0) * 1.55;
  const moved = ps.filter((p) => p.played);
  const name = new Map(ps.map((p) => { const n = last(p.name); return [p.playerId, n.length > 13 ? `${n.slice(0, 12)}…` : n]; }));
  const total = d3.sum(s.starters, (p) => p.delta);
  const lab = { y: "playerId", fontSize: 10, fill: t.fg, text: (p) => signed(p.delta) };

  return Plot.plot({
    ...base(),
    width, height: ps.length * 22 + 50,
    marginLeft: 92, marginRight: 12, marginTop: 26, marginBottom: 24,
    x: { domain: [-lim, lim], grid: true, ticks: 5, tickFormat: "+d", label: null },
    y: { domain: ps.map((p) => p.playerId), tickFormat: (id) => name.get(id), tickSize: 0,
         label: null, padding: 0.28 },
    marks: [
      Plot.barX(moved, { x: "delta", y: "playerId", fill: ownerColor(s.abbrev),
        fillOpacity: (p) => (p.left > 0 ? 0.45 : 0.9), rx: 2 }),
      Plot.ruleX([0], { stroke: t.muted }),
      Plot.text(moved.filter((p) => p.delta >= 0), { ...lab, x: "delta", textAnchor: "start", dx: 4 }),
      Plot.text(moved.filter((p) => p.delta < 0), { ...lab, x: "delta", textAnchor: "end", dx: -4 }),
      Plot.text([s], { frameAnchor: "top-left", dx: -84, dy: -20, textAnchor: "start",
        text: () => `${s.abbrev}  ${signed(total)} from ${fmt.pts(s.pre)}`,
        fontSize: 11, fontWeight: 700, fill: ownerColor(s.abbrev) }),
    ],
  });
};

/* ── through the week ────────────────────────────────────────────────────
   The Totals bar, at every moment of the week instead of this one: each
   starter a band as thick as his live projection, stacked in the order the
   week is played, so the bands at the bottom settle first and the top edge is
   the roster's projection as it moved. The white line is points actually
   banked, climbing to meet it; the dashed line is the other roster's top
   edge, for the race between the two. */
/* The x axis of both time charts: a gridline at every window, but a label
   only where there is room since the last one -- a two-hour Wednesday game
   beside Thursday's printed "Wed 9:07Thu 1:05" (week 12). */
function windowAxis(tl, plotW) {
  const px = plotW / (tl.uMax || 1);
  let last = -Infinity;
  const shown = new Set();
  for (const w of tl.windows) if ((w.u - last) * px >= 58) { shown.add(w.u); last = w.u; }
  return { domain: [0, tl.uMax || 1], ticks: tl.windows.map((w) => w.u), grid: true, label: null,
           tickFormat: (u) => (shown.has(u) ? tl.windows.find((w) => w.u === u)?.label ?? "" : "") };
}

function stream(width, t) {
  const narrow = width < 520;
  const { tl, pair } = M;
  let frames = tl.frames;
  if (frames.length > 420) {
    const step = frames.length / 420;
    frames = [...d3.range(420).map((i) => frames[Math.floor(i * step)]), frames[frames.length - 1]];
  }
  const kick = (p) => +(M.tl.kick.get(p.gameId) ?? M.games?.find((g) => g.gameId === p.gameId)?.kick ?? Infinity);
  const bands = [], tops = [], ends = [];
  for (const s of pair) {
    const seen = new Map();
    for (const f of frames) for (const p of f[s.abbrev].ps) seen.set(p.playerId, p);
    const order = [...seen.values()].sort((x, y) => kick(x) - kick(y) || slotRank(x.slot) - slotRank(y.slot));
    frames.forEach((f, fi) => {
      const snap = f[s.abbrev];
      let y = 0;
      order.forEach((o, j) => {
        const v = Math.max(0, snap.byId.get(o.playerId)?.live ?? 0);
        bands.push({ abbrev: s.abbrev, pid: o.playerId, u: f.u, y1: y, y2: y + v, j, o, v,
          got: snap.byId.get(o.playerId)?.got ?? 0, t: f.t });
        if (fi === frames.length - 1 && v > 0) ends.push({ abbrev: s.abbrev, name: last(o.name), y: y + v / 2, v });
        y += v;
      });
      tops.push({ abbrev: s.abbrev, opp: s.opp, u: f.u, proj: snap.proj, scored: snap.scored });
    });
  }
  const yMax = (d3.max(tops, (d) => d.proj) || 1) * 1.06;
  const rowH = narrow ? 170 : 210, mr = narrow ? 66 : 88;
  const ppu = (rowH - 26) / yMax;
  const row = { fy: "abbrev", x: "u", curve: "step-after" };

  return Plot.plot({
    ...base(),
    width, height: pair.length * rowH + 40,
    marginLeft: ML, marginRight: mr, marginTop: 14, marginBottom: 26,
    x: windowAxis(tl, width - ML - (narrow ? 66 : 88)),
    y: { domain: [0, yMax], grid: true, ticks: 4, label: null },
    fy: { domain: pair.map((s) => s.abbrev), axis: null, padding: 0.12 },
    marks: [
      Plot.areaY(bands, { ...row, y1: "y1", y2: "y2", z: "pid", fill: (d) => ownerColor(d.abbrev),
        fillOpacity: (d) => (d.j % 2 ? 0.42 : 0.68) }),
      Plot.lineY(tops, { ...row, y: "proj", stroke: (d) => ownerColor(d.abbrev), strokeWidth: 1.5 }),
      // the other roster's total, over this one: in its owner's colour, since
      // a grey dash read as a second meaning beside the Win% chart's 50% line
      pair.length > 1 ? Plot.lineY(tops, { ...row, fy: "opp", y: "proj", stroke: (d) => ownerColor(d.abbrev),
        strokeWidth: 1.25, strokeDasharray: "3,3" }) : null,
      Plot.lineY(tops, { ...row, y: "scored", stroke: t.fg, strokeWidth: 1.5 }),
      Plot.text(ends.filter((d) => d.v * ppu >= 11), { fy: "abbrev", x: tl.uMax, y: "y", text: "name",
        textAnchor: "start", dx: 6, fontSize: 10, fill: t.muted }),
      Plot.text(pair, { fy: "abbrev", frameAnchor: "top-left", dx: 6, dy: 4, text: "abbrev",
        fontSize: 11, fontWeight: 700, fill: (d) => ownerColor(d.abbrev), stroke: t.surface, strokeWidth: 3 }),
      Plot.ruleY([0], { stroke: t.border }),
      /* Which band is whose. Areas take no pointer, so the tip hunts the
         nearest band middle instead: exact inside any band taller than its
         neighbours, at worst the next band over at a thin one's edge. */
      Plot.tip(bands.filter((d) => d.v > 0.05), Plot.pointer({ fy: "abbrev", x: "u", y: (d) => (d.y1 + d.y2) / 2,
        title: (d) => `${d.o.name} (${d.o.slot})\n${fmt.pts(d.got)} scored, ${fmt.pts(d.v)} projected\n` +
          dayTime(new Date(d.t)) })),
    ],
  });
}

/* The named manager's chance of winning, through the same hours. Ours is
   replayed (see `replay`); ESPN's is as it was served at the time. */
function winline(width, t) {
  const narrow = width < 520;
  const { tl, a, b } = M;
  const ours = M.replayed ?? [];
  const espn = tl.frames.filter((f) => f[a.abbrev].espn != null).map((f) => ({ u: f.u, p: f[a.abbrev].espn }));
  const ends = [
    ours.length ? { ...ours[ours.length - 1], text: "ours", fill: ownerColor(a.abbrev) } : null,
    espn.length ? { ...espn[espn.length - 1], text: "ESPN", fill: t.muted } : null,
  ].filter(Boolean);
  // two labels at the same height would print over each other
  if (ends.length === 2 && Math.abs(ends[0].p - ends[1].p) < 0.07) {
    const up = ends[0].p >= ends[1].p ? 0 : 1;
    ends[up].dy = -7; ends[1 - up].dy = 7;
  }

  return Plot.plot({
    ...base(),
    width, height: narrow ? 190 : 230,
    marginLeft: ML, marginRight: narrow ? 66 : 88, marginTop: 14, marginBottom: 26,
    x: windowAxis(tl, width - ML - (narrow ? 66 : 88)),
    y: { domain: [0, 1], grid: true, ticks: 4, tickFormat: "%", label: null },
    marks: [
      Plot.areaY(ours, { x: "u", y1: 0.5, y2: (d) => Math.max(0.5, d.p), curve: "step-after",
        fill: ownerColor(a.abbrev), fillOpacity: 0.28 }),
      Plot.areaY(ours, { x: "u", y1: 0.5, y2: (d) => Math.min(0.5, d.p), curve: "step-after",
        fill: ownerColor(b.abbrev), fillOpacity: 0.28 }),
      Plot.ruleY([0.5], { stroke: t.muted, strokeDasharray: "3,3" }),
      Plot.lineY(espn, { x: "u", y: "p", curve: "step-after", stroke: t.muted, strokeWidth: 1.25 }),
      Plot.lineY(ours, { x: "u", y: "p", curve: "step-after", stroke: t.fg, strokeWidth: 1.75 }),
      // one mark apiece: dy is an option in Plot, not a channel
      ...ends.map((e) => Plot.text([e], { x: tl.uMax, y: "p", text: (d) => `${d.text} ${fmt.pct(d.p)}`,
        dy: e.dy ?? 0, textAnchor: "start", dx: 6, fontSize: 10, fontWeight: 600, fill: e.fill })),
      Plot.text([a], { frameAnchor: "top-left", dx: 6, dy: 4, text: () => `${a.abbrev} wins`,
        fontSize: 11, fontWeight: 700, fill: ownerColor(a.abbrev), stroke: t.surface, strokeWidth: 3 }),
      Plot.text([b], { frameAnchor: "bottom-left", dx: 6, dy: -4, text: () => `${b.abbrev} wins`,
        fontSize: 11, fontWeight: 700, fill: ownerColor(b.abbrev), stroke: t.surface, strokeWidth: 3 }),
    ],
  });
}

/* ── still to play ───────────────────────────────────────────────────────
   Projected points each side has riding on each kickoff window, and over
   them the share of the matchup that window decides -- which is not the same
   thing: forty points against forty is a wash on paper and half the game in
   the draws. */
function slate(width, t) {
  const narrow = width < 520;
  const wins = M.left.wins;
  const stakes = wins.flatMap((w) => w.stake);
  const yMax = (d3.max(stakes, (d) => d.pts) || 1) * 1.4;
  return Plot.plot({
    ...base(),
    width, height: 210,
    marginLeft: ML, marginRight: 14, marginTop: 10, marginBottom: 44,
    fx: { domain: wins.map((w) => w.label), label: null, padding: 0.2 },
    x: { axis: null, domain: M.pair.map((s) => s.abbrev), padding: 0.12 },
    y: { domain: [0, yMax], grid: true, ticks: 4, label: null },
    marks: [
      Plot.barY(stakes, { fx: "label", x: "abbrev", y: "pts", fill: (d) => ownerColor(d.abbrev), rx: 2 }),
      Plot.text(stakes.filter((d) => d.n), { fx: "label", x: "abbrev", y: "pts", dy: -7,
        text: (d) => fmt.pts(d.pts), fontSize: 10, fill: t.fg }),
      Plot.text(wins, { fx: "label", frameAnchor: "top", dy: 4, lineAnchor: "top",
        text: (w) => (narrow ? fmt.pct(w.share) : `${fmt.pct(w.share)} of the swing`),
        fontSize: 10, fontWeight: 600, fill: t.muted }),
      Plot.text([`Projected points still to come, by kickoff${narrow ? " · % of the swing" : ""}`], { facet: "super", frameAnchor: "bottom",
        dy: 38, text: (d) => d, fontSize: 10, fill: t.muted }),
      Plot.ruleY([0], { stroke: t.border }),
    ],
  });
}

/* Who to watch, and in which direction: every starter with football left,
   by how far the named manager's chance moves with him. */
function root() {
  const { a } = M, live = M.left.live;
  const lim = Math.max(0.05, d3.max(live, (p) => Math.abs(p.lev)) || 0);
  el("root").innerHTML = live.map((p) => {
    const w = (50 * Math.abs(p.lev)) / lim, mine = p.abbrev === a.abbrev;
    const up = p.lev >= 0;
    return `<div class="mu-root">${chip(p.abbrev)}` +
      `<div class="mu-who b"><div class="nm"><span class="n">${esc(p.name)}</span><span class="tm">${p.pos} ${p.nfl ?? ""}</span></div>` +
      `<div class="st">${statusOf(p)}</div></div>` +
      `<div class="pos-track" title="${esc(a.abbrev)} wins ${fmt.pct(Math.abs(p.lev))} ${up ? "more" : "less"} often ` +
        `when ${esc(last(p.name))} beats his own median finish than when he doesn't">` +
        `<span class="pos-fill ${up ? "up" : "down"}" style="background:${ownerVar(p.abbrev)};` +
        `${up ? "left:50%" : `left:${(50 - w).toFixed(1)}%`};width:${w.toFixed(1)}%"></span>` +
        `<span class="pos-zero" style="left:50%"></span></div>` +
      `<div class="pos-val">${up ? "+" : "−"}${Math.round(100 * Math.abs(p.lev))}</div></div>`;
  }).join("") || `<p class="loading" style="padding:0">Nobody left to watch.</p>`;
}

/* ── the NFL week ────────────────────────────────────────────────────────
   Where and when, and who has whom. No lines, no leaders: a game is here for
   the starters in it, and the ones with none recede. */
function nfl() {
  const { games, pair } = M;
  el("s-nfl").hidden = !games?.length;
  if (!games?.length) return;
  const who = (g) => pair.map((s) => ({ s,
    ps: s.starters.filter((p) => p.gameId === g.gameId) }));
  const count = (g) => d3.sum(who(g), (x) => x.ps.length);
  // the ones with somebody in them first; d3.sort is stable, so kickoff
  // order holds inside each half
  el("games").innerHTML = d3.sort(games, (g) => !count(g)).map((g) => {
    const sides = who(g), n = count(g);
    const ball = (id) => (g.state === "in" && g.poss === id
      ? `<i class="ball${g.redzone ? " rz" : ""}" title="${g.redzone ? "In the red zone" : "Has the ball"}"></i>` : "");
    const team = (abbr, id, pts) =>
      `<span class="t">${ball(id)}${esc(abbr)}${g.state === "pre" ? "" : ` <b>${pts ?? ""}</b>`}</span>`;
    const when = g.state === "pre" ? dayTime(g.kick)
      : g.state === "in" ? `<span class="on">${esc(g.detail ?? "Live")}</span>` : esc(g.detail ?? "Final");
    return `<div class="mu-game${n ? "" : " none"}">` +
      `<div class="top"><span class="teams">${team(g.away, g.awayId, g.awayScore)}<span class="at">@</span>` +
      `${team(g.home, g.homeId, g.homeScore)}</span>` +
      `<span class="when">${when}${g.tv ? ` · ${esc(g.tv)}` : ""}</span></div>` +
      (g.state === "in" && g.down ? `<div class="down">${esc(g.down)}</div>` : "") +
      (!n ? "" : `<div class="who">${sides.map(({ s, ps }) =>
        `<span class="${ps.length ? "" : "zero"}">${chip(s.abbrev)} ` +
        (ps.length ? ps.map((p) => `${esc(last(p.name))}${p.played ? ` <b>${fmt.pts(p.got)}</b>` : ""}`).join(", ") : "—") +
        `</span>`).join("")}</div>`) + `</div>`;
  }).join("");
}

function feed() {
  const rows = M.feed ?? [];
  el("s-feed").hidden = !rows.length;
  el("feed").innerHTML = rows.slice(0, 40).map((e) => {
    const at = new Date(e.t);
    return `<div class="ev">` +
      `<span class="at">${at.toLocaleDateString([], { weekday: "short" })} ${clockTime(at)}</span>` +
      `${chip(e.abbrev)}` +
      `<span class="d ${e.delta >= 0 ? "up" : "dn"}">${signed(e.delta)}</span>` +
      `<span class="n">${esc(e.name)} <span class="tm">${fmt.pts(e.total)}</span></span>` +
      `<span class="ln">${esc(e.line ?? "")}</span></div>`;
  }).join("");
}

/* ── the season behind it ────────────────────────────────────────────────── */

const season = { history: null, positions: null };   // archive-backed; fetched once

function seasonCard() {
  const { a, b } = M;
  el("s-season").hidden = !b;
  if (!b) return;
  const st = new Map((M.standings ?? []).map((d) => [d.abbrev, d]));
  const po = new Map((M.odds ?? []).map((d) => [d.abbrev, d]));
  const done = seasonRecords(playedScores(M.scores, M.status));
  const pfRank = (abbrev) => 1 + d3.sum([...done.values()], (r) => r.pf > (done.get(abbrev)?.pf ?? 0));
  const stat = (label, f, better = null) => {
    const x = f(a), y = f(b);
    if (x == null && y == null) return "";
    const win = better ? Math.sign(better(a) - better(b)) : 0;
    return `<div class="mu-stat"><div class="a${win > 0 ? " best" : ""}">${x ?? "—"}</div>` +
      `<div class="k">${label}</div><div class="b${win < 0 ? " best" : ""}">${y ?? "—"}</div></div>`;
  };
  const rows = [
    `<div class="mu-stat head"><div class="a">${chip(a.abbrev)}</div><div class="k"></div><div class="b">${chip(b.abbrev)}</div></div>`,
    stat("Record", (s) => { const r = st.get(s.abbrev); return r ? fmt.rec(r.wins, r.losses, r.ties) : null; },
      (s) => st.get(s.abbrev)?.wins ?? 0),
    stat("Matchups · median", (s) => { const r = done.get(s.abbrev); return r ? `${r.h2h} · ${r.med}` : null; }),
    stat("Seed", (s) => { const r = st.get(s.abbrev); return r ? fmt.ord(r.playoffSeed) : null; },
      (s) => -(st.get(s.abbrev)?.playoffSeed ?? 99)),
    M.playoff ? "" : stat("Playoff odds", (s) => { const r = po.get(s.abbrev); return r ? fmt.pct(r.playoffPct) : null; },
      (s) => po.get(s.abbrev)?.playoffPct ?? 0),
    stat("Points for", (s) => { const r = done.get(s.abbrev); return r ? `${fmt.pts(r.pf)} · ${fmt.ord(pfRank(s.abbrev))}` : null; },
      (s) => done.get(s.abbrev)?.pf ?? 0),
  ];

  /* Points a week from each position's starters this season, and where that
     ranks in the league -- the same numbers as /positions/. */
  if (season.positions) {
    const cur = season.positions.filter((d) => d.seasonId === M.season);
    for (const pos of POSITIONS) {
      const avg = d3.rollup(cur.filter((d) => d[pos] != null), (v) => d3.mean(v, (d) => d[pos]), (d) => d.abbrev);
      if (!avg.has(a.abbrev) && !avg.has(b.abbrev)) continue;
      const rank = (k) => 1 + d3.sum([...avg.values()], (v) => v > avg.get(k));
      rows.push(stat(`${posLabel(pos)} a week`,
        (s) => (avg.has(s.abbrev) ? `${fmt.pts(avg.get(s.abbrev))} · ${fmt.ord(rank(s.abbrev))}` : null),
        (s) => avg.get(s.abbrev) ?? 0));
    }
  }

  if (season.history) {
    const met = season.history.filter((d) => d.abbrev === a.abbrev && d.opponent === b.abbrev);
    const w = met.filter((d) => d.outcome === "WIN").length, l = met.filter((d) => d.outcome === "LOSS").length;
    const lastOne = d3.greatest(met, (d) => d.seasonId * 100 + d.matchupPeriodId);
    const lead = w === l ? `Level at ${w}–${l}` : `${w > l ? a.abbrev : b.abbrev} leads ${Math.max(w, l)}–${Math.min(w, l)}`;
    rows.push(`<div class="mu-stat foot"><a href="${rivalryHref(a.abbrev, b.abbrev)}">` +
      (met.length ? `${lead} all-time` +
        (lastOne ? ` · last met week ${lastOne.matchupPeriodId}, ${lastOne.seasonId}: ` +
          `${fmt.pts(lastOne.totalPoints)}–${fmt.pts(lastOne.pointsAgainst)}` : "")
        : "First meeting") + ` →</a></div>`);
  }
  el("season").innerHTML = rows.join("");
}

/* ── wiring ──────────────────────────────────────────────────────────────── */

async function fetchAll() {
  const status = await loadJSON("/data/status.json", { fresh: true }).catch(() => null);
  const week = ASK ?? status?.week ?? null;
  const cur = week != null && week === status?.week;
  const future = week > (status?.week ?? Infinity);
  const fresh = (f) => loadJSON(`/data/${f}.json`, { fresh: true }).catch(() => null);
  const [live, players, games, scores, standings, odds, model, xw, log, ahead, schedule] = await Promise.all([
    // next week needs this one too: in a playoff round they are added
    cur || future ? fresh("live") : null,
    cur || future ? fresh("players") : null,
    // optional: an updater from before 2026-12-04 writes no games.json, and
    // the page loses its NFL strip and its kickoff times, not its rosters
    cur ? fresh("games") : null,
    fresh("scores"), fresh("standings"), fresh("sim"),
    loadJSON("/archive/projection-error.json").catch(() => null),
    loadJSON("/archive/teams.json").catch(() => null),
    status && week && !future ? loadLog(status.season, week) : { players: [], games: [], teams: [], lines: [] },
    fresh("ahead"), cur || future ? fresh("schedule") : null,
  ]);
  return { status, week, cur, live, players, games, scores, standings, odds, model, xw, log, ahead, schedule };
}

const charts = [];
let wired = false;

function paint(D) {
  if (D.cur || D.week > D.status?.week) stampSynced(D.status);
  if (!absorb(D)) {
    el("banner").innerHTML = note("error", D.cur
      ? 'No live data yet. The season so far is on <a href="/standings/">Standings</a>.'
      : D.week > D.status?.week ? `Week ${D.week} can't be shown yet. Only next week can, once its opponents are set. ` +
        `<a href="/matchup/${ME}/">This week</a>.`
      : `Nothing was recorded for week ${D.week}. The in-game log starts at week 4 of 2026.`);
    for (const id of ["s-duel", "s-rosters", "s-totals", "s-time"]) el(id).hidden = true;
    return D.status;
  }
  chrome();
  if (!M.a) return D.status;

  score();
  rosters();
  nfl();
  feed();
  seasonCard();

  const timed = M.tl.frames.length > 1;
  el("c-stream").hidden = !timed;
  el("c-win").hidden = !timed || !M.b;
  el("time-note").hidden = timed;
  el("time-note").textContent = M.tl.frames.length
    ? "Nothing has kicked off yet." : "No in-game record for this week yet.";
  el("s-left").hidden = !M.left?.live.length;
  if (M.left?.live.length) root();

  if (!wired) {
    wired = true;
    charts.push(
      responsive("#duel", duel), responsive("#build", build),
      responsive("#drift-a", drift("a")), responsive("#drift-b", drift("b")),
      responsive("#stream", (w, t) => (M.tl.frames.length > 1 ? stream(w, t) : document.createElement("div"))),
      responsive("#winline", (w, t) => (M.tl.frames.length > 1 && M.b ? winline(w, t) : document.createElement("div"))),
      responsive("#slate", (w, t) => (M.left?.wins.length ? slate(w, t) : document.createElement("div"))),
    );
  } else {
    charts.forEach((c) => c?.redraw());
  }

  /* After the paint, not in it: ninety small simulations are a few hundred
     milliseconds the scoreboard shouldn't wait on. Only the new moments are
     drawn; the rest are remembered. */
  setTimeout(() => {
    M.replayed = replay();
    charts[5]?.redraw();
  }, 0);
  return D.status;
}

let status = paint(await fetchAll());

/* The archive-backed context, once: it doesn't move during a game. */
Promise.all([loadHistory().catch(() => null), loadPositions().catch(() => null)]).then(([h, p]) => {
  season.history = h; season.positions = p;
  if (M.a) seasonCard();
});

/* Self-pacing, as /live/. A replayed week is history and is left alone. */
if (!ASK || ASK >= status?.week) {
  (async function loop() {
    for (;;) {
      await new Promise((r) => setTimeout(r, status?.mode === "live" ? POLL.live : POLL.rest));
      try { status = paint(await fetchAll()); } catch (e) { console.error(e); }
    }
  })();
}
