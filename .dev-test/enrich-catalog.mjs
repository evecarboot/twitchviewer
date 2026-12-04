/*
 * Catalog metadata enrichment tooling. Adds canonical broadcaster/feed
 * identity, content focus, editorial regions covered, relevance tags and
 * verification detail to financial-channels.json, and inserts newly verified
 * weather-imagery/live weather sources. Derivation is rule-based with an
 * explicit manual override table for accuracy-critical entries; the script is
 * idempotent — re-running it never rewrites values it did not derive.
 *
 * Usage: node .dev-test/enrich-catalog.mjs [--check]
 *   (no args)  apply enrichment in place
 *   --check    report what would change without writing
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'financial-channels.json');
const CHECK = process.argv.includes('--check');
const catalog = JSON.parse(fs.readFileSync(FILE, 'utf8'));

/* ---- derivation rules -------------------------------------------------- */

const FOCUS_BY_CATEGORY = {
  'Financial News': 'financial-news',
  'World News': 'general-news',
  'United Kingdom': 'general-news',
  Europe: 'general-news',
  'North America': 'general-news',
  'Asia-Pacific': 'general-news',
  International: 'general-news',
  Weather: 'weather',
  'Science and Space': 'science-space',
  'Travel and Aviation': 'travel-aviation',
  'Consumer and Entertainment': 'consumer-entertainment',
  'Technology and Events': 'technology-events',
  'Government and Central Banks': 'government-centralbanks',
  'Business and Industry': 'business-industry',
  'Sports and Events': 'sports-events',
  'Retail and Shopping': 'shopping',
};

/* Normalised editorial-coverage regions. These intentionally use a compact
   controlled vocabulary (uk, us, europe, mena, africa, asia, south-asia,
   oceania, latam, global) rather than the catalog's fine-grained origin
   regions so overlap detection compares like with like. */
const COVERAGE_BY_ORIGIN_REGION = {
  'United Kingdom and Ireland': ['uk'],
  'North America': ['us'],
  'Western Europe': ['europe'],
  Europe: ['europe'],
  Scandinavia: ['europe'],
  'Eastern Europe': ['europe'],
  'Middle East': ['mena'],
  'North Africa': ['mena', 'africa'],
  'Sub-Saharan Africa': ['africa'],
  'South Asia': ['south-asia'],
  'Southeast Asia': ['asia'],
  'Japan and South Korea': ['asia'],
  'China, Hong Kong and Taiwan': ['asia'],
  'Central Asia': ['asia'],
  'Australia and New Zealand': ['oceania'],
  'South America': ['latam'],
  'Central America': ['latam'],
  Caribbean: ['latam'],
  International: ['global'],
  'Russia and Central Asia': ['asia', 'europe'],
};

/* Manual curation: channels whose editorial coverage is genuinely global or
   differs from their origin region. Unlisted channels fall back to their
   origin-region mapping above. Keyed by channel id. */
const REGIONS_COVERED_OVERRIDE = {
  'bloomberg-tv': ['global', 'us'],
  'bloomberg-europe': ['europe'],
  'bloomberg-asia': ['asia'],
  'bloomberg-australia': ['oceania'],
  'bloomberg-quicktake': ['global', 'us'],
  'bloomberg-originals': ['global', 'us'],
  'yahoo-finance': ['us', 'global'],
  'schwab-network': ['us'],
  'sky-news': ['uk', 'global'],
  'bbc-news': ['uk', 'global'],
  'gb-news': ['uk'],
  'al-jazeera': ['global', 'mena'],
  'france-24': ['global', 'europe'],
  'dw-news': ['global', 'europe'],
  euronews: ['europe', 'global'],
  'trt-world': ['global', 'mena'],
  cna: ['asia'],
  'nhk-world': ['asia', 'global'],
  'india-today': ['south-asia'],
  wion: ['south-asia', 'global'],
  africanews: ['africa'],
  'abc-news-live': ['us'],
  'nbc-news-now': ['us'],
  'cbs-news': ['us'],
  'livenow-fox': ['us'],
  'cbc-news': ['us'],
  'fox-weather': ['us'],
  weathernation: ['us'],
  'ca-theweathernetwork': ['us'],
};

/* Manual curation: canonical broadcaster identities where name-based
   derivation would merge distinct organisations or split one organisation.
   Example: "ABC News Live" (US ABC/Disney) and "ABC News Australia" (Australian
   Broadcasting Corporation) must never share a broadcaster identity. */
const BROADCASTER_OVERRIDE = {
  'abc-news-live': 'ABC News (US)',
  'abc-australia': 'Australian Broadcasting Corporation',
  'ndtv-profit': 'NDTV',
  'ndtv-24x7': 'NDTV',
  'cnbc-tv18': 'CNBC-TV18 (Network18)',
  'sky-news': 'Sky',
  'sky-news-arabia': 'Sky News Arabia',
  'bbc-news': 'BBC',
  'bloomberg-tv': 'Bloomberg',
  'bloomberg-europe': 'Bloomberg',
  'bloomberg-asia': 'Bloomberg',
  'bloomberg-australia': 'Bloomberg',
  'bloomberg-quicktake': 'Bloomberg',
  'bloomberg-originals': 'Bloomberg',
  'cnn-news18': 'CNN-News18 (Network18)',
  cna: 'Mediacorp CNA',
  'sg-cnainsider': 'Mediacorp CNA',
};

