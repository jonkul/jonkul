// Draws a GitHub-style activity grid of the prompts I typed into Claude Code.
// Green days: counted from the local session logs (~/.claude/projects/*/*.jsonl).
// Blue days: estimated from my commits, for days before the logs were kept.
// Only one number per day goes public: no repo names, no prompt text.
// Works on several computers: each one saves its own counts in data/<name>.json, and the graph adds them up.
// A new computer needs a name once:  git config promptactivity.computer <name>
//   node scripts/update.mjs          rebuild prompt-activity.svg
//   node scripts/update.mjs --push   get the other computers' counts, rebuild, commit and push if it changed
//   add --log to write the output to update.log (used by the daily Windows task)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const self = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOGS = path.join(os.homedir(), '.claude', 'projects');
const REPOS = process.env.REPOS_ROOT || 'E:/Misc/Repositories'; // repos sit at REPOS/<year>/<name>
// Claude Code kept logs for 30 days until 2026-12-06, so before this day the logs have gaps.
const LOGS_COMPLETE_FROM = '2026-11-06';
const FALLBACK_RATIO = 1.38;
const DATA = path.join(self, 'data');
const git = (...a) => execFileSync('git', ['-C', self, ...a], { encoding: 'utf8' });

// The name is public, so it is chosen by hand and never taken from the computer.
function computerName() {
  let name = '';
  try { name = git('config', 'promptactivity.computer').trim(); } catch { /* not set */ }
  // The first computer, the one with the repos on E:, needs no setup.
  if (!name && fs.existsSync('E:/Misc/Repositories')) name = 'main';
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Name this computer first: git config promptactivity.computer <name> (a-z, 0-9 and -)');
  return name;
}

// Lines that sit in the log as "user" but were not typed by me.
const notTyped = /^\s*(<local-command-stdout>|<local-command-stderr>|<command-message>|<task-notification>|<system-reminder>|Caveat:|\[Request interrupted)/;

const key = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// Claude Code names a project's log folder after its path: E:\a\b -> e--a-b
const folderOf = (p) => path.resolve(p).replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();

function typedText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.some((c) => c.type === 'tool_result')) return null;
  // The desktop app can put its own block before the typed one, so check each block.
  const t = content.filter((c) => c.type === 'text' && !notTyped.test(c.text)).map((c) => c.text).join('\n');
  return t || (content.some((c) => c.type === 'image') ? '[image]' : null);
}

// { folder: { day: prompts } }
async function promptsByFolder() {
  const out = {};
  const seen = new Set();
  for (const dir of fs.readdirSync(LOGS)) {
    const full = path.join(LOGS, dir);
    if (!fs.statSync(full).isDirectory()) continue;
    const days = (out[dir.toLowerCase()] = {});
    // Top-level files only: subfolders hold helper-agent logs.
    for (const f of fs.readdirSync(full)) {
      if (!f.endsWith('.jsonl')) continue;
      const rl = readline.createInterface({ input: fs.createReadStream(path.join(full, f)) });
      for await (const line of rl) {
        if (!line.includes('"type":"user"')) continue;
        let j;
        try { j = JSON.parse(line); } catch { continue; }
        if (j.type !== 'user' || j.isMeta || j.isSidechain || j.isCompactSummary || j.isVisibleInTranscriptOnly) continue;
        if (!j.timestamp || (j.uuid && seen.has(j.uuid))) continue;
        if (j.uuid) seen.add(j.uuid);
        const t = typedText(j.message?.content);
        if (!t || notTyped.test(t)) continue;
        const k = key(new Date(j.timestamp));
        days[k] = (days[k] || 0) + 1;
      }
    }
  }
  return out;
}

// [{ folder, days: { day: commits } }], human commits only, this repo left out.
function commitsByRepo() {
  const out = [];
  if (!fs.existsSync(REPOS)) return out;
  for (const group of fs.readdirSync(REPOS)) {
    const g = path.join(REPOS, group);
    if (!fs.statSync(g).isDirectory()) continue;
    for (const name of fs.readdirSync(g)) {
      const r = path.join(g, name);
      if (!fs.existsSync(path.join(r, '.git')) || path.resolve(r) === self) continue;
      let log = '';
      try {
        log = execFileSync('git', ['-C', r, 'log', '--no-merges', '--date=format-local:%Y-%m-%d', '--format=%ad|%an'], { encoding: 'utf8' });
      } catch { continue; }
      const days = {};
      for (const l of log.split('\n')) {
        const [d, a] = l.split('|');
        if (!d || /\[bot\]/.test(a)) continue;
        days[d] = (days[d] || 0) + 1;
      }
      out.push({ folder: folderOf(r), days });
    }
  }
  return out;
}

