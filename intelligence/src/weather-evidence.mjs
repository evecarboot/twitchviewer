// Conservative typed weather/exposure evidence. This module never infers that
// a storm implies economic damage; it only structures explicit, same-event
// claims already present in bounded evidence text.
export function parseWeatherClaim(headline, evidenceText = '') {
  const h = String(headline || '').toLowerCase();
  const t = String(evidenceText || '').toLowerCase();
  const storm = h.match(/\b(?:cyclone|hurricane|typhoon)\s+([a-z]{3,})/);
  const name = storm?.[1] || null;
  const stormType = (h.match(/\b(cyclone|hurricane|typhoon|tropical storm|flood|drought)\b/) || [])[1] || null;
  const locations = [...new Set((h.match(/\b(texas|louisiana|florida|gulf coast|madagascar|philippines|japan|australia|india|bangladesh|caribbean|mexico|singapore|houston|new orleans)\b/g) || []))];
  const evidenceHas = (re) => re.test(t);
  const exposureRules = [
    ['port-closure', /\b(port|harbou?r|terminal)\b[\s\S]{0,80}\b(closed|closure|shut|suspended)\b|\b(closed|closure|shut|suspended)\b[\s\S]{0,80}\b(port|harbou?r|terminal)\b/],
    ['port-reopening', /\b(port|harbou?r|terminal)\b[\s\S]{0,80}\b(reopened|reopening|resumed|resumes)\b|\b(reopened|reopening|resumed|resumes)\b[\s\S]{0,80}\b(port|harbou?r|terminal)\b/],
    ['oil-production-interruption', /\b(oil production|oil output|crude production|offshore production)\b[\s\S]{0,80}\b(shut|halted|interrupted|suspended|curtailed)\b|\b(shut|halted|interrupted|suspended|curtailed)\b[\s\S]{0,80}\b(oil production|oil output|crude production|offshore production)\b/],
    ['refinery-disruption', /\brefiner(?:y|ies)\b[\s\S]{0,80}\b(shut|halted|closed|disrupted|damaged)\b|\b(shut|halted|closed|disrupted|damaged)\b[\s\S]{0,80}\brefiner(?:y|ies)\b/],
    ['crop-loss', /\b(crop|crops|wheat|rice|cocoa|coffee|sugar|cotton)\b[\s\S]{0,80}\b(destroyed|damaged|lost|losses|ruined)\b|\b(destroyed|damaged|lost|losses|ruined)\b[\s\S]{0,80}\b(crop|crops|wheat|rice|cocoa|coffee|sugar|cotton)\b/],
    ['no-impact', /\b(no damage|without damage|no impact|no supply impact|operations unaffected|remained offshore)\b/],
  ];
  const exposures = exposureRules.filter(([, re]) => evidenceHas(re)).map(([x]) => x);
  const forecast = /\b(forecast|expected|watch|warning|could|may|approaching|projected)\b/.test(h);
  const actualWords = /\b(landfall|struck|hit|closed|shut|damaged|destroyed|interrupted|suspended)\b/.test(h + ' ' + t);
  const restoration = exposures.includes('port-reopening') || /\b(reopen|resumes?|restored)\b/.test(h + ' ' + t);
  return {
    stormType, stormName: name, locations,
    isWeather: !!stormType,
    sameNamedStorm: !!(name && new RegExp('\\b' + name + '\\b').test(t)),
    forecast, actualWords, restoration,
    exposures,
    noImpact: exposures.includes('no-impact'),
    contradictory: (exposures.includes('port-closure') && exposures.includes('port-reopening'))
      || (exposures.includes('no-impact') && exposures.some((x) => x !== 'no-impact')),
  };
}

export function weatherClaimSupport(headline, articleText, publishedAt = null, eventObservedAt = null) {
  const p = parseWeatherClaim(headline, articleText);
  if (!p.isWeather) return null;
  const eventDay = String(eventObservedAt || '').slice(0, 10);
  const evidenceDay = String(publishedAt || '').slice(0, 10);
  return {
    sameNamedStorm: p.sameNamedStorm,
    sameLocation: !p.locations.length || p.locations.some((x) => String(articleText || '').toLowerCase().includes(x)),
    current: !!(eventDay && evidenceDay && eventDay === evidenceDay),
    occurrenceDate: eventDay && evidenceDay && eventDay === evidenceDay ? evidenceDay : null,
    publicationNotObservationTime: true,
    forecastNotActual: p.forecast && !p.actualWords,
    contradictory: p.contradictory,
    exposureType: p.exposures.find((x) => x !== 'no-impact') || null,
    noImpact: p.noImpact,
    restoration: p.restoration,
    locations: p.locations,
  };
}
