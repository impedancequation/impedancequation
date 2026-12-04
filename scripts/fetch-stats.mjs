// scripts/fetch-stats.mjs
//
// Builds the live SVGs for the profile README:
//   1. assets/telemetry.svg (+ dark/)       language bars, monthly activity line, counters
//   2. assets/github-stats.svg (+ dark/)    stars, commits, PRs, issues, languages by repo
//   3. assets/rocket-shooter.svg            pixel rocket shooting at the days you contributed
//
// Live mode (GitHub Actions):
//   GITHUB_USERNAME=you GITHUB_TOKEN=xxx node scripts/fetch-stats.mjs
//
// Offline mode (render from a saved JSON, no network):
//   STATS_INPUT=assets/stats.seed.json node scripts/fetch-stats.mjs
//
// Templates live in assets/templates/ and are never overwritten.

import fs from "node:fs/promises";

const USERNAME = process.env.GITHUB_USERNAME;
const TOKEN = process.env.GITHUB_TOKEN;
const OFFLINE = process.env.STATS_INPUT;

const API = "https://api.github.com";
const GRAPHQL_API = "https://api.github.com/graphql";
const MAX_LANGUAGE_ROWS = 5;
const MAX_SHOTS = 40; // the rocket never shoots more than this many days per loop

// ---------- data: live ----------

async function getAllRepos(headers) {
  let repos = [];
  for (let page = 1; ; page++) {
    const res = await fetch(
      `${API}/users/${USERNAME}/repos?per_page=100&page=${page}&type=owner`,
      { headers }
    );
    if (!res.ok) throw new Error(`Failed to fetch repos: ${res.status}`);
    const batch = await res.json();
    if (batch.length === 0) break;
    repos = repos.concat(batch);
  }
  return repos.filter((r) => !r.fork);
}

const LEVELS = {
  NONE: 0,
  FIRST_QUARTILE: 1,
  SECOND_QUARTILE: 2,
  THIRD_QUARTILE: 3,
  FOURTH_QUARTILE: 4,
};

async function graphql(query) {
  const res = await fetch(GRAPHQL_API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query }),
  });
  const json = await res.json();
  if (json.errors) {
    throw new Error(
      `GraphQL error: ${JSON.stringify(json.errors)}. If this is a permissions ` +
        `error, use a fine-grained token with read:user and pass it as GITHUB_TOKEN.`
    );
  }
  return json.data;
}