/* Relevance tags explain why a source belongs in a news/trading awareness
   wall; they are curation aids for search and preset design, not quotas. */
const RELEVANCE_OVERRIDE = {
  'bloomberg-tv': ['trading', 'markets', 'breaking-news', 'commodities'],
  'yahoo-finance': ['trading', 'markets', 'us-business'],
  'schwab-network': ['trading', 'markets', 'us-business'],
  'sky-news': ['uk-news', 'breaking-news'],
  'bbc-news': ['uk-news', 'breaking-news', 'global-news'],
  'al-jazeera': ['breaking-news', 'global-news', 'mena'],
  'france-24': ['global-news', 'europe'],
  'dw-news': ['global-news', 'europe'],
  'trt-world': ['global-news', 'mena'],
  cna: ['asia-news'],
  'nhk-world': ['asia-news'],
  'india-today': ['south-asia-news'],
  africanews: ['africa-news'],
  'abc-news-live': ['us-news', 'breaking-news'],
  'fox-weather': ['weather', 'severe-weather', 'us-weather'],
  weathernation: ['weather', 'us-weather'],
  'eumetsat-europe': ['weather', 'satellite-imagery', 'europe-weather'],
  'eumetsat-africa': ['weather', 'satellite-imagery', 'africa-weather'],
  'weathernews-live': ['weather', 'asia-weather', 'severe-weather'],
  'met-office': ['weather', 'uk-weather'],
};

/* feedId: entries that carry the SAME editorial feed through different
   endpoints must share one feedId. Default is the entry's own id (unique
   feed). At the current verification date no two catalog entries are known
   simulcasts; the linkage mechanism exists for future additions and for
   custom channels duplicating catalog endpoints. */
const FEED_LINKS = {};

function deriveBroadcaster(ch) {
  if (BROADCASTER_OVERRIDE[ch.id]) return BROADCASTER_OVERRIDE[ch.id];
  // Strip market/language qualifiers heuristically; keep the newsroom name.
  return String(ch.name)
    .replace(/\s+(English|Arabic|Español|Spanish|French|Russian|Italiano|Portuguese|Hindi|Bengali|Tamil|Telugu|Kannada|Malayalam|Gujarati|Marathi|Punjabi|Urdu|Korean|Japanese|Chinese|Mandarin|Turkish|German|Dutch|Swahili|Hausa|Yoruba|Igbo|Filipino|Indonesian|Vietnamese|Thai|Polish|Romanian|Greek|Hebrew|Persian|Farsi|Ukrainian|на русском)$/i, '')
    .replace(/\s+(Live|TV|Television|HD|24x7|24\/7)$/i, '')
    .trim();
}

function deriveContentFocus(ch) {
  const primary = FOCUS_BY_CATEGORY[ch.category] || 'general-news';
  const tags = [primary];
  if (ch.sectors?.length) tags.push('industry-events');
  return tags;
}

function deriveRegionsCovered(ch) {
  if (REGIONS_COVERED_OVERRIDE[ch.id]) return REGIONS_COVERED_OVERRIDE[ch.id];
  const mapped = COVERAGE_BY_ORIGIN_REGION[ch.region];
  if (mapped) return mapped.slice();
  return ['global'];
}

/* ---- new weather/imager sources (researched 2026-12-04) ------------------ */

