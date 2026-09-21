import { ownerColor, ownerTag, loadJSON, fmt, fail, parseStamp } from "./app.js";

const d3 = globalThis.d3;

const [champs, seasons] = await Promise.all([
  loadJSON("/archive/champions.json"),
  loadJSON("/archive/seasons.json"),
]).catch((e) => { fail("#tiles", e); throw e; });

/* ── live strip ──────────────────────────────────────────────────────────
   The updater writes /data/*.json. Until it exists (or if the Pi is down)
   the page simply omits this section rather than showing a broken panel. */

try {
  const [status, live] = await Promise.all([
    loadJSON("/data/status.json", { fresh: true }),
    loadJSON("/data/live.json", { fresh: true }).catch(() => null),
  ]);
  const line = document.getElementById("status-line");
  if (status.status === "sleep" || status.status === "offseason") {
    // `updated` is the loop's heartbeat and moves every few minutes all winter;
    // `changed` is when a number last actually moved, which is what this line
    // has always meant. Raw ISO with an offset was never for reading, either.
    const at = parseStamp(status.changed ?? status.updated);
    line.textContent = at ? `Offseason · last updated ${fmt.span(Date.now() - at)} ago`
                          : "Offseason";
  } else {
    line.textContent = `${status.season} · week ${status.week}`;
  }

  if (Array.isArray(live) && live.length) {
    // Before kickoff every score is 0, so the projection is the only number
    // worth showing; once anyone has scored, the score is.
    const started = d3.sum(live, (d) => d.totalPointsLive) > 0;
    const allFinal = started &&
      live.every((d) => d.totalProjectedPointsLive - d.totalPointsLive < 0.01);
    const num = (d) => fmt.pts(started ? d.totalPointsLive : d.totalProjectedPointsLive);

    const games = [...d3.group(live, (d) => d.matchupId)]
      .sort((a, b) => a[0] - b[0])
      .map(([, pair]) => [...pair].sort((x, y) =>
        y.totalPointsLive - x.totalPointsLive ||
        y.totalProjectedPointsLive - x.totalProjectedPointsLive));

    const chip = (d) => ownerTag(d.abbrev);

    document.getElementById("live-cards").innerHTML = games.map(([a, b]) => `
      <div style="display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:.75rem;padding:.55rem 0;border-bottom:1px solid var(--border-lo)">
        <span style="display:flex;align-items:center;gap:.6rem">${chip(a)}<span class="num" style="font-weight:700">${num(a)}</span></span>
        <span style="color:var(--dim);font-size:.7rem;letter-spacing:.08em">${allFinal ? "FINAL" : "VS"}</span>
        <span style="display:flex;align-items:center;gap:.6rem;justify-content:flex-end"><span class="num" style="color:var(--muted)">${num(b)}</span>${chip(b)}</span>
      </div>`).join("") +
      `<p style="margin-top:.9rem;font-size:.85rem"><a href="/live/">Full scoreboard →</a></p>`;

    document.getElementById("live-strip").hidden = false;
  }
} catch {
  // no updater yet -- leave the eyebrow as the league name and the strip hidden
}

/* ── reigning champion ──────────────────────────────────────────────────── */

const latest = champs.reduce((a, b) => (b.seasonId > a.seasonId ? b : a));
const latestRow = seasons.find((s) => s.seasonId === latest.seasonId && s.abbrev === latest.champion);

document.getElementById("champ-card").innerHTML = `
  <div style="display:flex;align-items:center;gap:1.25rem;flex-wrap:wrap">
    <div style="width:4px;align-self:stretch;min-height:56px;border-radius:2px;background:${ownerColor(latest.champion)}"></div>
    <div>
      <div style="font-family:var(--display);font-weight:800;font-size:2.1rem;letter-spacing:-.02em;line-height:1.1">${latest.champion}</div>
      <div style="color:var(--muted);font-size:.87rem">${latest.seasonId} champion · beat ${latest.runnerUp} by ${fmt.pts(latest.titleMargin)}</div>
    </div>
    <div style="margin-left:auto;text-align:right;color:var(--muted);font-size:.85rem">
      <div><span class="num" style="color:var(--fg);font-weight:600">${fmt.rec(latestRow.wins, latestRow.losses, latestRow.ties)}</span> regular season</div>
      <div><span class="num" style="color:var(--fg);font-weight:600">${fmt.int(latestRow.pointsFor)}</span> points for</div>
    </div>
  </div>`;

/* ── tiles ──────────────────────────────────────────────────────────────── */

const years = [...new Set(seasons.map((d) => d.seasonId))].sort();
const titleCounts = [...d3.rollup(champs, (v) => v.length, (d) => d.champion)]
  .sort((a, b) => b[1] - a[1]);

const tile = (k, v, n) =>
  `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="n">${n}</div></div>`;

document.getElementById("tiles").innerHTML = [
  tile("Seasons", years.length, `${years[0]}–${years.at(-1)}`),
  tile("Games", fmt.int(d3.sum(seasons, (d) => d.games) / 2), "regular season"),
  tile("Points scored", fmt.int(d3.sum(seasons, (d) => d.pointsFor)), "by everyone, ever"),
  // three owners are tied on titles; naming just the first would be arbitrary
  tile("Most titles", titleCounts[0][1],
       titleCounts.filter((t) => t[1] === titleCounts[0][1]).map((t) => t[0]).join(", ")),
].join("");

/* ── title roll ─────────────────────────────────────────────────────────── */

document.getElementById("champs").innerHTML =
  `<thead><tr><th>Season</th><th>Champion</th><th>Runner-up</th><th>Margin</th></tr></thead><tbody>` +
  [...champs].sort((a, b) => b.seasonId - a.seasonId).map((c) => `<tr>
    <td class="num">${c.seasonId}</td>
    <td>${ownerTag(c.champion)}</td>
    <td>${ownerTag(c.runnerUp)}</td>
    <td class="num">${fmt.pts(c.titleMargin)}</td>
  </tr>`).join("") + "</tbody>";
