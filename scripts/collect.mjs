#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════════════
   NKOYI — Server-side collector
   ═══════════════════════════════════════════════════════════════════════

   Runs on a schedule in GitHub Actions (see .github/workflows/collect.yml).
   Collects open sources a browser cannot — the Congolese press RSS feeds
   (no CORS) and GDELT at a server's own rate limit — normalises them, and
   writes two snapshot files that the live site reads directly:

     wire.json      the collected reports, newest first
     manifest.json  per-source status + a generated-at timestamp

   Nothing here is interception. Every source is a public feed anyone can
   open in a browser; the job only reads them on a timer and in one place,
   so the data is there around the clock whether or not anyone is looking.

   Writes to OUT_DIR (default ./data-out). The workflow points that at a
   checkout of the orphan `data` branch and commits the result, so the
   snapshot refreshes without rebuilding or redeploying the site.
   ═══════════════════════════════════════════════════════════════════════ */

import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { normGdelt, normFeed, parseFeed, buildWire, normX } from './collect-lib.mjs';

const OUT_DIR = process.env.OUT_DIR || './data-out';
const UA = 'Mozilla/5.0 (compatible; NKOYI-collector/1.0; +https://github.com/BlkHoldings/sentinelle-rdc)';

/** One fetch with a timeout and up to two retries with backoff. */
async function get(url, { json = false, timeoutMs = 30_000, retries = 2, headers = {} } = {}) {
  for (let attempt = 0; ; attempt++) {
    const t0 = Date.now();
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: json ? 'application/json' : 'application/rss+xml, application/xml, text/xml, */*', ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = json ? await res.json() : await res.text();
      return { ok: true, body, ms: Date.now() - t0 };
    } catch (e) {
      if (attempt >= retries) return { ok: false, error: String(e.message || e), ms: Date.now() - t0 };
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
}

const GDELT_QUERY = '(Goma OR Bukavu OR "Nord-Kivu" OR "Sud-Kivu" OR "North Kivu" OR "South Kivu" '
  + 'OR Ituri OR Beni OR Bunia OR Uvira OR Masisi OR Rutshuru OR Walikale OR Fizi OR M23 OR FARDC OR MONUSCO) '
  + '(sourcelang:french OR sourcelang:english)';

function gdeltUrl() {
  const p = new URLSearchParams({
    query: GDELT_QUERY, mode: 'artlist', format: 'json', sort: 'datedesc',
    maxrecords: '250', timespan: '72h',
  });
  return `https://api.gdeltproject.org/api/v2/doc/doc?${p}`;
}

/* The press and institutional feeds. All public, all readable by a server. */
const FEEDS = [
  { id: 'radio_okapi', name: 'Radio Okapi',   url: 'https://www.radiookapi.net/feed',     filter: false },
  { id: 'actualite',   name: 'Actualité.cd',  url: 'https://actualite.cd/feed',           filter: false },
  { id: 'reliefweb',   name: 'ReliefWeb RDC', url: 'https://reliefweb.int/country/cod/rss.xml', filter: false },
  { id: 'un_news',     name: 'UN News',       url: 'https://news.un.org/feed/subscribe/en/news/region/africa/feed/rss.xml', filter: true },
];

/** Reports already collected: the current snapshot and, when asked, every
 *  earlier version of it in the data branch's history. */
function previousReports() {
  const lists = [];
  try { lists.push(JSON.parse(readFileSync(join(OUT_DIR, 'wire.json'), 'utf8'))); } catch { /* first run */ }
  if (process.env.BACKFILL === 'true') {
    const git = (...a) => execFileSync('git', ['-C', OUT_DIR, ...a], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    for (const sha of git('log', '--since=31 days ago', '--format=%H', '--', 'wire.json').split('\n').filter(Boolean)) {
      try { lists.push(JSON.parse(git('show', `${sha}:wire.json`))); } catch { /* unreadable version */ }
    }
  }
  return lists.filter(Array.isArray);
}

async function main() {
  const sources = [];
  const lists = [];
  const started = new Date().toISOString();

  // GDELT — one request; the collector is the only thing hitting it from
  // this IP, so the 5-second limit is never a problem here.
  {
    const r = await get(gdeltUrl(), { json: true, timeoutMs: 30_000, retries: 3 });
    if (r.ok) {
      const recs = normGdelt(r.body?.articles ?? []);
      lists.push(recs);
      sources.push({ id: 'gdelt', name: 'GDELT', ok: true, count: recs.length, ms: r.ms });
    } else {
      sources.push({ id: 'gdelt', name: 'GDELT', ok: false, count: 0, ms: r.ms, error: r.error });
    }
  }

  // X (Twitter) recent search — only when a bearer token is configured
  // as the X_BEARER_TOKEN secret. Server-only (no browser CORS) and the
  // search tier is paid, so it stays opt-in and conservative on volume.
  {
    const token = process.env.X_BEARER_TOKEN;
    if (!token) {
      sources.push({ id: 'x', name: 'X (recherche)', ok: false, count: 0, ms: 0, configured: false, error: 'Non configuré — secret X_BEARER_TOKEN absent.' });
    } else {
      const max = Math.max(10, Math.min(100, Number(process.env.X_MAX_RESULTS) || 25));
      const query = '(RDC OR "RD Congo" OR "North Kivu" OR "South Kivu" OR "Nord-Kivu" OR "Sud-Kivu" '
        + 'OR Goma OR Bukavu OR Beni OR Bunia OR Uvira OR Ituri OR M23 OR FARDC OR Wazalendo OR MONUSCO) '
        + '-is:retweet (lang:fr OR lang:en)';
      const p = new URLSearchParams({
        query, max_results: String(max),
        'tweet.fields': 'created_at,lang,public_metrics,author_id',
        expansions: 'author_id',
        'user.fields': 'username,name,verified',
      });
      const r = await get(`https://api.x.com/2/tweets/search/recent?${p}`, {
        json: true, timeoutMs: 25_000, retries: 1,
        headers: { Authorization: `Bearer ${token}` },
      });
      if (r.ok && r.body?.data) {
        const recs = normX(r.body);
        lists.push(recs);
        sources.push({ id: 'x', name: 'X (recherche)', ok: true, count: recs.length, ms: r.ms, configured: true });
      } else {
        sources.push({ id: 'x', name: 'X (recherche)', ok: false, count: 0, ms: r.ms, configured: true, error: r.error || 'aucun résultat' });
      }
    }
  }

  // RSS feeds, sequentially — polite, and the volume is tiny.
  for (const f of FEEDS) {
    const r = await get(f.url, { timeoutMs: 25_000 });
    if (r.ok) {
      const recs = normFeed(parseFeed(r.body), { filter: f.filter });
      lists.push(recs);
      sources.push({ id: f.id, name: f.name, ok: true, count: recs.length, ms: r.ms });
    } else {
      sources.push({ id: f.id, name: f.name, ok: false, count: 0, ms: r.ms, error: r.error });
    }
  }

  // OpenSky — public ADS-B aircraft over the AOR. Server-only (its CORS
  // header is restricted to its own domain, so a browser cannot read it).
  // Anonymous access is heavily rate-limited; a failure is non-fatal.
  let aircraft = [];
  {
    const r = await get('https://opensky-network.org/api/states/all?lamin=-14&lomin=12&lamax=6&lomax=32', { json: true, timeoutMs: 25_000, retries: 1 });
    // `states: null` is OpenSky's way of saying no aircraft in range.
    if (r.ok && r.body && 'states' in r.body) {
      aircraft = (r.body.states ?? []).map((st) => ({
        icao: st[0], callsign: (st[1] || '').trim(), country: st[2],
        lon: st[5], lat: st[6], alt: st[7], onGround: st[8],
        velocity: st[9], heading: st[10],
      })).filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lon));
      sources.push({ id: 'opensky', name: 'OpenSky (ADS-B)', ok: true, count: aircraft.length, ms: r.ms });
    } else {
      sources.push({ id: 'opensky', name: 'OpenSky (ADS-B)', ok: false, count: 0, ms: r.ms, error: r.error || 'format inattendu' });
    }
  }

  const wire = buildWire([...lists, ...previousReports()]);
  const okSources = sources.filter((s) => s.ok).length;

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, 'wire.json'), JSON.stringify(wire));
  writeFileSync(join(OUT_DIR, 'aircraft.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), total: aircraft.length, aircraft,
    note: 'Aviation publique (ADS-B) au-dessus de la zone. Données de sécurité aérienne, pas de surveillance d’individus.',
  }));
  writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    startedAt: started,
    total: wire.length,
    newestRecordAt: wire[0]?.created_at ?? null,
    sources,
    note: 'Instantané de sources ouvertes, collecté côté serveur. Aucune interception. Un signalement de presse n’est pas un fait vérifié.',
  }, null, 1));

  console.log(`wire=${wire.length} sources_ok=${okSources}/${sources.length}`);
  for (const s of sources) console.log(`  ${s.ok ? 'OK ' : 'ERR'} ${s.name} ${s.count} (${s.ms}ms)${s.error ? ' — ' + s.error : ''}`);
  // A total collector failure (nothing from any source) exits non-zero so
  // the workflow is marked failed and does not commit an empty snapshot.
  if (okSources === 0) process.exit(2);
}

main().catch((e) => { console.error(e); process.exit(1); });
