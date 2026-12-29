/**
 * location-identity.mjs — "is this the same place?" for the scanner's
 * (company, role) dedup.
 *
 * A multi-city programme is often posted city by city: one title, one URL and
 * one posting id per city. The (company, role) key alone collapses all of them
 * onto the first city seen. This module turns a posting's locations into a set
 * of normalized place tokens so the dedup can admit a city it has not seen yet
 * for that key, and nothing else.
 *
 * Fail-closed: a posting whose locations name no specific city (blank,
 * "Remote", a country or region on its own, any piece that is only that) has
 * NO tokens, which callers treat as "could be anywhere": a duplicate of
 * whatever is still open.
 *
 * It also says WHEN: a role that left its board and comes back at least
 * REOPEN_AFTER_DAYS later is a new opening (yearly programmes reuse the title
 * and the city), not a duplicate.
 *
 * Pure: no IO.
 */

import { splitLocations } from './listing-fields.mjs';

/** Sentinel token: this key was seen somewhere unknown, so it blocks every city. */
export const ANY_LOCATION = '*';

// Work-mode and office words that say nothing about the place.
const MARKER_RE =
  /\b(?:fully\s+remote|full\s+remote|remote(?:\s+first)?|hybrid|on[\s-]?site|in[\s-]?office|office|hq|headquarters|campus|flexible|work\s+from\s+home|wfh|home[\s-]?based)\b/g;

// Areas wider than a city (generic reference data).
const REGIONS = new Set([
  'europe', 'emea', 'eu', 'european union', 'worldwide', 'global', 'international', 'anywhere',
  'multiple locations', 'various', 'various locations', 'nordics', 'benelux', 'dach', 'apac',
  'americas', 'latam', 'north america', 'south america', 'asia', 'africa', 'middle east',
]);

// Placeholders some boards print instead of the places: "2 Locations", "+3 more".
const COUNT_RE = /^(?:\+?\d+\s*(?:more\s*)?(?:locations?|cities|offices|sites|more)|multiple|several\s+locations)$/;

// Country names (generic reference data). A country alone is not a city.
const COUNTRIES = new Set([
  'spain', 'ireland', 'netherlands', 'the netherlands', 'holland', 'denmark', 'united kingdom', 'uk',
  'great britain', 'england', 'scotland', 'wales', 'northern ireland', 'italy', 'germany', 'deutschland',
  'france', 'portugal', 'belgium', 'sweden', 'switzerland', 'austria', 'finland', 'norway', 'poland',
  'czechia', 'czech republic', 'luxembourg', 'greece', 'hungary', 'romania', 'bulgaria', 'croatia',
  'slovenia', 'slovakia', 'estonia', 'latvia', 'lithuania', 'iceland', 'united states',
  'united states of america', 'usa', 'us', 'canada', 'australia', 'india', 'singapore', 'japan',
  'brazil', 'mexico', 'turkey', 'ukraine', 'serbia', 'espana', 'italia', 'nederland',
]);

// Local spellings of the same city (after accent folding).
const CITY_ALIASES = new Map([
  ['munchen', 'munich'], ['muenchen', 'munich'], ['milano', 'milan'], ['lisboa', 'lisbon'],
  ['koln', 'cologne'], ['koeln', 'cologne'], ['wien', 'vienna'], ['praha', 'prague'],
  ['den haag', 'the hague'], ['\'s-gravenhage', 'the hague'], ['bruxelles', 'brussels'],
  ['brussel', 'brussels'], ['roma', 'rome'], ['warszawa', 'warsaw'], ['kobenhavn', 'copenhagen'],
  ['goteborg', 'gothenburg'], ['geneve', 'geneva'], ['firenze', 'florence'], ['torino', 'turin'],
  ['napoli', 'naples'], ['sevilla', 'seville'], ['frankfurt am main', 'frankfurt'],
]);

const fold = (s) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

/**
 * The city tokens of ONE location string ("Lyon, France", "Hybrid - Porto",
 * "Berlin (DE)"), or null when it names no specific city. Every non-country,
 * non-region comma part counts as a token, so an unsplit "Lyon, Porto" carries
 * both (over-matching is the safe side).
 *
 * @param {string} location
 * @returns {string[]|null}
 */
export function placeTokens(location) {
  const raw = fold(location).replace(/[([][^)\]]*[)\]]/g, ' ');
  const parts = raw
    .split(/,|\s[-–—]\s|[–—]/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out = [];
  for (const part of parts) {
    if (/^[A-Z]{2,3}$/.test(part)) continue; // region / country code: "TX", "NL", "USA"
    let p = part.toLowerCase().replace(MARKER_RE, ' ');
    p = p.replace(/^greater\s+/, '').replace(/\s+(?:metropolitan\s+area|metro\s+area|area|region)$/, '');
    p = p.replace(/[.\s]+/g, ' ').replace(/^[\s:/-]+|[\s:/-]+$/g, '').trim();
    if (!p || COUNTRIES.has(p) || REGIONS.has(p) || COUNT_RE.test(p)) continue;
    const city = CITY_ALIASES.get(p) || p;
    if (!out.includes(city)) out.push(city);
  }
  return out.length ? out : null;
}

