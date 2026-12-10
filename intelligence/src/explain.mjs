import { headlineMatchesRateAssessment } from './release-surprise.mjs';

// Plain-English educational alert content. The owner is learning how world
// events connect to markets: every alert explains what happened, where and
// why that matters economically, the step-by-step causal chain (event ->
// real-world effect -> conditional price direction + offsets), and what
// would confirm the story. Reported facts are always separated from
// conditional analysis and uncertainty. Nothing is invented: no asset
// exposure, locations, production figures or price directions without
// supporting evidence in the broadcast text itself.

// Stable, well-established background facts only (no volatile data).
const BACKGROUND = {
  saudi: 'Saudi Arabia is one of the world\'s largest crude oil exporters, so security threats there can affect global oil supply expectations',
  gulf: 'the Gulf region produces a large share of globally traded oil',
  hormuz: 'the Strait of Hormuz is a narrow shipping channel carrying a large share of the world\'s seaborne oil',
  brentwti: 'Brent and WTI are the two main global oil price benchmarks (standard reference prices buyers and sellers use)',
  catscale: 'the category number (1-5) rates a cyclone\'s wind strength only — it is not proof of economic damage, which depends on where it hits and what is there',
};

// Explain jargon terms found in the headline, in parentheses, plain English.
export function explainTerms(text) {
  const t = String(text || '');
  const out = [];
  if (/\bcat(?:egory)?\s*[1-5]\b/i.test(t)) out.push('category ratings measure storm wind strength on a 1-5 scale, not economic damage');
  if (/\bhouthi\b/i.test(t)) out.push('the Houthis are an armed movement controlling much of Yemen, in conflict with a Saudi-led coalition');
  if (/\bcpi\b/i.test(t)) out.push('CPI (consumer price index) is the main measure of inflation — how fast everyday prices are rising');
  if (/\bfomc\b/i.test(t)) out.push('the FOMC is the US Federal Reserve committee that sets American interest rates');
  if (/\bnonfarm\b/i.test(t)) out.push('nonfarm payrolls is the main US monthly jobs report, a key sign of economic strength');
  if (/\bopec\b/i.test(t)) out.push('OPEC is a group of major oil-exporting countries that coordinates production levels');
  if (/\byields?\b/i.test(t)) out.push('a bond yield is effectively the interest rate a government or company pays to borrow — yields rise when prices of bonds fall');
  if (/\bhawkish\b/i.test(t)) out.push('hawkish means leaning toward higher interest rates to fight inflation; dovish means the opposite');
  if (/\bceasefire\b/i.test(t)) out.push('a ceasefire is an agreed pause in fighting — not necessarily a permanent peace');
  return out.slice(0, 3);
}