const NEW_CHANNELS = [
  {
    id: 'eumetsat-europe',
    name: 'EUMETSAT Earth view — Europe',
    category: 'Weather',
    playback: { type: 'youtube-live', videoId: 'nigtvuOspmM' },
    availability: 'verified',
    continuity: 'Continuous satellite imagery stream — imagery updated every 10 minutes (30-minute processing delay), not a live camera',
    uk: true,
    officialUrl: 'https://www.eumetsat.int/real-time-imagery/earth-view',
    lastVerified: '2026-12-04',
    notes:
      'Official EUMETSAT Meteosat-12 stream, explicitly offered by EUMETSAT for embedding. GeoColour with lightning by day, infrared over NASA Black Marble at night. Cadence: one new image every 10 minutes; visual change between frames is gradual.',
    languages: [],
    country: 'EU',
    countryName: 'European Union',
    region: 'Europe',
    broadcastType: 'continuous',
    broadcaster: 'EUMETSAT',
    contentFocus: ['weather', 'satellite-imagery'],
    regionsCovered: ['europe', 'uk'],
    relevance: ['weather', 'satellite-imagery', 'europe-weather'],
    imageryCadence: '10 minutes (30-minute processing delay); infrared at night',
  },
  {
    id: 'eumetsat-africa',
    name: 'EUMETSAT Earth view — Africa',
    category: 'Weather',
    playback: { type: 'youtube-live', videoId: 'U3jRSL3y8Vc' },
    availability: 'verified',
    continuity: 'Continuous satellite imagery stream — imagery updated every 10 minutes (30-minute processing delay), not a live camera',
    uk: true,
    officialUrl: 'https://www.eumetsat.int/real-time-imagery/earth-view',
    lastVerified: '2026-12-04',
    notes:
      'Official EUMETSAT Meteosat-12 stream, explicitly offered by EUMETSAT for embedding. Same imagery cadence as the Europe view.',
    languages: [],
    country: 'EU',
    countryName: 'European Union',
    region: 'Europe',
    broadcastType: 'continuous',
    broadcaster: 'EUMETSAT',
    contentFocus: ['weather', 'satellite-imagery'],
    regionsCovered: ['africa'],
    relevance: ['weather', 'satellite-imagery', 'africa-weather'],
    imageryCadence: '10 minutes (30-minute processing delay); infrared at night',
  },
  {
    id: 'weathernews-live',
    name: 'Weathernews LiVE (Japan)',
    category: 'Weather',
    playback: { type: 'youtube-live', livePath: 'channel/UCNsidkYpIAQ4QaufptQBPHQ/live' },
    availability: 'verified',
    continuity: 'Continuous 24-hour live weather channel (live presenters 05:00–23:00 JST, graphics overnight)',
    uk: true,
    officialUrl: 'https://www.youtube.com/channel/UCNsidkYpIAQ4QaufptQBPHQ',
    lastVerified: '2026-12-04',
    notes:
      'Official Weathernews Inc. channel. Japanese-language weather and disaster-prevention programming — weather is the primary content; earthquake/typhoon coverage is part of the weather remit, not a separate earthquake-only stream. Highly visual maps/radar make it usable without Japanese audio.',
    languages: ['ja'],
    country: 'JP',
    countryName: 'Japan',
    region: 'Japan and South Korea',
    broadcastType: 'continuous',
    broadcaster: 'Weathernews Inc.',
    contentFocus: ['weather'],
    regionsCovered: ['asia'],
    relevance: ['weather', 'asia-weather', 'severe-weather'],
  },
  {
    id: 'met-office',
    name: 'Met Office Weather Studio Live',
    category: 'Weather',
    playback: { type: 'youtube-live', handle: 'metoffice' },
    availability: 'scheduled',
    continuity: 'Scheduled live show — Fridays 12:15 UK time; not a continuous channel',
    uk: true,
    officialUrl: 'https://www.youtube.com/metoffice',
    lastVerified: '2026-12-04',
    notes:
      'Official UK Met Office channel. Weather Studio Live airs weekly on Fridays at 12:15pm. Outside the show window the tile shows offline — assign a continuous fallback if used in a permanent slot.',
    languages: ['en'],
    country: 'GB',
    countryName: 'United Kingdom',
    region: 'United Kingdom and Ireland',
    broadcastType: 'occasional',
    broadcaster: 'Met Office',
    contentFocus: ['weather'],
    regionsCovered: ['uk'],
    relevance: ['weather', 'uk-weather'],
  },
];

/* ---- application -------------------------------------------------------- */

let changed = 0;
const changes = [];
function setIfMissing(ch, key, value, note) {
  if (ch[key] === undefined) {
    ch[key] = value;
    changed++;
    changes.push(`${ch.id}: +${key}${note ? ` (${note})` : ''}`);
  }
}

for (const ch of catalog.channels) {
  setIfMissing(ch, 'broadcaster', deriveBroadcaster(ch));
  setIfMissing(ch, 'contentFocus', deriveContentFocus(ch));
  setIfMissing(ch, 'regionsCovered', deriveRegionsCovered(ch));
  /* feedId is only written for explicit simulcast links — absent feedId falls
     back to endpoint identity in the wall's duplication analysis. */
  if (FEED_LINKS[ch.id] && !ch.feedId) {
    ch.feedId = FEED_LINKS[ch.id];
    changed++;
    changes.push(`${ch.id}: +feedId simulcast link`);
  }
  if (RELEVANCE_OVERRIDE[ch.id] && !ch.relevance) {
    ch.relevance = RELEVANCE_OVERRIDE[ch.id];
    changed++;
    changes.push(`${ch.id}: +relevance`);
  }
}

for (const nc of NEW_CHANNELS) {
  const existing = catalog.channels.find((x) => x.id === nc.id);
  if (!existing) {
    catalog.channels.push(nc);
    changed++;
    changes.push(`${nc.id}: new channel added`);
  }
}

// Keep the channel list stably ordered: existing order preserved, new weather
// channels are appended after existing entries (library sorts by category in UI).

if (CHECK) {
  console.log(`would apply ${changed} changes:`);
  console.log(changes.slice(0, 40).join('\n'));
  if (changes.length > 40) console.log(`… and ${changes.length - 40} more`);
} else {
  fs.writeFileSync(FILE, JSON.stringify(catalog, null, 2) + '\n');
  console.log(`applied ${changed} enrichment changes`);
}