/**
 * The place tokens of a posting, from every location string it carries (the
 * source `location`, a split `locations` list, …). Each string is split into
 * single places first. Returns an empty Set when the posting's place is
 * unknown: no location at all, or any piece that names no city ("Lyon; Remote"
 * could be anywhere).
 *
 * @param {Iterable<string|null|undefined>} strings
 * @returns {Set<string>}
 */
export function locationTokens(strings) {
  const pieces = splitLocations([...(strings || [])].filter((s) => s && String(s).trim()).map(String));
  const tokens = new Set();
  for (const piece of pieces) {
    const t = placeTokens(piece);
    if (!t) return new Set();
    for (const x of t) tokens.add(x);
  }
  return tokens;
}

// ── City words in a job title ───────────────────────────────────────────────

// Hub cities (generic reference data) a title may end with: "… - Dublin".
const HUB_CITIES = new Set([
  'dublin', 'berlin', 'london', 'madrid', 'paris', 'amsterdam', 'munich', 'barcelona', 'copenhagen',
  'stockholm', 'valencia', 'rotterdam', 'eindhoven', 'utrecht', 'manchester', 'cambridge', 'edinburgh',
  'hamburg', 'dusseldorf', 'stuttgart', 'porto', 'zurich', 'zuerich', 'helsinki', 'oslo', 'krakow',
  'budapest', 'bucharest', 'athens', 'lyon', 'antwerp', 'cork', 'aarhus', 'malmo', 'basel',
  ...CITY_ALIASES.keys(), ...CITY_ALIASES.values(),
]);

/**
 * Is `text` nothing but city names ("Dublin", "Lisbon / Madrid", "Milan, Italy",
 * "Berlin (Hybrid)")? A country or region on its own is NOT: in a hub posting
 * "… - Italy" is the market the job serves, i.e. a different job from
 * "… - Germany".
 */
export function isCityPhrase(text) {
  const parts = fold(text).toLowerCase().replace(MARKER_RE, ' ').replace(/[()[\]]/g, ' ')
    .split(/[,/&]|\band\b/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return parts.some((p) => HUB_CITIES.has(p)) && parts.every((p) => HUB_CITIES.has(p) || COUNTRIES.has(p));
}

// ── Where and when a role was last seen ─────────────────────────────────────

/**
 * How long a role must have been off its board before a new posting of it, in
 * the same city, counts as a new opening instead of a re-post. Yearly
 * programmes come back under the same title and city with a new posting id;
 * boards also swap one id for another within days, which is still one job.
 */
export const REOPEN_AFTER_DAYS = 30;

const day = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || '') ? Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) : NaN);

/** Whole days from ISO date `a` to `b` (NaN when either is missing). */
export function daysBetween(a, b) {
  return Math.round((day(b) - day(a)) / 86_400_000);
}

/**
 * Record that `key` was seen at `tokens` (empty = unknown → ANY_LOCATION,
 * which blocks every later city for that key), last on `lastSeen` (ISO date).
 * With no date the record never goes stale.
 *
 * @param {Map<string, Map<string, string>>} map key → place token → last seen
 * @param {string} key
 * @param {Set<string>|Iterable<string>} tokens
 * @param {string} [lastSeen]
 */
export function recordLocations(map, key, tokens, lastSeen = '') {
  if (!map || !key) return;
  let places = map.get(key);
  if (!places) { places = new Map(); map.set(key, places); }
  const list = [...(tokens || [])];
  const date = Number.isNaN(day(lastSeen)) ? '' : lastSeen.slice(0, 10);
  for (const t of list.length ? list : [ANY_LOCATION]) {
    const old = places.get(t);
    if (old === undefined) places.set(t, date);
    else if (old !== '') places.set(t, date === '' || date > old ? date : old);
  }
}

/**
 * True when a posting of an already-seen `key` is not the job seen before:
 * every place it was seen in either is a different city, or had been gone for
 * `reopenAfterDays` when this posting opened (`openedOn`). A key missing from
 * `map` was seen somewhere unknown, and an unknown place on either side matches
 * every city. Without `openedOn` nothing goes stale.
 *
 * @param {Map<string, Map<string, string>>|undefined} map
 * @param {string} key
 * @param {Set<string>} tokens
 * @param {{openedOn?: string, reopenAfterDays?: number}} [opts]
 */
export function isNewLocation(map, key, tokens, { openedOn = '', reopenAfterDays = REOPEN_AFTER_DAYS } = {}) {
  const places = map && key ? map.get(key) : null;
  if (!places || places.size === 0) return false;
  for (const [place, lastSeen] of places) {
    const elsewhere = tokens?.size > 0 && place !== ANY_LOCATION && !tokens.has(place);
    if (!elsewhere && !(daysBetween(lastSeen, openedOn) >= reopenAfterDays)) return false;
  }
  return true;
}