async function collect() {
  const prompts = await promptsByFolder();
  const repos = commitsByRepo();
  const logged = {};
  for (const days of Object.values(prompts)) for (const [d, n] of Object.entries(days)) logged[d] = (logged[d] || 0) + n;

  // Prompts per commit, from repo-days that have both logged prompts and commits.
  let P = 0, C = 0;
  for (const r of repos) {
    const p = prompts[r.folder] || {};
    for (const [d, c] of Object.entries(r.days)) if (p[d]) { P += p[d]; C += c; }
  }
  const ratio = C >= 100 ? P / C : FALLBACK_RATIO;

  // Estimate only where a repo had commits but no logged prompts, before the logs are complete.
  const estimated = {};
  for (const r of repos) {
    const p = prompts[r.folder] || {};
    for (const [d, c] of Object.entries(r.days)) {
      if (d < LOGS_COMPLETE_FROM && !p[d]) estimated[d] = (estimated[d] || 0) + c * ratio;
    }
  }
  return { logged, estimated, ratio, hasRepos: repos.length > 0 };
}

const sorted = (days) => Object.fromEntries(Object.entries(days).sort(([a], [b]) => (a < b ? -1 : 1)));

// Saves this computer's counts, then adds up the files of all computers.
function combine(name, fresh) {
  fs.mkdirSync(DATA, { recursive: true });
  const file = path.join(DATA, `${name}.json`);
  const mine = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { logged: {}, estimated: {} };
  // Claude Code deletes old logs, so a day never goes below what was counted before.
  for (const [d, n] of Object.entries(fresh.logged)) mine.logged[d] = Math.max(n, mine.logged[d] || 0);
  if (fresh.hasRepos) {
    mine.ratio = fresh.ratio;
    mine.estimated = Object.fromEntries(Object.entries(fresh.estimated).map(([d, n]) => [d, Math.round(n)]).filter(([, n]) => n));
  }
  mine.logged = sorted(mine.logged);
  mine.estimated = sorted(mine.estimated);
  fs.writeFileSync(file, JSON.stringify(mine, null, 1) + '\n');

  const all = { logged: {}, estimated: {}, ratio: FALLBACK_RATIO };
  for (const f of fs.readdirSync(DATA).filter((x) => x.endsWith('.json'))) {
    const d = JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
    for (const [k, n] of Object.entries(d.logged)) all.logged[k] = (all.logged[k] || 0) + n;
    // Clones of one repo on two computers hold the same commits, so take the larger estimate, not the sum.
    for (const [k, n] of Object.entries(d.estimated)) all.estimated[k] = Math.max(n, all.estimated[k] || 0);
    if (d.ratio) all.ratio = d.ratio;
  }
  return all;
}