async function fetchLive() {
  if (!USERNAME || !TOKEN) {
    console.error("Missing GITHUB_USERNAME or GITHUB_TOKEN env vars.");
    process.exit(1);
  }
  const headers = {
    Authorization: `Bearer ${TOKEN}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  const repos = await getAllRepos(headers);
  const languageTotals = {};
  let totalStars = 0;
  for (const repo of repos) {
    totalStars += repo.stargazers_count || 0;
    const res = await fetch(`${API}/repos/${USERNAME}/${repo.name}/languages`, { headers });
    if (!res.ok) {
      console.warn(`  ! skipped ${repo.name} (${res.status})`);
      continue;
    }
    for (const [lang, bytes] of Object.entries(await res.json())) {
      languageTotals[lang] = (languageTotals[lang] || 0) + bytes;
    }
  }

  const to = new Date();
  const from = new Date(to);
  from.setFullYear(from.getFullYear() - 1);

  const data = await graphql(`
    query {
      user(login: "${USERNAME}") {
        pullRequests { totalCount }
        openIssues: issues(states: OPEN) { totalCount }
        closedIssues: issues(states: CLOSED) { totalCount }
        repositoriesContributedTo(first: 1, contributionTypes: [COMMIT, PULL_REQUEST, ISSUE]) { totalCount }
        contributionsCollection(from: "${from.toISOString()}", to: "${to.toISOString()}") {
          totalCommitContributions
          contributionCalendar {
            weeks { contributionDays { date contributionCount contributionLevel } }
          }
        }
      }
    }
  `);
  const u = data.user;
  const days = u.contributionsCollection.contributionCalendar.weeks
    .flatMap((w) => w.contributionDays)
    .map((d) => ({
      date: d.date,
      count: d.contributionCount,
      level: LEVELS[d.contributionLevel] ?? 0,
    }));

  return {
    repoCount: repos.length,
    totalStars,
    languageTotals,
    totalCommits: u.contributionsCollection.totalCommitContributions,
    totalPRs: u.pullRequests.totalCount,
    totalIssues: u.openIssues.totalCount + u.closedIssues.totalCount,
    contributedTo: u.repositoriesContributedTo.totalCount,
    days,
  };
}

// ---------- helpers ----------

const show = (v) => (v === null || v === undefined ? "—" : String(v));

function toPercentages(totals) {
  const total = Object.values(totals).reduce((a, b) => a + b, 0) || 1;
  const sorted = Object.entries(totals)
    .map(([lang, bytes]) => ({ lang, pct: Math.round((bytes / total) * 1000) / 10 }))
    .sort((a, b) => b.pct - a.pct);
  const top = sorted.slice(0, MAX_LANGUAGE_ROWS);
  const other =
    Math.round(sorted.slice(MAX_LANGUAGE_ROWS).reduce((s, l) => s + l.pct, 0) * 10) / 10;
  if (other > 0) top.push({ lang: "other", pct: other });
  return top;
}

function monthlyTotals(days) {
  const buckets = {};
  for (const d of days) {
    const m = d.date.slice(0, 7);
    buckets[m] = (buckets[m] || 0) + d.count;
  }
  return Object.keys(buckets)
    .sort()
    .map((m) => ({ month: m, count: buckets[m] }));
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

async function renderFromTemplate(templatePath, outputPath, replacements) {
  let svg = await fs.readFile(templatePath, "utf8");
  for (const [placeholder, value] of Object.entries(replacements)) {
    svg = svg.replaceAll(placeholder, value);
  }
  const dir = outputPath.split("/").slice(0, -1).join("/") || ".";
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(outputPath, svg);
  console.log(`Wrote ${outputPath}`);
}

// ---------- telemetry + github stats ----------

function languageRowsTelemetry(languages) {
  const MAX_BAR = 220;
  const top = Math.max(...languages.map((l) => l.pct));
  let out = "";
  languages.forEach(({ lang, pct }, i) => {
    const w = Math.max(4, Math.round((pct / top) * MAX_BAR));
    const yLabel = 108 + i * 38;
    out += `    <text fill="var(--bone)" x="48" y="${yLabel}">${lang.toLowerCase()}</text><rect class="bar g${i + 1}" x="48" y="${yLabel + 8}" width="${w}" height="6" fill="${i === 0 ? "var(--accent)" : "var(--bone)"}"/><text fill="var(--muted)" x="${48 + w + 10}" y="${yLabel + 15}" font-size="10">${pct}%</text>\n`;
  });
  return out.trim();
}

function languageBarsStatsPanel(languages) {
  const MAX_BAR = 270;
  const top = Math.max(...languages.map((l) => l.pct));
  let out = "";
  languages.forEach(({ lang, pct }, i) => {
    const w = Math.max(4, Math.round((pct / top) * MAX_BAR));
    const y = 105 + i * 36;
    const yRect = 94 + i * 36;
    out += `    <text x="548" y="${y}" font-size="10">${lang.toUpperCase()}</text><rect class="bar" x="660" y="${yRect}" width="${MAX_BAR}" height="12"/><rect class="fill ${i === 0 ? "grow" : `grow g${i + 1}`}" x="660" y="${yRect}" width="${w}" height="12"/>\n`;
  });
  return out.trim();
}

function sparkline(monthly) {
  const X0 = 392, X1 = 656, Y0 = 252, Y1 = 92;
  const max = Math.max(1, ...monthly.map((m) => m.count));
  const step = monthly.length > 1 ? (X1 - X0) / (monthly.length - 1) : 0;
  const pts = monthly.map((m, i) => [
    Math.round(X0 + i * step),
    Math.round(Y0 - (m.count / max) * (Y0 - Y1)),
  ]);
  let svg = `    <polyline class="spark" points="${pts.map((p) => p.join(",")).join(" ")}" stroke="var(--accent)" stroke-width="1.5" fill="none"/>\n`;
  pts.forEach(([x, y], i) => {
    const last = i === pts.length - 1;
    if (last) {
      svg += `    <circle class="ping" cx="${x}" cy="${y}" r="4" stroke="var(--accent)" fill="none" style="transform-origin:${x}px ${y}px"/>\n`;
    }
    svg += `    <circle class="dot" cx="${x}" cy="${y}" r="${last ? 3 : 2.5}" fill="${last ? "var(--accent)" : "var(--bone)"}" style="animation-delay:${(1 + i * 0.15).toFixed(2)}s"/>\n`;
  });
  const labelIdx = [0, Math.floor((pts.length - 1) / 2), pts.length - 1];
  const labels = labelIdx
    .map((i, k) => {
      const [yy, mm] = monthly[i].month.split("-");
      const anchor = k === 0 ? "start" : k === 2 ? "end" : "middle";
      return `<text fill="var(--dim)" class="mono" x="${pts[i][0]}" y="272" font-size="9.5" letter-spacing="1.5" text-anchor="${anchor}">${MONTHS[Number(mm) - 1]} '${yy.slice(2)}</text>`;
    })
    .join("\n    ");
  return { svg: svg.trimEnd(), labels };
}