// Detect what the evidence actually supports. Returns a case descriptor with
// honest unknowns — this drives which causal chain (if any) may be presented.
export function analyzeCase(ev) {
  const h = String(ev.canonicalHeadline || '').toLowerCase();
  const tags = ev.taxonomy || [];
  const c = {
    what: null, whereLines: [], marketLines: [], confirmLines: [],
    noMarketEstablished: false, missing: [],
  };

  // --- tropical cyclone / major storm ---
  if (/\b(cyclone|hurricane|typhoon)\b/.test(h)) {
    const name = (h.match(/(?:cyclone|hurricane|typhoon)\s+([a-z]+)/) || [])[1];
    const cat = (h.match(/cat(?:egory)?\s*([1-5])/) || [])[1];
    c.what = `A tropical cyclone${name ? ' named ' + name.charAt(0).toUpperCase() + name.slice(1) : ''} was reported on screen${cat ? ', described as Category ' + cat : ''}. Category ratings describe wind strength only, not economic damage.`;
    // location verification: does the headline itself name a place?
    const places = (ev.regions || []).filter((r) => r !== 'global');
    if (!places.length) {
      c.whereLines.push('Where it is and where it may make landfall are unknown from the captured evidence. Without a verified location, no crop, port, facility or production region can be honestly linked to this storm.');
      c.missing.push('the storm\'s location and path', 'what production, crops or infrastructure lie in that path');
    } else {
      c.whereLines.push(`Reported in connection with: ${places.join(', ')} — exact path and exposed production still unverified from broadcast text alone.`);
      c.missing.push('confirmation of landfall location and what lies in the path');
    }
    c.noMarketEstablished = true;
    c.confirmLines.push('national weather agency or joint typhoon/hurricane centre bulletins for actual position and strength');
    c.confirmLines.push('landfall location and verified damage reports before any economic conclusion');
    return c;
  }

  // --- projectile/missile attack (geopolitical incident) ---
  if (/\b(projectile|missile|drone|airstrike|ballistic)\b/.test(h) && tags.includes('geopolitical-sanctions')) {
    const riyadh = /\briyadh\b/.test(h);
    const saudi = riyadh || /\bsaudi\b/.test(h);
    const casualties = h.match(/\binjuring\b|\binjured\b|\bkilled\b|\bcasualties\b/);
    c.what = 'A projectile or missile attack was reported on screen'
      + (riyadh ? ', with Riyadh — Saudi Arabia\'s capital — named as the location' : '')
      + (casualties ? ', with injuries or casualties mentioned' : '')
      + '. This is broadcast text observed on a news channel, not independently verified.';
    if (saudi) {
      c.whereLines.push('Why the location matters: ' + BACKGROUND.saudi + '. The report names a city strike, NOT an oil facility — there is no evidence here of damage to energy infrastructure.');
      c.marketLines.push('Step by step, IF the attack proves real and part of wider escalation: attacks raise fear that Gulf oil supply could one day be disrupted');
      c.marketLines.push('→ fear of future scarcity can push crude oil prices (Brent and WTI — the two main oil price benchmarks) higher even before any actual supply loss');
      c.marketLines.push('→ Saudi-linked assets and Gulf-exposed investments could weaken on elevated risk');
      c.marketLines.push('Offsets: if the attack is isolated or intercepted, if spare oil capacity is ample, or if diplomatic de-escalation follows quickly, prices typically give back the fear premium.');
    } else {
      c.whereLines.push('The exact location and target are not fully established by the captured evidence.');
      c.noMarketEstablished = true;
      c.missing.push('verified location, target type and whether economic infrastructure is involved');
    }
    c.confirmLines.push('official government or coalition statements confirming or denying the strike');
    c.confirmLines.push('independent verification of any damage — especially whether energy or transport infrastructure is involved');
    return c;
  }

  // --- central bank rate decision ---
  if (tags.includes('central-banks')) {
    const cut = /\b(emergency (?:interest )?rate cut|cuts? (?:its |the |interest |policy |benchmark )*rates?|rate cut|lowers? (?:its |the |interest |policy |benchmark )*rates?)\b/.test(h);
    const hike = /\b(emergency (?:interest )?rate hike|rate hike|raises? (?:its |the |interest |policy |benchmark )*rates?|hikes? (?:its |the |interest |policy |benchmark )*rates?)\b/.test(h);
    const uncertain = /\b(expected to|expected (?:rate )?(?:cut|hike)|(?:rate )?(?:cut|hike) expected|decision expected|expects|forecast|could|may|might|whether|weighs|considers|calls for|urges|rumou?r|pressure|preview|no rate cut|not cut|unlikely)\b/.test(h) || h.includes('?');
    if (cut && !hike && !uncertain) {
      c.what = 'A central bank interest rate cut was reported. A rate cut means borrowing money becomes cheaper — it usually aims to support borrowing, spending and investment.';
      c.marketLines.push('Step by step, IF the cut is confirmed and larger than expected: cheaper borrowing tends to push down short-term government bond yields (the interest rate the government pays to borrow)');
      c.marketLines.push('→ the currency can weaken because deposits in it earn less interest');
      c.marketLines.push('→ company shares can benefit from cheaper financing — BUT if the cut signals the bank fears recession or financial stress, shares (especially banks) can fall instead. Which force wins depends on the reason for the cut.');
    } else if (hike && !cut && !uncertain) {
      c.what = 'A central bank interest rate rise was reported. A rate rise makes borrowing more expensive — it usually aims to cool inflation (prices rising too fast).';
      c.marketLines.push('Step by step, IF confirmed: costlier borrowing tends to push short-term bond yields up and can strengthen the currency because deposits earn more');
      c.marketLines.push('→ rate-sensitive shares (property, growth companies) often weaken because future profits are valued less highly');
      c.marketLines.push('Offsets: if the rise was already widely expected, markets may barely move — prices adjust to surprises, not to what was already anticipated.');
    } else {
      c.what = 'Central bank policy discussion is on screen, but whether rates will actually move — and in which direction — is not established by this evidence (it may be speculation, preview or commentary).';
      c.noMarketEstablished = true;
      c.missing.push('the actual official decision and its size', 'how the decision compares to what markets expected');
    }
    c.confirmLines.push('the central bank\'s official statement (see related official publications when matched)');
    c.confirmLines.push('how the decision compares with prior market expectations — the surprise is what moves prices');
    return c;
  }

  // --- energy supply ---
  if (tags.includes('energy-supply')) {
    const disruption = /\b(shutdown|shuts|halted|disruption|outage|supply cut|output cut|embargo|blocked|closed)\b/.test(h);
    const recovery = /\b(resumes|resumed|reopens|reopened|restored|increases output|production rises|supply increase)\b/.test(h);
    if (disruption && !recovery) {
      c.what = 'An energy supply disruption was reported. Supply means how much oil or gas is actually being produced and delivered.';
      c.marketLines.push('Step by step, IF the disruption materially reduces supply: less available to buy, with demand unchanged, can push prices up');
      c.marketLines.push('→ oil-importing countries and energy-intensive industries face higher costs, which can feed inflation');
      c.marketLines.push('Offsets: spare production capacity elsewhere, government stockpile releases, or weaker demand can cap the rise.');
    } else if (recovery && !disruption) {
      c.what = 'An energy supply recovery was reported — production or deliveries resuming.';
      c.marketLines.push('Step by step, IF meaningful supply returns: more available to buy can push prices down');
      c.marketLines.push('Offsets: demand strength, remaining outages elsewhere, or inventory rebuilding can absorb the extra supply.');
    } else {
      c.what = 'Energy-market news is on screen, but whether supply is actually rising or falling is not established by this evidence.';
      c.noMarketEstablished = true;
      c.missing.push('the direction and size of any actual supply change');
    }
    c.confirmLines.push('official producer/company statements and actual output or shipment data');
    return c;
  }

  // Inflation releases: a rise/fall versus the preceding period is not a
  // surprise versus forecasts. Explain the difference and name only markets
  // supported by an explicitly identified economy.
  if (tags.includes('macro-releases') && /\b(inflation|cpi|consumer price index|pce)\b/.test(h)) {
    const economy = /\b(uk|britain|british|united kingdom|ons)\b/.test(h) ? { name: 'UK', bank: 'Bank of England', currency: 'British pound (GBP)', bonds: 'UK government bonds (gilts)' }
      : /\b(us|u\.s\.|united states|american|bls)\b/.test(h) ? { name: 'US', bank: 'Federal Reserve', currency: 'US dollar (USD)', bonds: 'US government bonds (Treasuries)' }
      : /\b(eurozone|euro area|euro-area)\b/.test(h) ? { name: 'euro area', bank: 'European Central Bank', currency: 'euro (EUR)', bonds: 'euro-area government bonds' } : null;
    c.what = 'An inflation report appeared on screen. Inflation measures how quickly prices of goods and services are changing.';
    if (!economy) {
      c.noMarketEstablished = true;
      c.missing.push('the country or economic region measured', 'official reading and expectations');
    } else {
      c.whereLines.push('The ' + economy.bank + ' uses inflation data when deciding interest rates, which influence borrowing costs.');
      c.marketLines.push('If ' + economy.name + ' inflation is higher than investors expected, the ' + economy.bank + ' may keep borrowing costs higher for longer. That can support the ' + economy.currency + ' and push yields on ' + economy.bonds + ' up (bond prices down).');
      c.marketLines.push('Lower-than-expected inflation can have the opposite effect. The actual surprise and current price reaction are unknown.');
    }
    c.confirmLines.push('the official inflation release, its prior reading and the market forecast; a rise versus last month is not necessarily a surprise');
    return c;
  }

  // --- fallback: honest insufficient-evidence case ---
  c.noMarketEstablished = true;
  c.missing.push('a clear, specific connection between this story and any commodity, currency, bond market, index, sector or company');
  c.confirmLines.push('further reporting with named locations, actors and measurable effects');
  return c;
}