// GitHub's dark colours: BRIGHTER means more (Jon's rule). Green = logged, blue = estimated.
const THEME = {
  card: '#0d1117', empty: '#151b23', logged: ['#033a16', '#196c2e', '#2ea043', '#56d364'], estimated: ['#0c2d6b', '#1158c7', '#388bfd', '#79c0ff'],
  text: '#f0f6fc', muted: '#9198a1', edge: 'rgba(240,246,252,0.06)',
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CELL = 10, STEP = 13, LEFT = 30, TOP = 44;
const fmt = (n) => Math.round(n).toLocaleString('en-US');

const FULL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');

// GitHub's wording: "56 contributions on November 1st."
function tipText(x) {
  const when = `on ${FULL_MONTHS[x.d.getMonth()]} ${ordinal(x.d.getDate())}`;
  const s = x.n === 1 ? '' : 's';
  if (x.n === 0) return `No prompts ${when}.`;
  if (!x.est) return `${x.n} prompt${s} ${when}.`;
  if (!x.real) return `About ${x.n} prompt${s} ${when}, estimated from commits.`;
  return `About ${x.n} prompt${s} ${when}: ${x.real} logged, about ${x.est} estimated from commits.`;
}

function quantile(sorted, q) {
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

function draw({ logged, estimated, ratio }, today) {
  const c = THEME;
  // 53 columns, Sunday on top, the last column is this week.
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay() - 52 * 7);
  const cells = [];
  for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) {
    const k = key(d);
    const real = logged[k] || 0, est = Math.round(estimated[k] || 0);
    cells.push({ k, week: Math.round((d - start) / 864e5 / 7 - d.getDay() / 7), dow: d.getDay(), real, est, n: real + est, d: new Date(d) });
  }
  const sumReal = cells.reduce((s, x) => s + x.real, 0);
  const sumEst = cells.reduce((s, x) => s + x.est, 0);
  const shown = cells.filter((x) => x.n > 0).map((x) => x.n).sort((a, b) => a - b);
  const cuts = shown.length ? [quantile(shown, 0.25), quantile(shown, 0.5), quantile(shown, 0.75)] : [1, 2, 3];
  const level = (n) => (n <= cuts[0] ? 0 : n <= cuts[1] ? 1 : n <= cuts[2] ? 2 : 3);

  const width = LEFT + 53 * STEP;
  const height = TOP + 7 * STEP + 44;
  const PAD = 16;
  const font = `font-family="-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans',Helvetica,Arial,sans-serif"`;
  const head = sumEst ? `About ${fmt(sumReal + sumEst)} prompts to Claude Code in the last year` : `${fmt(sumReal)} prompts to Claude Code in the last year`;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width + 2 * PAD}" height="${height + 2 * PAD}" viewBox="0 0 ${width + 2 * PAD} ${height + 2 * PAD}" ${font} role="img" aria-labelledby="t">`);
  out.push(`<title id="t">${head}: ${fmt(sumReal)} logged, about ${fmt(sumEst)} estimated from commits</title>`);
  // Its own dark card, so brighter always means more, on a light or dark GitHub page.
  out.push(`<rect width="${width + 2 * PAD}" height="${height + 2 * PAD}" rx="6" fill="${c.card}"/>`);
  out.push(`<g transform="translate(${PAD} ${PAD})">`);
  out.push(`<text x="0" y="14" font-size="14" fill="${c.text}">${head}</text>`);

  let lastMonth = -1, lastX = -99;
  for (const x of cells) {
    if (x.dow !== 0 && x !== cells[0]) continue;
    const m = x.d.getMonth();
    const px = LEFT + x.week * STEP;
    if (m !== lastMonth && px - lastX >= 3 * STEP && px + 26 <= width) {
      out.push(`<text x="${px}" y="${TOP - 7}" font-size="11" fill="${c.muted}">${MONTHS[m]}</text>`);
      lastX = px;
    }
    lastMonth = m;
  }
  for (const [dow, label] of [[1, 'Mon'], [3, 'Wed'], [5, 'Fri']]) {
    out.push(`<text x="0" y="${TOP + dow * STEP + 9}" font-size="11" fill="${c.muted}">${label}</text>`);
  }
  for (const x of cells) {
    // A day takes the colour of whichever part is bigger.
    const fill = x.n === 0 ? c.empty : (x.est > x.real ? c.estimated : c.logged)[level(x.n)];
    const tip = tipText(x);
    out.push(`<rect class="day" data-tip="${tip}" x="${LEFT + x.week * STEP}" y="${TOP + x.dow * STEP}" width="${CELL}" height="${CELL}" rx="2" fill="${fill}" stroke="${c.edge}"><title>${tip}</title></rect>`);
  }

  // Legend: one row per colour, Less/More on the right like GitHub.
  const rows = [
    [c.logged, `Logged: ${fmt(sumReal)} prompts in Claude Code's local logs`],
    [c.estimated, `Estimated: about ${fmt(sumEst)}, from commits on days without logs (${ratio.toFixed(2)} prompts per commit)`],
  ];
  rows.forEach(([ramp, label], i) => {
    const y = TOP + 7 * STEP + 16 + i * 18;
    ramp.forEach((col, j) => out.push(`<rect x="${LEFT + j * STEP}" y="${y - 9}" width="${CELL}" height="${CELL}" rx="2" fill="${col}" stroke="${c.edge}"/>`));
    out.push(`<text x="${LEFT + 4 * STEP + 4}" y="${y}" font-size="11" fill="${c.muted}">${label}</text>`);
  });
  const by = TOP + 7 * STEP + 16;
  const lx = width - 5 * STEP - 30;
  out.push(`<text x="${lx - 6}" y="${by}" font-size="11" fill="${c.muted}" text-anchor="end">Less</text>`);
  [c.empty, ...c.logged].forEach((col, i) => out.push(`<rect x="${lx + i * STEP}" y="${by - 9}" width="${CELL}" height="${CELL}" rx="2" fill="${col}" stroke="${c.edge}"/>`));
  out.push(`<text x="${lx + 5 * STEP + 3}" y="${by}" font-size="11" fill="${c.muted}">More</text>`);
  out.push('</g>');
  out.push('</svg>');
  return { svg: out.join('\n') + '\n', sumReal, sumEst };
}

// --log: append output to update.log (the daily task has no console).
if (process.argv.includes('--log')) {
  const file = path.join(self, 'update.log');
  console.log = (...a) => fs.appendFileSync(file, a.join(' ') + '\n');
  process.on('uncaughtException', (e) => { console.log(`${new Date().toISOString()} ERROR ${e.stack || e}`); process.exit(1); });
}

const name = computerName();
const push = process.argv.includes('--push');
if (push) {
  // The graph is redrawn below, so it never has to be merged by hand.
  git('checkout', '--', 'prompt-activity.svg');
  git('pull', '--rebase', '--autostash', '-X', 'theirs');
}
const data = combine(name, await collect());
const today = new Date();
const r = draw(data, today);
fs.writeFileSync(path.join(self, 'prompt-activity.svg'), r.svg);
const summary = `${r.sumReal} logged + ${r.sumEst} estimated (${data.ratio.toFixed(3)} prompts per commit)`;
console.log(`${new Date().toISOString()} ${summary}`);

if (push) {
  git('add', 'prompt-activity.svg', 'data');
  if (git('diff', '--cached', '--name-only').trim()) {
    git('commit', '-m', `chore: prompt activity ${key(today)}, ${r.sumReal} logged`);
    git('push');
    console.log('pushed');
  } else console.log('no change');
}
