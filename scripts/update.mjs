// Draws a GitHub-style activity grid of the prompts I typed into Claude Code.
// Reads the local session logs (~/.claude/projects/*/*.jsonl) and writes only
// one number per day: no repo names, no prompt text.
//   node scripts/update.mjs          rebuild the two SVGs
//   node scripts/update.mjs --push   rebuild, commit and push if they changed
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const logs = path.join(os.homedir(), '.claude', 'projects');

// Lines that sit in the log as "user" but were not typed by me.
const notTyped = /^\s*(<local-command-stdout>|<local-command-stderr>|<command-message>|<task-notification>|<system-reminder>|Caveat:|\[Request interrupted)/;

const key = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function typedText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.some((c) => c.type === 'tool_result')) return null;
  const t = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  return t || (content.some((c) => c.type === 'image') ? '[image]' : null);
}

async function countDays() {
  const days = {};
  const seen = new Set();
  for (const dir of fs.readdirSync(logs)) {
    const full = path.join(logs, dir);
    if (!fs.statSync(full).isDirectory()) continue;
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
  return days;
}

// GitHub's own contribution colours, empty first.
const THEMES = {
  light: { cells: ['#ebedf0', '#9be9a8', '#40c463', '#30a14e', '#216e39'], text: '#1f2328', muted: '#59636e', edge: 'rgba(31,35,40,0.06)' },
  dark: { cells: ['#151b23', '#033a16', '#196c2e', '#2ea043', '#56d364'], text: '#f0f6fc', muted: '#9198a1', edge: 'rgba(240,246,252,0.06)' },
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CELL = 10, STEP = 13, LEFT = 30, TOP = 44;

function quantile(sorted, q) {
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

function draw(days, theme, today) {
  const c = THEMES[theme];
  // 53 columns, Sunday on top, the last column is this week.
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay() - 52 * 7);
  const cells = [];
  for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) {
    const week = Math.round((d - start) / 864e5 / 7 - d.getDay() / 7);
    cells.push({ k: key(d), week, dow: d.getDay(), n: days[key(d)] || 0, d: new Date(d) });
  }
  const shown = cells.filter((x) => x.n > 0).map((x) => x.n).sort((a, b) => a - b);
  const total = shown.reduce((s, n) => s + n, 0);
  const cuts = shown.length ? [quantile(shown, 0.25), quantile(shown, 0.5), quantile(shown, 0.75)] : [1, 2, 3];
  const level = (n) => (n === 0 ? 0 : n <= cuts[0] ? 1 : n <= cuts[1] ? 2 : n <= cuts[2] ? 3 : 4);

  const width = LEFT + 53 * STEP;
  const height = TOP + 7 * STEP + 26;
  const font = `font-family="-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans',Helvetica,Arial,sans-serif"`;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${font} role="img" aria-labelledby="t">`);
  out.push(`<title id="t">${total.toLocaleString('en-US')} prompts to Claude Code in the last year</title>`);
  out.push(`<text x="0" y="14" font-size="14" fill="${c.text}">${total.toLocaleString('en-US')} prompts to Claude Code in the last year</text>`);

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
    const tip = `${x.n === 0 ? 'No' : x.n} prompt${x.n === 1 ? '' : 's'} on ${x.k}`;
    out.push(`<rect x="${LEFT + x.week * STEP}" y="${TOP + x.dow * STEP}" width="${CELL}" height="${CELL}" rx="2" fill="${c.cells[level(x.n)]}" stroke="${c.edge}"><title>${tip}</title></rect>`);
  }

  const by = TOP + 7 * STEP + 14;
  const first = Object.keys(days).sort()[0];
  out.push(`<text x="${LEFT}" y="${by}" font-size="11" fill="${c.muted}">Counted from local Claude Code logs, kept since ${first}</text>`);
  const lx = width - 5 * STEP - 30;
  out.push(`<text x="${lx - 6}" y="${by}" font-size="11" fill="${c.muted}" text-anchor="end">Less</text>`);
  c.cells.forEach((col, i) => out.push(`<rect x="${lx + i * STEP}" y="${by - 9}" width="${CELL}" height="${CELL}" rx="2" fill="${col}" stroke="${c.edge}"/>`));
  out.push(`<text x="${lx + 5 * STEP + 3}" y="${by}" font-size="11" fill="${c.muted}">More</text>`);
  out.push('</svg>');
  return { svg: out.join('\n') + '\n', total };
}

const days = await countDays();
const today = new Date();
let total = 0;
for (const theme of Object.keys(THEMES)) {
  const r = draw(days, theme, today);
  total = r.total;
  fs.writeFileSync(path.join(repo, `prompt-activity-${theme}.svg`), r.svg);
}
console.log(`${total} prompts in the last year`);

if (process.argv.includes('--push')) {
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
  git('add', 'prompt-activity-light.svg', 'prompt-activity-dark.svg');
  if (git('diff', '--cached', '--name-only').trim()) {
    git('commit', '-m', `chore: prompt activity ${key(today)} (${total})`);
    git('push');
    console.log('pushed');
  } else console.log('no change');
}