// ---------- rocket shooter ----------

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const f = (n) => Number(n.toFixed(4));
const DAY = 86400000;

function buildRocket(days, totalContributions) {
  const W = 1000, MARGIN = 24, GAP = 4;
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const first = new Date(sorted[0].date + "T00:00:00Z");
  const startSunday = first.getTime() - first.getUTCDay() * DAY;
  const cells = sorted.map((d) => {
    const t = new Date(d.date + "T00:00:00Z");
    return { ...d, col: Math.floor((t.getTime() - startSunday) / (7 * DAY)), row: t.getUTCDay() };
  });
  const cols = Math.max(...cells.map((c) => c.col)) + 1;
  const pitch = (W - 2 * MARGIN) / cols;
  const size = pitch - GAP;
  const gridTop = 68;
  const gridBottom = gridTop + 7 * pitch - GAP;
  const cx = (c) => MARGIN + c * pitch + size / 2;
  const cellX = (c) => MARGIN + c * pitch;
  const cellY = (r) => gridTop + r * pitch;

  const rocketTop = Math.round(gridBottom + 40);
  const H = rocketTop + 56;
  const bulletY0 = rocketTop - 10;

  // targets: every lit day (capped), shot left to right, bottom cell of a column first
  let lit = cells.filter((c) => c.level > 0);
  if (lit.length > MAX_SHOTS) {
    lit = [...lit].sort((a, b) => b.count - a.count || a.date.localeCompare(b.date)).slice(0, MAX_SHOTS);
  }
  const targets = lit.sort((a, b) => a.col - b.col || b.row - a.row);
  const litSet = new Set(targets.map((t) => t.date));

  // timeline (seconds)
  const startX = f(cx(Math.min(2, cols - 1)));
  let t = 0.8;
  let curX = startX;
  const rocketKeys = [[0, startX]];
  const shots = [];
  for (const tg of targets) {
    const x = f(cx(tg.col));
    const dcols = Math.abs(x - curX) / pitch;
    const move = dcols === 0 ? 0 : Math.min(0.9, 0.2 + 0.012 * dcols);
    const arrive = t + move;
    const fire = arrive + 0.06;
    const dist = bulletY0 - (cellY(tg.row) + size);
    const hit = fire + 0.05 + dist / 650;
    if (move > 0) {
      rocketKeys.push([t, curX]);
      rocketKeys.push([arrive, x]);
    }
    shots.push({ tg, x, fire, hit, dist });
    t = fire + 0.1;
    curX = x;
  }
  const lastHit = shots.length ? shots[shots.length - 1].hit : 0;
  const returnStart = shots.length ? lastHit + 1.4 : 0;
  const T = shots.length ? returnStart + 1.1 : 8;
  if (shots.length) {
    rocketKeys.push([returnStart - 0.0001, curX]);
    rocketKeys.push([returnStart + 0.9, startX]);
  } else {
    rocketKeys.push([T / 2, f(cx(cols - 3))]);
  }
  rocketKeys.push([T, startX]);
  const pc = (sec) => f(Math.min(100, Math.max(0, (sec / T) * 100)));
  const EPS = 0.002;

  // css
  let css = `
    .mono{font-family:ui-monospace,"SFMono-Regular","SF Mono",Menlo,Consolas,"Liberation Mono",monospace}
    .cap{font-size:11px;letter-spacing:2.5px;fill:#8b949e}
    .mo{font-size:9px;letter-spacing:1px;fill:#6e7681}
    .L1{fill:#0e4429}.L2{fill:#006d32}.L3{fill:#26a641}.L4{fill:#39d353}
    .bul,.exp{opacity:0}
    .bul{fill:#79c0ff}
    .star{animation:tw 3.6s ease-in-out infinite}
    @keyframes tw{0%,100%{opacity:.25}50%{opacity:.95}}
    .flame{transform-box:fill-box;transform-origin:50% 0;animation:fl .18s steps(2) infinite}
    @keyframes fl{0%{transform:scaleY(1)}100%{transform:scaleY(.55)}}
    .rk{animation:rk ${f(T)}s linear infinite;transform:translateX(${startX}px)}
    @keyframes rk{${rocketKeys
      .map(([s, x]) => `${pc(s)}%{transform:translateX(${x}px);animation-timing-function:cubic-bezier(.45,0,.2,1)}`)
      .join("")}}`;
  shots.forEach((s, i) => {
    const hit = s.hit, fire = s.fire;
    css += `
    .c${i}{animation:c${i} ${f(T)}s linear infinite}
    @keyframes c${i}{0%,${pc(hit)}%{opacity:1}${pc(hit + EPS)}%,${pc(returnStart)}%{opacity:0}${pc(returnStart + 0.6)}%,100%{opacity:1}}
    .b${i}{animation:b${i} ${f(T)}s linear infinite}
    @keyframes b${i}{0%,${pc(fire)}%{opacity:0;transform:translateY(0)}${pc(fire + EPS)}%{opacity:1;transform:translateY(0)}${pc(hit)}%{opacity:1;transform:translateY(${f(-s.dist)}px)}${pc(hit + EPS)}%,100%{opacity:0;transform:translateY(${f(-s.dist)}px)}}
    .x${i}{transform-box:fill-box;transform-origin:center;animation:x${i} ${f(T)}s linear infinite}
    @keyframes x${i}{0%,${pc(hit)}%{opacity:0;transform:scale(.4)}${pc(hit + EPS)}%{opacity:1;transform:scale(.6)}${pc(hit + 0.4)}%{opacity:0;transform:scale(2.3)}100%{opacity:0;transform:scale(2.3)}}`;
  });
  css += `
    @media (prefers-reduced-motion:reduce){.rk,.star,.flame,.an{animation:none!important}}`;

  // months row: label the first column of each month, skipping labels that would touch
  const labels = [];
  let lastMonth = -1;
  for (let c = 0; c < cols; c++) {
    const day = cells.find((d) => d.col === c);
    if (!day) continue;
    const m = Number(day.date.slice(5, 7)) - 1;
    if (m !== lastMonth) {
      const prev = labels[labels.length - 1];
      if (prev && c - prev.col < 3) {
        if (prev.col === 0) labels.pop(); // drop a one-week sliver at the very start
        else { lastMonth = m; continue; }
      }
      labels.push({ col: c, m });
    }
    lastMonth = m;
  }
  const monthsSvg = labels
    .map((l) => `<text class="mono mo" x="${f(cellX(l.col))}" y="${gridTop - 8}">${MONTHS[l.m]}</text>`)
    .join("");

  // stars
  const rnd = mulberry32(7);
  let stars = "";
  for (let i = 0; i < 34; i++) {
    const inMargin = rnd() < 0.3;
    const x = inMargin ? (rnd() < 0.5 ? 6 + rnd() * 12 : W - 18 + rnd() * 12) : 30 + rnd() * (W - 60);
    const y = inMargin ? 40 + rnd() * (H - 50) : gridBottom + 12 + rnd() * (H - gridBottom - 22);
    stars += `<rect class="star" x="${f(x)}" y="${f(y)}" width="${rnd() < 0.25 ? 2 : 1.5}" height="${rnd() < 0.25 ? 2 : 1.5}" fill="#c9d1d9" style="animation-delay:${f(rnd() * 3.6)}s"/>`;
  }

  // grid
  const base = cells
    .map((c) => `<rect x="${f(cellX(c.col))}" y="${f(cellY(c.row))}" width="${f(size)}" height="${f(size)}" rx="2"/>`)
    .join("");
  const staticLit = cells
    .filter((c) => c.level > 0 && !litSet.has(c.date))
    .map((c) => `<rect class="L${c.level}" x="${f(cellX(c.col))}" y="${f(cellY(c.row))}" width="${f(size)}" height="${f(size)}" rx="2"/>`)
    .join("");
  const animLit = shots
    .map((s, i) => `<rect class="L${s.tg.level} c${i} an" x="${f(cellX(s.tg.col))}" y="${f(cellY(s.tg.row))}" width="${f(size)}" height="${f(size)}" rx="2"/>`)
    .join("");
  const bullets = shots
    .map((s, i) => `<rect class="bul b${i} an" x="${f(s.x - 1.5)}" y="${bulletY0}" width="3" height="9" rx="1"/>`)
    .join("");
  const explosions = shots
    .map((s, i) => {
      const x = cellX(s.tg.col), y = cellY(s.tg.row);
      return `<g><rect class="exp x${i} an" x="${f(x - 2)}" y="${f(y - 2)}" width="${f(size + 4)}" height="${f(size + 4)}" rx="3" fill="#f0883e"/><rect class="exp x${i} an" x="${f(x + size * 0.2)}" y="${f(y + size * 0.2)}" width="${f(size * 0.6)}" height="${f(size * 0.6)}" fill="#f2cc60"/></g>`;
    })
    .join("");

  // rocket sprite (pixel art, 3px blocks, centred on x = 0)
  const SPRITE = [
    "....W....",
    "...WWW...",
    "...BWB...",
    "...BBB...",
    "..BBWBB..",
    "..BBBBB..",
    "D.BBBBB.D",
    "DDBBBBBDD",
    "DD.BBB.DD",
  ];
  const COLORS = { W: "#e6edf3", B: "#58a6ff", D: "#1f6feb" };
  let sprite = "";
  SPRITE.forEach((row, r) => {
    [...row].forEach((ch, c) => {
      if (ch !== ".") sprite += `<rect x="${-13.5 + c * 3}" y="${rocketTop + r * 3}" width="3" height="3" fill="${COLORS[ch]}"/>`;
    });
  });
  const fy = rocketTop + SPRITE.length * 3;
  const flame = `<g class="flame"><rect x="-4.5" y="${fy}" width="9" height="3" fill="#f0883e"/><rect x="-3" y="${fy + 3}" width="6" height="3" fill="#f0883e"/><rect x="-1.5" y="${fy + 6}" width="3" height="3" fill="#f2cc60"/></g>`;

  const litDays = cells.filter((c) => c.level > 0).length;
  return `<svg viewBox="0 0 ${W} ${H}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Pixel rocket shooting at the days with GitHub contributions over the last 12 months">
  <style>${css}
  </style>
  <rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="8" fill="#0d1117" stroke="#30363d"/>
  <g>${stars}</g>
  <text class="mono cap" x="${MARGIN}" y="30">CONTRIBUTION TELEMETRY · LAST 12 MONTHS</text>
  <text class="mono cap" x="${W - MARGIN}" y="30" text-anchor="end">${totalContributions} CONTRIBUTIONS · ${litDays} ACTIVE DAYS</text>
  ${monthsSvg}
  <g fill="#161b22">${base}</g>
  <g>${staticLit}${animLit}</g>
  <g>${explosions}</g>
  <g>${bullets}</g>
  <g class="rk">${sprite}${flame}</g>
</svg>
`;
}