export function verificationLabel(ev, hasMatchingPublication) {
  if (hasMatchingPublication) return 'Matches a recent official publication (see below) — broadcast report consistent with it, still read the original';
  if ((ev.confirmationCount || 1) >= 2) return `Seen on ${ev.confirmationCount} broadcaster groups — multiple sightings of the same broadcast claim, not independent fact-checking`;
  return 'Unverified single-source broadcast observation';
}

// ---- Compact market mapping: structured per-instrument conditional direction --
// One entry per exposure: { instrument, direction, why } where direction is
// 'potentially bullish' | 'potentially bearish' | 'mixed' | 'unknown' — always
// conditional on verification, never a trade recommendation or price claim.
function econOf(h) {
  if (/\b(uk|britain|british|united kingdom|ons|bank of england|boe)\b/.test(h)) return { name: 'UK', bank: 'Bank of England', currency: 'the British pound', bonds: 'UK government bonds (gilts)', yields: 'gilt yields' };
  if (/\b(eurozone|euro area|euro-area|ecb|european central bank)\b/.test(h)) return { name: 'euro area', bank: 'the European Central Bank', currency: 'the euro', bonds: 'euro-area government bonds', yields: 'euro-area bond yields' };
  return { name: 'US', bank: 'the Federal Reserve', currency: 'the US dollar', bonds: 'US government bonds (Treasuries)', yields: 'Treasury yields' };
}

