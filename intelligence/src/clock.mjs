// UTC storage + Europe/London display timestamps.
const londonFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hour12: false,
});

export function utcNow() {
  return new Date().toISOString();
}

export function londonNow(date = new Date()) {
  return londonFmt.format(date) + ' Europe/London';
}

// Europe/London wall-clock fields for scheduling (DST-aware via Intl).
export function londonParts(date = new Date()) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false, weekday: 'short',
  }).formatToParts(date)) {
    parts[p.type] = p.value;
  }
  return {
    year: +parts.year, month: +parts.month, day: +parts.day,
    hour: +parts.hour, minute: +parts.minute, second: +parts.second,
    weekday: parts.weekday,
  };
}

// Milliseconds until the next occurrence of hh:mm in Europe/London.
export function msUntilLondonTime(hour, minute, from = new Date()) {
  // Probe-forward approach: find the next instant whose London wall-clock
  // matches hh:mm. Accurate across DST transitions because it inspects real
  // London wall time rather than assuming fixed UTC offsets.
  const target = hour * 60 + minute;
  const cur = londonParts(from);
  const curMin = cur.hour * 60 + cur.minute + cur.second / 60;
  let guessMs = from.getTime();
  if (curMin < target) {
    guessMs += (target - curMin) * 60000;
  } else {
    guessMs += (target - curMin + 24 * 60) * 60000;
  }
  // Correct for any DST transition between now and the target: re-read the
  // London wall time at the guess and adjust.
  for (let i = 0; i < 3; i++) {
    const probe = londonParts(new Date(guessMs));
    const probeMin = probe.hour * 60 + probe.minute + probe.second / 60;
    const diff = target - probeMin;
    if (Math.abs(diff) < 0.02) break;
    guessMs += diff * 60000;
  }
  return guessMs - from.getTime();
}