// ---------- main ----------

async function main() {
  const stats = OFFLINE ? JSON.parse(await fs.readFile(OFFLINE, "utf8")) : await fetchLive();
  const languages = toPercentages(stats.languageTotals);
  const monthly = monthlyTotals(stats.days);
  const total = stats.days.reduce((s, d) => s + d.count, 0);

  if (!OFFLINE) {
    await fs.mkdir("assets", { recursive: true });
    await fs.writeFile(
      "assets/stats.json",
      JSON.stringify({ generatedAt: new Date().toISOString(), ...stats, languages, monthly }, null, 2)
    );
  }

  const spark = sparkline(monthly);
  for (const mode of ["light", "dark"]) {
    await renderFromTemplate(
      `assets/templates/telemetry-${mode}.template.svg`,
      mode === "light" ? "assets/telemetry.svg" : "assets/dark/telemetry.svg",
      {
        "<!-- LANGUAGE_ROWS -->": languageRowsTelemetry(languages),
        "<!-- SPARK -->": spark.svg,
        "<!-- SPARK_LABELS -->": spark.labels,
        "{{SPARK_TOTAL}}": String(total),
        "{{REPO_COUNT}}": show(stats.repoCount),
      }
    );
    await renderFromTemplate(
      `assets/templates/github-stats-${mode}.template.svg`,
      mode === "light" ? "assets/github-stats.svg" : "assets/dark/github-stats.svg",
      {
        "{{TOTAL_STARS}}": show(stats.totalStars),
        "{{TOTAL_COMMITS}}": show(stats.totalCommits),
        "{{TOTAL_PRS}}": show(stats.totalPRs),
        "{{TOTAL_ISSUES}}": show(stats.totalIssues),
        "{{CONTRIBUTED_TO}}": show(stats.contributedTo),
        "<!-- LANGUAGE_BAR_ROWS -->": languageBarsStatsPanel(languages),
      }
    );
  }

  await fs.writeFile("assets/rocket-shooter.svg", buildRocket(stats.days, total));
  console.log("Wrote assets/rocket-shooter.svg");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