// Verified issuer identity mapping — ONLY exact explicit company names map to
// tickers; never infer a company from sector or topic words. Small deliberate
// dictionary of globally significant frequently-televised issuers.
const ISSUERS = [
  { pattern: /\bnvidia\b/, name: 'NVIDIA', ticker: 'NVDA' },
  { pattern: /\bapple\b/, name: 'Apple', ticker: 'AAPL' },
  { pattern: /\bmicrosoft\b/, name: 'Microsoft', ticker: 'MSFT' },
  { pattern: /\btesla\b/, name: 'Tesla', ticker: 'TSLA' },
  { pattern: /\bamazon\b/, name: 'Amazon', ticker: 'AMZN' },
  { pattern: /\bmeta\b/, name: 'Meta', ticker: 'META' },
  { pattern: /\b(alphabet|google)\b/, name: 'Alphabet', ticker: 'GOOGL' },
];
export function issuerOf(h) {
  for (const i of ISSUERS) if (i.pattern.test(h)) return i;
  return null;
}

// Exact validated rate-surprise mapping. Positive diff means the post-decision
// rate level is higher than the validated pre-release consensus — relatively
// hawkish even when the decision itself was a cut. The wording deliberately
// avoids unqualified jargon and never equates consensus with market pricing.
function rateSurpriseMap(rs, e, h) {
  // This milestone is deliberately FOMC/US-only. Do not let a future or malformed
  // non-USD assessment reuse the hardcoded USD mechanism below.
  if (rs?.currency !== 'USD' || e.name !== 'US') return null;
  if (!rs?.applicable || !rs.exactIdentity || !rs.officialActual || !headlineMatchesRateAssessment(rs, h)) return null;
  const currency = e.currency;
  const shortYields = e.name === 'US' ? 'short Treasury yields' : e.yields;
  if (rs.status === 'hawkish' || rs.status === 'dovish') {
    const hawkish = rs.status === 'hawkish';
    const dir = hawkish ? 'potentially bullish' : 'potentially bearish';
    return {
      causal: hawkish
        ? 'Rates beat consensus; higher returns can draw money into USD deposits, lifting USD and short yields — consensus is not market pricing.'
        : 'Rates miss consensus; lower returns can move money abroad, selling USD and lowering short yields — consensus is not market pricing.',
      established: true,
      exposures: [
        { instrument: currency, direction: dir, why: `actual rate is ${hawkish ? 'above' : 'below'} validated pre-release consensus; consensus is not market pricing` },
        { instrument: shortYields, direction: dir, why: 'expected policy rates move in the same direction as the validated surprise' },
        { instrument: 'rate-sensitive shares', direction: 'unknown', why: 'borrowing-cost effects can conflict with growth and inflation context' },
      ],
    };
  }
  if (rs.status === 'in-line') {
    return {
      causal: 'US rates matched the pre-release consensus, so there is no automatic currency or yield move from surprise; guidance and economic context can still matter.',
      established: true,
      exposures: [
        { instrument: currency, direction: 'unknown', why: 'decision matched validated consensus — no automatic surprise move' },
        { instrument: shortYields, direction: 'unknown', why: 'decision matched validated consensus — no automatic surprise move' },
        { instrument: 'rate-sensitive shares', direction: 'unknown', why: 'guidance and economic context remain unknown' },
      ],
    };
  }
  if (rs.status === 'missing-consensus' || rs.status === 'conflicting-consensus') {
    const conflict = rs.status === 'conflicting-consensus';
    return {
      causal: conflict
        ? 'Validated pre-release forecasts conflict, so the decision cannot be honestly compared with consensus; direction remains unknown.'
        : 'An official US rate decision is verified, but no validated pre-release forecast exists; direction is unknown rather than inferred from the rate change.',
      established: true,
      exposures: [
        { instrument: currency, direction: 'unknown', why: conflict ? 'validated forecasts conflict' : 'validated pre-release forecast missing' },
        { instrument: shortYields, direction: 'unknown', why: conflict ? 'validated forecasts conflict' : 'validated pre-release forecast missing' },
        { instrument: 'rate-sensitive shares', direction: 'unknown', why: 'surprise and policy context unknown' },
      ],
    };
  }
  return null;
}

