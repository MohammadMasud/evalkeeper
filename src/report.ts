// Reports: Markdown (CI job summaries, PR comments) and a self-contained HTML page with trend charts.
import type { RunSummary } from './types.ts';
import { pct, usd } from './util.ts';

export function markdownSummary(s: RunSummary, extra = ''): string {
  const rows = s.subjects.map((x) => `| ${x.subject} | ${x.type} | ${pct(x.rate)} (${x.passes}/${x.trials}) | ${pct(x.low)}–${pct(x.high)} | ${usd(x.costUsd)} |`);
  return [
    `### evalkeeper: ${pct(s.overall.rate)} passed (${s.overall.passes}/${s.overall.trials})`,
    '',
    `Run \`${s.id}\` · ${s.agent} / ${s.model}${s.gitSha ? ` · ${s.gitSha}` : ''}`,
    '',
    '| Subject | Type | Pass rate | 95% range | Cost |',
    '|---|---|---|---|---|',
    ...rows,
    extra ? `\n${extra}` : '',
  ].join('\n');
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** One small line chart per subject: pass rate over recorded runs, with the 95% range as a band. */
function sparkline(points: { rate: number; low: number; high: number; changed: boolean; label: string }[]): string {
  const w = 320;
  const h = 90;
  const pad = 8;
  const n = points.length;
  const x = (i: number) => (n === 1 ? w / 2 : pad + (i * (w - 2 * pad)) / (n - 1));
  const y = (v: number) => h - pad - v * (h - 2 * pad);
  const band = n > 1
    ? `<path d="M${points.map((p, i) => `${x(i)},${y(p.high)}`).join(' L')} L${points.map((p, i) => `${x(n - 1 - i)},${y(points[n - 1 - i].low)}`).join(' L')} Z" fill="var(--band)"/>`
    : '';
  const line = n > 1 ? `<polyline fill="none" stroke="var(--line)" stroke-width="2" points="${points.map((p, i) => `${x(i)},${y(p.rate)}`).join(' ')}"/>` : '';
  const dots = points.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.rate)}" r="${p.changed ? 4.5 : 3}" fill="${p.changed ? 'var(--mark)' : 'var(--line)'}"><title>${esc(p.label)}: ${pct(p.rate)} (95% ${pct(p.low)}–${pct(p.high)})${p.changed ? ' · definition changed' : ''}</title></circle>`).join('');
  const grid = [0, 0.5, 1].map((v) => `<line x1="${pad}" x2="${w - pad}" y1="${y(v)}" y2="${y(v)}" stroke="var(--grid)"/><text x="${w - pad}" y="${y(v) - 2}" text-anchor="end" font-size="9" fill="var(--muted)">${pct(v)}</text>`).join('');
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img">${grid}${band}${line}${dots}</svg>`;
}

export function htmlReport(history: RunSummary[], title = 'evalkeeper report'): string {
  const latest = history[history.length - 1];
  const subjects = [...new Set(history.flatMap((h) => h.subjects.map((s) => s.subject)))].sort();
  const cards = subjects.map((name) => {
    const pts: { rate: number; low: number; high: number; changed: boolean; label: string }[] = [];
    let prevHash: string | undefined;
    for (const h of history) {
      const s = h.subjects.find((x) => x.subject === name);
      if (!s) continue;
      const hash = h.hashes[name];
      pts.push({ rate: s.rate, low: s.low, high: s.high, changed: prevHash !== undefined && hash !== prevHash, label: `${h.startedAt.slice(0, 10)} ${h.model}${h.label ? ` (${h.label})` : ''}` });
      prevHash = hash;
    }
    const last = latest?.subjects.find((x) => x.subject === name);
    return `<section class="card"><h2>${esc(name)}</h2><p class="big">${last ? pct(last.rate) : '—'}<span>${last ? ` ${last.passes}/${last.trials} · ${last.type}` : ' not in the latest run'}</span></p>${sparkline(pts)}</section>`;
  }).join('\n');
  const runs = [...history].reverse().map((h) => `<tr><td>${esc(h.startedAt.slice(0, 16).replace('T', ' '))}</td><td>${esc(h.label ?? '')}</td><td>${esc(h.model)}</td><td>${esc(h.gitSha ?? '')}</td><td>${pct(h.overall.rate)} (${h.overall.passes}/${h.overall.trials})</td><td>${usd(h.overall.costUsd)}</td></tr>`).join('');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{--bg:#fbfbfa;--fg:#1d1d1b;--muted:#6b6b66;--card:#fff;--border:#e4e4df;--line:#2f6db5;--band:rgba(47,109,181,.14);--mark:#c2571a;--grid:#ececE8}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ececea;--muted:#9a9a94;--card:#1f1f1d;--border:#33332f;--line:#7fb0ea;--band:rgba(127,176,234,.18);--mark:#f0955a;--grid:#2c2c29}}
body{margin:0;padding:32px;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
h1{font-size:22px;margin:0 0 4px}.sub{color:var(--muted);margin:0 0 24px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:16px}
.card{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:16px}
.card h2{font-size:15px;margin:0}.big{font-size:28px;font-weight:600;margin:4px 0 8px}.big span{font-size:13px;font-weight:400;color:var(--muted)}
table{border-collapse:collapse;width:100%;margin-top:28px;background:var(--card);border:1px solid var(--border);border-radius:10px;overflow:hidden}
th,td{text-align:left;padding:8px 12px;border-bottom:1px solid var(--border);font-size:13px}th{color:var(--muted);font-weight:500}
.legend{color:var(--muted);font-size:13px;margin-top:12px}.dot{display:inline-block;width:9px;height:9px;border-radius:50%;background:var(--mark);margin:0 4px 0 0}
</style></head><body>
<h1>${esc(title)}</h1>
<p class="sub">${history.length} recorded run(s)${latest ? ` · latest ${esc(latest.startedAt.slice(0, 10))}: ${pct(latest.overall.rate)} passed on ${esc(latest.model)}` : ''}</p>
<div class="grid">${cards || '<p>No recorded runs yet. Run <code>evalkeeper run --record</code>.</p>'}</div>
<p class="legend">Line: pass rate per recorded run. Band: 95% range (wider means fewer trials). <span class="dot"></span>The skill or subagent's definition changed in that run.</p>
<table><thead><tr><th>Run</th><th>Label</th><th>Model</th><th>Commit</th><th>Passed</th><th>Cost</th></tr></thead><tbody>${runs}</tbody></table>
</body></html>
`;
}
