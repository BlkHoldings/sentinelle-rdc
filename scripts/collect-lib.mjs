/* ═══════════════════════════════════════════════════════════════════════
   NKOYI — Server-side collector: pure helpers
   ═══════════════════════════════════════════════════════════════════════

   Shared by scripts/collect.mjs (the GitHub Actions job) and
   tests/collect.test.ts. No network, no filesystem — just the parsing
   and normalisation, so it can be tested against recorded responses.

   These run on a server, which is the whole point: a browser cannot read
   the Congolese press RSS feeds (no CORS) and is rate-limited on GDELT by
   its own IP. A scheduled job has neither constraint, so the open sources
   this country actually publishes in can finally be collected.
   ═══════════════════════════════════════════════════════════════════════ */

/** DRC-relevance test for feeds that also carry other countries. */
const DRC_TERMS = [
  'congo', 'rdc', 'drc', 'kinshasa', 'kivu', 'goma', 'bukavu', 'beni', 'butembo',
  'ituri', 'bunia', 'uvira', 'masisi', 'rutshuru', 'walikale', 'fizi', 'minembwe',
  'm23', 'fardc', 'wazalendo', 'monusco', 'adf', 'codeco', 'mai-mai', 'maimai',
  'lualaba', 'tanganyika', 'kasai', 'kasaï', 'tshopo', 'maniema', 'mbuji', 'kananga',
  'lubumbashi', 'kalemie', 'kolwezi', 'nyiragongo', 'congolais', 'congolese',
];

export function isDrcRelevant(text) {
  const t = fold(text);
  return DRC_TERMS.some((k) => t.includes(k));
}

export function fold(s) {
  return (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** GDELT tokenises punctuation apart: "11 , 000" → "11,000". */
export function tidyTitle(t) {
  return (t ?? '')
    .replace(/\s+([,.;:!?%])/g, '$1')
    .replace(/(\d),\s(\d{3})\b/g, '$1,$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `20261112T070000Z` → ISO 8601. '' on anything else. */
export function parseSeenDate(s) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s ?? '');
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : '';
}

const decodeEntities = (x) => (x ?? '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#0?39;|&apos;|&rsquo;|&#8217;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"')
  .replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(+n); } catch { return ' '; } });

export function stripHtml(s) {
  // Decode first, so a double-encoded feed (&lt;span&gt;) becomes a real
  // <span> that the tag strip then removes; strip; decode any remainder.
  let t = (s ?? '').replace(/<!\[CDATA\[|\]\]>/g, '');
  t = decodeEntities(t);
  t = t.replace(/<[^>]*>/g, ' ');
  t = decodeEntities(t).replace(/<[^>]*>/g, ' ');
  return t.replace(/\s+/g, ' ').trim();
}

function tag(block, name) {
  // CDATA or plain, first occurrence.
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return m ? m[1] : '';
}

/** Minimal RSS 2.0 + Atom reader. The feeds here are standard and small;
 *  a full XML parser would be a dependency for no gain. */
export function parseFeed(xml) {
  const out = [];
  const items = [...(xml ?? '').matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)].map((m) => m[0]);
  for (const block of items) {
    const title = stripHtml(tag(block, 'title'));
    if (!title) continue;
    // RSS <link>text</link>; Atom <link href="..."/>.
    let link = stripHtml(tag(block, 'link'));
    if (!link) { const m = /<link\b[^>]*href="([^"]+)"/i.exec(block); if (m) link = m[1]; }
    const dateRaw = tag(block, 'pubDate') || tag(block, 'published') || tag(block, 'updated') || tag(block, 'dc:date');
    const date = normDate(stripHtml(dateRaw));
    const desc = stripHtml(tag(block, 'description') || tag(block, 'summary') || tag(block, 'content'));
    out.push({ title, link: link.trim(), date, desc });
  }
  return out;
}

export function normDate(s) {
  if (!s) return '';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

const HOST_SOURCE = [
  [/radiookapi\.net/, 'radio_okapi'],
  [/actualite\.cd/, 'actualite_cd'],
  [/7sur7\.cd/, '7sur7'],
  [/politico\.cd/, 'politico_cd'],
  [/reliefweb\.int/, 'reliefweb'],
  [/news\.un\.org|un\.org/, 'ocha'],
];

export function sourceTypeForUrl(url) {
  for (const [re, type] of HOST_SOURCE) if (re.test(url)) return type;
  return 'press_other';
}

export function hostOf(url) {
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return ''; }
}