// Returns { causal, exposures[], established } — compact truth-preserving
// market map. established=false means no specific market impact established.
export function compactMarketMap(ev) {
  const h = String(ev.canonicalHeadline || '').toLowerCase();
  const tags = ev.taxonomy || [];
  const none = (why) => ({ causal: null, exposures: [], established: false, unknownReason: why });

  // --- company-specific disclosures, ONLY with verified issuer identity ---
  // Strict subject-binding: the issuer must be the grammatical SUBJECT of the
  // disclosure/legal/guidance event. Denials, negations, negative findings,
  // speculation and third-party actions NEVER establish issuer events.
  const issuer = issuerOf(h);
  if (issuer) {
    // multiple distinct issuers -> ambiguous subject binding, never attribute
    const distinct = new Set();
    for (const i of ISSUERS) {
      const m = h.match(new RegExp(i.pattern.source, 'g'));
      if (m) for (const _ of m) distinct.add(i.ticker);
    }
    if (distinct.size > 1) return none('multiple issuers named — event subject cannot be unambiguously bound');
    // company-vs-word disambiguation: 'apple growers/orchard/harvest' is the
    // fruit industry, not Apple Inc; similar guards for common false friends
    const issuerIdx = h.search(issuer.pattern);
    const afterIssuer = h.slice(issuerIdx, issuerIdx + 40);
    if (/^apple (growers|orchard|orchards|harvest|fruit|pie|farmers|crop|crops)\b/.test(afterIssuer)) {
      return none('fruit-industry usage, not the company');
    }
    // speculation/future possibility is not an established event
    if (/\b(may|might|could|expected to|likely to|considering|weighing|rumou?r(?:ed|s)?|reportedly planning|plans to|set to|poised to)\b/.test(h)) {
      return none('speculative or future possibility — not an established event');
    }
    // denials and negative findings are NOT positive issuer events — treating
    // a denial as a probe would invert the meaning entirely
    if (/\b(denies|denied|denying|no evidence|no material weaknesses?|no weaknesses|not aware of|without merit|rejects?|dismisses?)\b/.test(h)) {
      return none('denial or negative finding — no adverse issuer event established');
    }
    // third-party attribution: the legal/disclosure event belongs to a supplier,
    // rival, customer or partner — not the issuer. Reporting frames like
    // 'X reports that supplier faces...' must not bind to X.
    if (/\b(supplier|suppliers|supplier's|rival|rivals|competitor|competitors|customer|customers|partner|partners|contractor|contractors)\b/.test(h)
        && /\b(faces?|facing|hit by|subject of|named in|accused)\b/.test(h)) {
      return none('legal action targets a third party, not the issuer');
    }
    const instrument = `${issuer.ticker} (${issuer.name} shares)`;
    // subject-binding heuristic: issuer mention must precede the event keyword
    // within 80 chars (e.g. 'NVIDIA says identified material weaknesses') or
    // the event must explicitly attach 'at/by/of <issuer>' within 30 chars after
    const bound = (kwIdx) => {
      if (kwIdx < 0) return false;
      return issuerIdx >= 0 && issuerIdx <= kwIdx && kwIdx - issuerIdx <= 80;
    };
    const mwMatch = h.match(/\b(material\s+\w*\s*weakness(?:es)?|internal controls? (?:were |was )?not effective|disclosure controls? (?:were |was )?not effective)\b/);
    const dfMatch = h.match(/\b(files? delayed|delayed (?:its )?(?:10-q|10-k|quarterly|annual)|late filing|delay in filing)\b/);
    const probeMatch = h.match(/\b(probe|probes|investigation|investigating|subpoena|charged|indictment|lawsuit|sued)\b/);
    const upMatch = h.match(/\b(raises? (?:its )?(?:guidance|forecast|outlook)|beats? (?:expectations|estimates)|profit (?:jumps|surges|beats))\b/);
    const downMatch = h.match(/\b(cuts? (?:its )?(?:guidance|forecast|outlook)|warns? (?:of |on )?(?:profit|revenue|sales)|misses? (?:expectations|estimates)|profit (?:falls|slumps|misses))\b/);
    if ((mwMatch && bound(mwMatch.index)) || (dfMatch && bound(dfMatch.index))) {
      return {
        causal: `A reporting-control problem means ${issuer.name}'s own financial reporting may be unreliable — a governance concern, not proof of fraud or of business decline.`,
        established: true,
        exposures: [
          { instrument, direction: 'potentially bearish', why: 'investors typically demand a higher risk premium when reporting reliability is uncertain — conditional on the disclosure being confirmed' },
        ],
      };
    }
    if (probeMatch && bound(probeMatch.index)) {
      return {
        causal: `An investigation or legal action involving ${issuer.name} creates legal and regulatory uncertainty — it is not proof of guilt.`,
        established: true,
        exposures: [
          { instrument, direction: 'potentially bearish', why: 'uncertainty about fines, restrictions or management distraction raises risk — conditional on the report being accurate' },
        ],
      };
    }
    if (upMatch && !downMatch && bound(upMatch.index)) {
      return {
        causal: `Stronger guidance or results lift expected future earnings at ${issuer.name}; investors often reward higher expected cash flows, which can support the share price.`,
        established: true,
        exposures: [
          { instrument, direction: 'potentially bullish', why: 'better expected earnings usually support the share price — conditional on confirmation' },
        ],
      };
    }
    if (downMatch && bound(downMatch.index)) {
      return {
        causal: `Weaker guidance or results lower expected future earnings at ${issuer.name}; investors often pay less when expected cash flows fall, which can weigh on the share price.`,
        established: true,
        exposures: [
          { instrument, direction: 'potentially bearish', why: 'worse expected earnings usually weigh on the share price — conditional on confirmation' },
        ],
      };
    }
    return none(
      `${issuer.name} is named but no specific disclosure, legal or guidance event is established`);
  }

  // central bank rate decision (not commentary — checked by caller/evidence)
  if (tags.includes('central-banks')) {
    const cut = /\b(emergency (?:interest )?rate cut|cuts? (?:its |the |interest |policy |benchmark )*rates?|rate cut|lowers? (?:its |the |interest |policy |benchmark )*rates?)\b/.test(h);
    const hike = /\b(emergency (?:interest )?rate hike|rate hike|raises? (?:its |the |interest |policy |benchmark )*rates?|hikes? (?:its |the |interest |policy |benchmark )*rates?)\b/.test(h);
    const uncertain = /\b(expected to|expected (?:rate )?(?:cut|hike)|(?:rate )?(?:cut|hike) expected|decision expected|expects|forecast|could|may|might|whether|weighs|considers|calls for|urges|rumou?r|pressure|preview|no rate cut|not cut|unlikely|says|said|comments|speech|testifies|speaks)\b/.test(h) || h.includes('?');
    const knownBank=/\b(uk|britain|british|bank of england|boe|eurozone|euro area|ecb|european central bank|us|u\.s\.|united states|federal reserve|fed|fomc)\b/.test(h);
    if (!knownBank) return none('Central bank not identified; no specific market link');
    if (/\b(inflation (?:has remained|remains|is|stays) too high|inflation remains elevated|inflation still too high)\b/.test(h) && !cut && !hike) {
      const e=econOf(h);
      return {established:true,causal:'Persistent inflation could delay rate cuts, supporting the currency and lifting yields if rate expectations rise.',exposures:[{instrument:e.currency,direction:'potentially bullish',why:'if expectations shift toward higher rates'},{instrument:e.yields,direction:'potentially bullish',why:'if rate expectations rise'},{instrument:'rate-sensitive shares',direction:'potentially bearish',why:'higher borrowing costs'}]};
    }
    const e = econOf(h);
    const surprise = rateSurpriseMap(ev.scoreMeta?.releaseSurprise, e, h);
    if (surprise) return surprise;
    const fxCode = e.name === 'UK' ? 'GBP' : e.name === 'euro area' ? 'EUR' : 'USD';
    const hold = /\b(holds? (?:its |the |interest |policy |benchmark )*rates?|keeps? (?:its |the |interest |policy |benchmark )*rates?|leaves? (?:its |the |interest |policy |benchmark )*rates?|maintains? (?:its |the |interest |policy |benchmark )*rates?|rates? (?:held|kept|left) (?:unchanged|steady)|interest rates steady)\b/.test(h);
    if (hold && !cut && !hike && !uncertain) return {
      causal: `Rates are unchanged; the effect depends on what investors expected. If they expected a rise, relative returns can disappoint and weaken ${fxCode} — forecast unknown.`,
      established: true,
      exposures: [
        { instrument: e.currency, direction: 'unknown', why: 'an unchanged rate can support or weaken the currency depending on the expected decision; forecast unknown' },
        { instrument: e.yields, direction: 'unknown', why: 'yields depend on whether investors expected a rise, cut, or hold; forecast unknown' },
        { instrument: 'rate-sensitive shares', direction: 'unknown', why: 'borrowing costs are unchanged, but the expected path and guidance matter; forecast unknown' },
      ],
    };
    if (cut && !hike && !uncertain) return {
      causal: `A rate cut makes borrowing cheaper; if investors expected a smaller cut, lower relative returns can move money abroad, selling ${fxCode} for foreign currencies and weakening ${fxCode} — forecast unknown.`,
      established: true,
      exposures: [
        { instrument: e.currency, direction: 'unknown', why: 'lower rates can weaken the currency only if the cut is larger than expected; forecast unknown' },
        { instrument: e.yields, direction: 'unknown', why: 'yields can fall if the cut is larger than expected; an in-line or smaller cut can differ — forecast unknown' },
        { instrument: 'rate-sensitive shares', direction: 'unknown', why: 'cheaper financing can help valuations, but growth-scare cuts can hurt shares; forecast and reason unknown' },
      ],
    };
    if (hike && !cut && !uncertain) return {
      causal: `A rate rise makes borrowing costlier; if investors expected a smaller rise, higher relative returns can attract money into ${fxCode} deposits, strengthening ${fxCode} — forecast unknown.`,
      established: true,
      exposures: [
        { instrument: e.currency, direction: 'unknown', why: 'higher rates can support the currency only if the rise is larger than expected; forecast unknown' },
        { instrument: e.yields, direction: 'unknown', why: 'yields can rise if the rise is larger than expected; an in-line or smaller rise can differ — forecast unknown' },
        { instrument: 'rate-sensitive shares', direction: 'unknown', why: 'costlier borrowing can compress valuations, but the expected path and growth outlook matter; forecast unknown' },
      ],
    };
    if (uncertain) return none('the evidence is commentary/expectation, not an actual decision — no policy change established');
    return none('policy direction or surprise not established by this evidence');
  }

  // inflation release — rise/fall vs prior is NOT a surprise vs forecasts
  if (tags.includes('macro-releases') && /\b(inflation|cpi|consumer price index|pce)\b/.test(h)) {
    const scheduledPreview = /\b(due\s+(?:tomorrow|today|later|this week)|tomorrow|next week|next month|report\s+due|data\s+due|preview|what to expect|upcoming)\b/.test(h)
      || /\b(inflation|cpi|consumer price index|pce)\s+(?:may|might|could|is expected to|expected to|is forecast to|forecast to|is projected to|projected to)\b/.test(h);
    if (scheduledPreview) return none('scheduled preview or forecast, not a released result');
    const numericReading = /\b(?:rises?|rose|increases?|increased|falls?|fell|eased|slowed|came in|comes in|printed|revised|was|were|at|to)\s+(?:to\s+|at\s+)?-?\d+(?:\.\d+)?\s*(?:percent|%)\b/.test(h);
    if (!numericReading) return none('inflation is mentioned, but no actual released numeric reading is established');
    const identified = /\b(uk|britain|british|united kingdom|ons)\b/.test(h) || /\b(us|u\.s\.|united states|american|bls)\b/.test(h) || /\b(eurozone|euro area)\b/.test(h);
    if (!identified) return none('the economy measured is not identified in the evidence');
    const e = econOf(h);
    const cash = e.name === 'UK' ? 'sterling deposits' : e.name === 'euro area' ? 'euro deposits' : 'dollar deposits';
    const bondNoun = e.name === 'UK' ? 'gilts' : e.name === 'euro area' ? 'euro-area bonds' : 'Treasuries';
    return {
      causal: `If ${e.name} inflation is higher than investors expected, traders may price higher interest rates: ${cash} become relatively more attractive while fixed-rate ${bondNoun} look less attractive — forecast unknown.`,
      established: true,
      exposures: [
        { instrument: e.currency, direction: 'unknown', why: 'higher-than-expected inflation can support the currency through higher relative rates; lower-than-expected can do the reverse — forecast unknown' },
        { instrument: e.bonds, direction: 'unknown', why: 'higher-than-expected inflation can push yields up and prices down; lower does the reverse — forecast unknown' },
      ],
    };
  }

  // geopolitical attack with Gulf/Saudi evidence
  if (tags.includes('geopolitical-sanctions') && /\b(projectile|missile|drone|airstrike|ballistic|attack|strike)\b/.test(h)) {
    const gulf = /\b(riyadh|saudi|gulf|hormuz|yemen|uae|qatar|kuwait|iran)\b/.test(h);
    if (!gulf) return none('location not established — cannot connect to specific markets');
    return {
      causal: `Attacks in the Gulf raise fear that regional oil supply could one day be disrupted; fear alone can move prices before any actual supply loss.`,
      established: true,
      exposures: [
        { instrument: 'crude oil (Brent/WTI)', direction: 'potentially bullish', why: 'supply-fear premium if escalation confirmed — fades on de-escalation or ample spare capacity' },
        { instrument: 'Gulf-region equities', direction: 'potentially bearish', why: 'elevated security risk raises the risk premium investors demand' },
        { instrument: 'shipping insurance/freight', direction: 'unknown', why: 'only affected if maritime routes are actually threatened — no such evidence here' },
      ],
    };
  }

  // energy supply disruption/recovery
  if (tags.includes('energy-supply')) {
    const refined = /\b(refinery|refineries|fuel|gasoline|diesel|petrol)\b/.test(h);
    const explicitOil = /\b(oil|crude|brent|wti)\b/.test(h);
    const explicitGas = !explicitOil && /\b(natural gas|lng|gas pipeline|gas supply|gas output|gas production)\b/.test(h);
    const asset = refined ? 'refined fuels (gasoline/diesel)' : explicitOil ? 'crude oil' : explicitGas ? 'natural gas' : null;
    const priceNoun = refined ? 'fuel prices' : explicitOil ? 'crude prices' : 'gas prices';
    const supplyNoun = refined ? 'fuel supply' : explicitOil ? 'oil supply' : 'gas supply';
    const scarceNoun = refined ? 'fuel' : explicitOil ? 'crude' : 'gas';
    const disruptionRe = /\b(shutdowns?|shut(?:s|down)?|closures?|closed|halts?|halted|disruptions?|outages?|supply cuts?|output cuts?|embargo(?:es|ed)?|blocked|curtail(?:ed|ment)?)\b/;
    const recoveryRe = /\b(resumes?|resumed|restarts?|restarted|reopens?|reopened|restored|restores?|returns? online|back online|increases output|production rises|supply increase)\b/;
    const disruption = disruptionRe.test(h);
    const recovery = recoveryRe.test(h);
    const noLoss = /\b(unaffected|not affected|no (?:material |actual |oil |gas |fuel |output |production |supply )*(?:loss|reduction|disruption|interruption)|without (?:loss|disruption|interruption)|avoids? disruption|averted|output (?:remains|is|stays) (?:unchanged|stable|normal)|continues? (?:normally|operating|running)|remains? (?:open|operational|running))\b/.test(h);
    const denied = /\b(denies|denied|denying|no truth to|rejects? reports?|dismisses? reports?|refutes?)\b/.test(h);
    const futureOrSpeculative = /\b(may|might|could|possibly|potentially|expected to|set to|poised to|considering|weighing|due to close|will close|will resume|will reopen|will restart|due to resume|due to reopen|due to restart|tomorrow|next week|next month|next year)\b/.test(h);
    const recoveryAfterPast = /\b(resumes?|resumed|restarts?|restarted|reopens?|reopened|restored|restores?|returns? online|back online)\b[^.]{0,60}\b(after|following)\b[^.]{0,80}\b(shutdown|shut down|closure|outage|repairs?|maintenance)\b/.test(h)
      || /\b(after|following)\b[^.]{0,80}\b(shutdown|shut down|closure|outage|repairs?|maintenance)\b[^.]{0,80}\b(resumes?|resumed|restarts?|restarted|reopens?|reopened|restored|restores?|returns? online|back online)\b/.test(h);
    const mixedContinuing = /\b(but|however|despite|while|ongoing|still|remains? (?:closed|shut|blocked)|continues? (?:closed|shut|blocked)|elsewhere)\b/.test(h);
    if (noLoss) return none('no actual loss of energy supply — output or deliveries are explicitly unaffected');
    if (denied) return none('denial or disputed report — no actual supply change established');
    if (disruption && !recovery && futureOrSpeculative) return none('possible or future disruption, not an actual supply loss');
    if (recovery && futureOrSpeculative) return none('possible or future restoration, not actual returning supply');
    if (recovery && disruption && (!recoveryAfterPast || mixedContinuing)) {
      return none('mixed restoration and continuing disruption evidence — net supply direction not established');
    }
    if (!asset) return none('the commodity affected is not identified (oil, gas or refined fuel)');
    if (disruption && !recovery) return {
      causal: `A disruption means less supply available to buy; if demand holds, buyers may pay more for scarce ${scarceNoun}, pushing ${priceNoun} up unless stockpiles or spare capacity offset it.`,
      established: true,
      exposures: [
        { instrument: asset, direction: 'potentially bullish', why: refined ? 'refinery outages cut fuel supply; crude itself may even soften as refineries buy less — they are different effects' : 'actual lost supply can raise prices if demand holds; stockpiles or spare capacity can offset the impact' },
      ],
    };
    if (recovery) return {
      causal: `Restarted ${explicitOil ? 'oil production' : supplyNoun} adds supply for buyers; if meaningful supply returns while demand is unchanged, reduced scarcity can push ${priceNoun} down unless remaining outages or stockpile rebuilding absorb it.`,
      established: true,
      exposures: [
        { instrument: asset, direction: 'potentially bearish', why: 'meaningful returning supply adds availability — demand strength or remaining outages can absorb it' },
      ],
    };
    return none('direction and size of any actual supply change not established');
  }

  // tropical cyclone / major storm — honest unknown unless verified exposure
  if (/\b(cyclone|hurricane|typhoon)\b/.test(h)) return none('storm location/path and exposed production unknown — no commodity, facility or region can be honestly linked yet');

  return none('no clear specific connection to any instrument established by the evidence');
}