/** GDELT doc-API `articles` → normalised wire records. */
export function normGdelt(articles) {
  const out = [];
  const seen = new Set();
  for (const a of articles ?? []) {
    const url = a.url ?? '';
    const title = tidyTitle(a.title ?? '');
    const seen_at = parseSeenDate(a.seendate ?? '');
    if (!/^https?:\/\//i.test(url) || !title || !seen_at) continue;
    const domain = (a.domain ?? '').toLowerCase();
    const key = `${domain}|${fold(title)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      source_type: sourceTypeForUrl(url),
      source_id: `gdelt:${url}`,
      handle: domain,
      url,
      text: title,
      created_at: seen_at,
      lang: a.language === 'French' ? 'fr' : a.language === 'English' ? 'en' : 'unknown',
      collector: 'gdelt',
    });
  }
  return out;
}

/** Feed bodies carry CMS residue ahead of the first sentence: a photo
 *  caption cut out of an <img alt="…"> attribute, or "Image media author
 *  date section". A caption names places and scenes from *other* stories,
 *  so left in, it misplaces and mislabels the report. Idempotent, so it
 *  can also be run over records collected before it existed. */
export function cleanText(text) {
  let t = (text ?? '').replace(/\s+/g, ' ').trim();
  const cut = t.indexOf('. ');
  if (cut > 0) {
    const title = t.slice(0, cut);
    let body = t.slice(cut + 2);
    body = body.replace(/^[^>]{0,400}?["”»]?\s*\/>\s*/, '');
    body = body.replace(/^.{0,400}?Image media .{0,60}?\d{2}\/\d{2}\/\d{4} - \d{2}:\d{2}\s*/, '');
    body = body.replace(/^(Société|Sécurité|Politique|Sport|Santé|Économie|Economie|Culture|Justice|Environnement|Actualité|Provinces?|Monde|Afrique|Médias?|Education|Éducation|Femme|Mines|Diplomatie)\s+(?=[A-ZÀ-Ý«"“])/, '');
    body = body.replace(/\s*En savoir plus sur .*$/, '').replace(/Please refer to the attached \w+\.\s*/g, '');
    t = body ? `${title}. ${body}` : `${title}.`;
  }
  return t;
}

/** RSS items from one feed → normalised wire records, DRC-filtered. */
export function normFeed(items, { filter = true } = {}) {
  const out = [];
  for (const it of items ?? []) {
    if (!/^https?:\/\//i.test(it.link) || !it.title) continue;
    const body = cleanText(`${it.title}. ${it.desc ?? ''}`);
    if (filter && !isDrcRelevant(body)) continue;
    const type = sourceTypeForUrl(it.link);
    out.push({
      source_type: type,
      source_id: `rss:${it.link}`,
      handle: hostOf(it.link),
      url: it.link,
      text: body.length > 700 ? body.slice(0, 697) + '…' : body,
      created_at: it.date || new Date().toISOString(),
      lang: /actualite|radiookapi|7sur7|politico/.test(it.link) ? 'fr' : 'unknown',
      collector: 'rss',
    });
  }
  return out;
}

/** X (Twitter) API v2 recent-search payload → normalised wire records.
 *  Server-only: the X API sends no browser-friendly CORS header and the
 *  search tier needs a paid bearer token. Posts enter the fusion engine
 *  as the social family, graded low — a verified account is `C`, an
 *  ordinary one `E` — so a swarm of reposts is discounted, not counted.
 */
export function normX(payload, { filter = true } = {}) {
  const users = new Map();
  for (const u of payload?.includes?.users ?? []) users.set(u.id, u);
  const out = [];
  for (const post of payload?.data ?? []) {
    const id = post.id;
    const text = stripTcoLinks(post.text ?? '');
    if (!id || !text) continue;
    if (filter && !isDrcRelevant(text)) continue;
    const author = users.get(post.author_id) ?? {};
    const handle = author.username ? `@${author.username}` : '';
    const url = author.username
      ? `https://x.com/${author.username}/status/${id}`
      : `https://x.com/i/web/status/${id}`;
    out.push({
      source_type: author.verified ? 'twitter_verified' : 'twitter_unverified',
      source_id: `x:${id}`,
      handle,
      url,
      text,
      created_at: normDate(post.created_at) || new Date().toISOString(),
      lang: post.lang === 'fr' ? 'fr' : post.lang === 'en' ? 'en' : 'unknown',
      collector: 'x',
    });
  }
  return out;
}

/** Drop the trailing t.co short-links X appends; keep the human text. */
export function stripTcoLinks(t) {
  return (t ?? '')
    .replace(/https?:\/\/t\.co\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Merge, dedupe by source_id, drop anything older than `maxAgeH`,
 *  newest first, capped. Thirty days, because the feeds only expose their
 *  last few dozen items: without the history there is no earlier period to
 *  compare this week with, and no baseline for the cluster scan. */
export function buildWire(lists, { now = Date.now(), maxAgeH = 720, cap = 1500 } = {}) {
  const byId = new Map();
  for (const list of lists) for (const r of list) {
    // Fresh lists come first, so a corrected article replaces its old copy.
    if (r?.source_id && !byId.has(r.source_id)) byId.set(r.source_id, r.collector === 'rss' ? { ...r, text: cleanText(r.text) } : r);
  }
  const cutoff = now - maxAgeH * 3_600_000;
  return [...byId.values()]
    .filter((r) => { const t = new Date(r.created_at).getTime(); return Number.isFinite(t) && t >= cutoff; })
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, cap);
}
