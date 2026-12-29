/**
 * network-core.mjs — pure logic for the referral / networking tracker.
 *
 * THE PROBLEM THIS SOLVES
 * A warm referral is the single highest-ROI move in a job search: it lifts
 * response rates far above a cold application. But the system only tracked 1:1
 * outreach *touches* (`data/outreach.md` → `outreach-core.mjs`), not the network
 * *around* a target company — who the candidate already knows (or is one hop
 * from) at companies sitting in their pipeline. This module maps that network
 * onto the pipeline and surfaces the best referral path for any application.
 *
 * HOW IT COMPLEMENTS OUTREACH (does not duplicate it)
 *   - `outreach.md`  : a LOG of messages already SENT, with cadence/nudge state.
 *                      Answers "who do I need to follow up with, and when?".
 *   - `network.md`   : a static ROSTER of people the candidate KNOWS, with how
 *                      warm and how many hops away they are. Answers "for THIS
 *                      application, who is my best path in?" — the asset that
 *                      *precedes* an outreach touch. Once the candidate actually
 *                      reaches out, that touch is logged in `outreach.md`; the
 *                      two layers chain (network → pick path → outreach → cadence).
 *
 * Everything here is a pure function of its inputs — no filesystem, no clock,
 * no network — so it is exhaustively unit-testable. The I/O wrapper that reads
 * `data/network.md` + the pipeline files lives in `scripts/network.mjs`.
 *
 * --- data/network.md table schema ---
 * | # | Name | Company | Title | Relationship | Degree | Via | Last Contact | Notes |
 *   #             sequential row id
 *   Name          the person's name
 *   Company       where they currently work (matched against the pipeline)
 *   Title         their role (free text; used to gauge referral leverage)
 *   Relationship  how well the candidate knows them: strong | medium | weak
 *   Degree        1 = you know them directly · 2 = a mutual could introduce you
 *   Via           for a 2nd-degree contact, the 1st-degree person who bridges
 *                 (blank for 1st-degree)
 *   Last Contact  YYYY-MM-DD you last spoke (optional — informs "is this warm
 *                 still?"); blank/n/d if never or unknown
 *   Notes         anything (how you know them, what they own, what to ask)
 *
 * NO HARDCODED USER DATA: this module ships zero names, companies, schools, or
 * scores. Everything is derived from the caller's `network.md` + pipeline text.
 */

import { normalizeCompany } from './dedup-index.mjs';
import { parseScoutingRow } from './scouting-core.mjs';
import { decisionForStatus, listingDecisions } from './listing-decisions.mjs';

/* ───── Company key (the one every writer shares) ───────────────────
 * The network matcher and the dedup index must agree on what "the same company"
 * is, so this is `normalizeCompany` from dedup-index.mjs (a leaf: no tracker
 * internals). Locked by a cross-check test against scouting-core's companyKey.
 */

/** Strict company dedup key: lowercase, strip every non-alphanumeric; diacritics fold, non-Latin names hash. */
export function companyKey(name) {
  return normalizeCompany(name);
}

/* ───── Relationship strength, degree & referral leverage → a "warmth" score ─
 * The score ranks referral paths so the contact who can most help you land
 * *this* job floats to the top for a given company. It is intentionally simple
 * and explainable:
 *
 *   warmth = strengthWeight × degreeFactor × recencyFactor × leverageFactor
 *
 * - strength: a direct, strong tie is worth far more than a weak acquaintance.
 * - degree:   a 1st-degree contact you can message directly beats a 2nd-degree
 *             one that needs a warm intro (which itself beats a cold app).
 * - recency:  a tie you've touched recently is "warmer" than a dormant one; an
 *             unknown/never date is treated as neutral, never penalized to zero
 *             (an old colleague is still a real tie).
 * - leverage: WHO they are relative to the role you want. `contacto.md` § Step 2
 *             ranks referral paths Hiring Manager > Peer > Recruiter > anyone-
 *             else, because the person who owns the req (or does the job) can
 *             actually move you forward, while a strong tie in an unrelated
 *             function mostly can't. Without this the script disagreed with its
 *             own mode — a strong-but-irrelevant contact outranked the medium-
 *             tie hiring manager. Leverage realigns them. A contact whose role
 *             we can't read is neutral (1.0), never penalized.
 */

export const STRENGTH_WEIGHT = { strong: 3, medium: 2, weak: 1 };
export const DEGREE_FACTOR = { 1: 1.0, 2: 0.6 };

/* ───── Referral leverage from the contact's title ───────────────────────────
 * Four tiers, mirroring the priority order in modes/contacto.md § Step 2:
 *   manager   — leads/owns the team that's hiring for the role's function
 *               (highest: owns the req, feels the pain it's meant to solve).
 *   peer      — does the same kind of work the target role is (best *referral*
 *               path; a peer who likes you drops your name internally). A
 *               manager in an *unrelated* function also lands here — they lead a
 *               team, just not yours.
 *   recruiter — owns the funnel; useful for logistics, weaker as a referral.
 *   neutral   — title unreadable or in an unrelated, non-leadership function; a
 *               tie is still a tie (never zeroed), it just gets no role lift.
 *
 * The multipliers are deliberately bounded (≤1.3) so relationship strength
 * stays the dominant axis: leverage breaks ties between *comparable* contacts —
 * at equal strength/degree/recency, the hiring manager (×1.3 = 2.6 for a medium
 * tie) edges out a random same-warmth tie (×1.0 = 2.0) — but it never lets a
 * weak-tie manager (×1.3 = 1.3) leapfrog a strong direct peer (×1.2 = 3.6). You
 * can't be referred by someone who barely knows you, however senior they are.
 */
export const LEVERAGE_FACTOR = { manager: 1.3, peer: 1.2, recruiter: 0.95, neutral: 1.0 };

// Seniority/leadership cues (function-agnostic). A title hitting these leads a
// team; whether it's *your* team is decided by sharesFunction below.
const MANAGER_CUES = [
  /\b(?:head|chief|vp|vice[- ]president|director|lead|leads?|manager|principal|founder|co-?founder|owner|partner|cto|cpo|ceo|coo|cfo|cmo|gm)\b/i,
  /\bgeneral manager\b/i,
];
// Talent/HR cues — these win over manager cues so a "Talent Acquisition
// Manager" reads as a recruiter, not the hiring manager.
const RECRUITER_CUES = [
  /\b(?:recruit(?:er|ing|ment)?|talent|sourcer|sourcing|hr\b|human resources|talent acquisition|ta\b)\b/i,
  // "People" team / People ops / Head of People = HR/talent, not the hiring mgr.
  /\bpeople\b/i,
];

/** Normalize free-text into significant lowercase word tokens (≥3 chars). */
function titleTokens(s) {
  return String(s ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
}

// Generic role/seniority words that don't signal a shared *function*, so they
// shouldn't make a "Senior Recruiter" read as a peer of a "Senior Engineer".
const GENERIC_ROLE_WORDS = new Set([
  'senior', 'junior', 'staff', 'principal', 'lead', 'head', 'chief', 'manager',
  'director', 'associate', 'intern', 'trainee', 'specialist', 'officer',
  'executive', 'coordinator', 'the', 'and', 'for', 'team', 'global', 'group',
]);

/** Stem a function word so morphological variants collide: engineer ≈
 * engineering (both → "engin"), design ≈ designer, market ≈ marketing, analyst
 * ≈ analytics. Crude but deterministic: lowercase, then repeatedly trim common
 * suffixes until stable (so multi-suffix words like "engineering" reduce to the
 * same base as "engineer"), never below a 4-char stem. (No external stemmer —
 * this stays a zero-dep leaf module.) */
const STEM_SUFFIXES = ['ing', 'eer', 'ers', 'er', 'or', 'ics', 'ist', 'es', 's'];
function stem(word) {
  let w = word;
  let changed = true;
  while (changed) {
    changed = false;
    for (const suf of STEM_SUFFIXES) {
      if (w.length - suf.length >= 4 && w.endsWith(suf)) {
        w = w.slice(0, -suf.length);
        changed = true;
        break;
      }
    }
  }
  return w;
}

/**
 * Does the contact's title share a *function* with any target role title?
 * e.g. contact "Product Designer" vs target "Senior Product Designer" → true
 * (product/design); "Head of Engineering" vs "Software Engineer" → true (both
 * stem to "engine"); "Recruiter" vs "Software Engineer" → false. Generic
 * seniority words are ignored so they don't create false peers. Pure.
 */
export function sharesFunction(title, targetRoles = []) {
  const cstems = new Set(
    titleTokens(title).filter((w) => !GENERIC_ROLE_WORDS.has(w)).map(stem),
  );
  if (!cstems.size) return false;
  for (const role of targetRoles || []) {
    for (const w of titleTokens(role)) {
      if (!GENERIC_ROLE_WORDS.has(w) && cstems.has(stem(w))) return true;
    }
  }
  return false;
}

/**
 * Classify a contact's referral-leverage tier from their title and the roles the
 * target company is hiring for. Recruiter cues win over manager cues (a "Talent
 * Acquisition Manager" is a recruiter, not the hiring manager). A manager whose
 * title shares the target function is the hiring manager; a manager in an
 * unrelated function, or a non-manager who shares the function, is a peer-level
 * path. Pure; returns one of LEVERAGE_FACTOR's keys.
 *
 * Leverage is only meaningful *relative to a role*: a "manager" lift answers
 * "do they likely own this req?", which needs the target role(s) to judge. So
 * with no target roles, only the role-independent recruiter signal applies; the
 * manager/peer lifts stay neutral. This also keeps a bare `warmthScore(contact,
 * today)` exactly equal to the old strength × degree × recency formula.
 */
export function leverageTier(title, targetRoles = []) {
  const t = String(title ?? '').trim();
  if (!t) return 'neutral';
  if (RECRUITER_CUES.some((re) => re.test(t))) return 'recruiter';
  const roles = Array.isArray(targetRoles) ? targetRoles.filter(Boolean) : [];
  if (!roles.length) return 'neutral'; // no role to judge leverage against
  const isManager = MANAGER_CUES.some((re) => re.test(t));
  const inFunction = sharesFunction(t, roles);
  if (isManager) return inFunction ? 'manager' : 'peer';
  if (inFunction) return 'peer';
  return 'neutral';
}

/** Leverage multiplier for a contact relative to the target role(s). */
export function leverageFactor(title, targetRoles = []) {
  return LEVERAGE_FACTOR[leverageTier(title, targetRoles)] ?? LEVERAGE_FACTOR.neutral;
}

/** Normalize a free-text relationship into strong | medium | weak (default medium). */
export function normalizeStrength(rel) {
  const r = String(rel ?? '').trim().toLowerCase();
  if (!r) return 'medium';
  if (/\b(strong|close|good friend|tight|well)\b/.test(r)) return 'strong';
  if (/\b(weak|loose|acquaintance|barely|distant|cold)\b/.test(r)) return 'weak';
  if (/\b(medium|ok|some|moderate)\b/.test(r)) return 'medium';
  // A bare label like "friend" / "ex-colleague" reads as a real, medium tie.
  return 'medium';
}

/** Normalize the degree cell into 1 or 2 (default 1 — assume a direct tie). */
export function normalizeDegree(deg) {
  const d = String(deg ?? '').trim().toLowerCase();
  if (d === '2' || d === '2nd' || d === 'second' || /\bsecond\b/.test(d)) return 2;
  return 1;
}

function parseDate(s) {
  const t = String(s ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const d = new Date(`${t}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Recency multiplier from the last-contact date. Recent ties are warmer.
 * Unknown / missing dates are neutral (1.0) — never zeroed.
 *   ≤180d → 1.0 · ≤365d → 0.85 · ≤730d → 0.7 · older → 0.55
 */
export function recencyFactor(lastContact, todayStr) {
  const last = parseDate(lastContact);
  const today = parseDate(todayStr);
  if (!last || !today) return 1.0;
  const days = Math.floor((today - last) / 86400000);
  if (days < 0) return 1.0; // future/garbage date → neutral
  if (days <= 180) return 1.0;
  if (days <= 365) return 0.85;
  if (days <= 730) return 0.7;
  return 0.55;
}

/** A last contact within this many days is a live conversation, not an untouched tie. */
export const RECENT_CONTACT_DAYS = 30;

/** Spoke with this contact in the last RECENT_CONTACT_DAYS? Accepts YYYY-MM-DD or YYYY-MM (its last day). */
export function isRecentContact(lastContact, todayStr) {
  const month = /^(\d{4})-(\d{2})$/.exec(String(lastContact ?? '').trim());
  const last = month ? new Date(Date.UTC(Number(month[1]), Number(month[2]), 0)) : parseDate(lastContact);
  const today = parseDate(todayStr);
  if (!last || !today) return false;
  return Math.abs(today - last) / 86400000 <= RECENT_CONTACT_DAYS;
}

/**
 * Compute a referral-warmth score for one contact (higher = better path in).
 * Pure: returns a number rounded to 2dp. `todayStr` is injected for testability
 * and may be omitted (recency then neutral). `targetRoles` are the role titles
 * the contact's company is hiring for (used to read the contact's referral
 * leverage); omit them and leverage stays neutral (back-compatible: a call with
 * no roles scores exactly as the old strength × degree × recency formula did).
 */
export function warmthScore(contact, todayStr, targetRoles = []) {
  const strength = normalizeStrength(contact.relationship);
  const degree = normalizeDegree(contact.degree);
  const sw = STRENGTH_WEIGHT[strength] ?? STRENGTH_WEIGHT.medium;
  const df = DEGREE_FACTOR[degree] ?? DEGREE_FACTOR[1];
  const rf = recencyFactor(contact.lastContact, todayStr);
  const lf = leverageFactor(contact.title, targetRoles);
  return Math.round(sw * df * rf * lf * 100) / 100;
}

/* ───── Parse data/network.md ──────────────────────────────────────────────── */

// Column order in the network.md table (after the leading empty pipe-edge cell).
const COL = { num: 1, name: 2, company: 3, title: 4, relationship: 5, degree: 6, via: 7, lastContact: 8, notes: 9 };

/** True for a real data row (pipe-delimited, not header / separator). */
export function isDataRow(line) {
  const t = String(line ?? '').trim();
  if (!t.startsWith('|')) return false;
  if (t.includes('---')) return false;
  // Header row starts with "| # |".
  if (/^\|\s*#\s*\|/.test(t)) return false;
  return true;
}

/** Treat sentinel placeholders ("", "n/d", "—", "-") as an absent value. */
function clean(v) {
  const s = String(v ?? '').trim();
  if (s === '' || s === 'n/d' || s === '—' || s === '-' || s.toLowerCase() === 'n/a') return '';
  return s;
}

/**
 * Parse one network.md row into a contact object, or null if it isn't a real
 * entry (header, separator, non-numeric id, or missing name+company).
 */
export function parseContactRow(line) {
  if (!isDataRow(line)) return null;
  const parts = String(line).split('|').map((s) => s.trim());
  // Need 9 data cells + 2 pipe edges = 11 parts minimum.
  if (parts.length < COL.notes + 1) return null;
  const num = parseInt(parts[COL.num], 10);
  if (Number.isNaN(num)) return null;
  const name = clean(parts[COL.name]);
  const company = clean(parts[COL.company]);
  if (!name || !company) return null; // a contact with no name or no employer is unusable
  return {
    num,
    name,
    company,
    companyKey: companyKey(company),
    title: clean(parts[COL.title]),
    relationship: normalizeStrength(parts[COL.relationship]),
    degree: normalizeDegree(parts[COL.degree]),
    via: clean(parts[COL.via]),
    lastContact: clean(parts[COL.lastContact]),
    notes: clean(parts[COL.notes] ?? ''),
  };
}

/** Parse a whole network.md document into an array of contacts. */
export function parseNetwork(content) {
  const out = [];
  for (const line of String(content ?? '').split('\n')) {
    const c = parseContactRow(line);
    if (c) out.push(c);
  }
  return out;
}

/* ───── Parse the pipeline (applications.md + scouting.md) ───────────────────
 * Both files lead with `| num | date | company | role |`, but the score cells
 * differ under scoring v2 (docs/scoring-v2.md §8):
 *   applications.md  col 5 = Score    "M8.3 E5.6" (v2) or "7.4/10" (legacy)
 *   scouting.md      col 5 = Match, col 6 = Ease  (numbers, or "—" when Blocked)
 * We only need company + role + a rank key + a display label + a source tag
 * here, so one lenient parser handles both. `score` is the rank key —
 * Priority = round(sqrt(match × ease), 2) for v2 cells, the legacy number for
 * legacy cells — so coverage gaps still sort by how much a referral matters.
 * It is a sort key only; surfaces should show `scoreLabel` ("M8.3 · E5.6").
 * Not referral targets, so dropped: Blocked and T4 scouting rows, applications
 * already Rejected / Discarded / SKIP, and scouting rows whose listing an
 * application or a discard already speaks for (listing-decisions.mjs).
 */

const num = (v) => {
  const m = String(v ?? '').replace(/\*\*/g, '').trim().match(/^(\d+(?:\.\d+)?)(?:\s*\/\s*10)?$/);
  return m ? parseFloat(m[1]) : null;
};
const priorityOf = (match, ease) => Math.round(Math.sqrt(match * ease) * 100) / 100;

/**
 * Parse an applications.md Score cell → { score, match, ease, scoreLabel } or null.
 *   "M8.3 E5.6" → { score: 6.81, match: 8.3, ease: 5.6, scoreLabel: 'M8.3 · E5.6' }
 *   "7.4/10"    → { score: 7.4,  match: null, ease: null, scoreLabel: '7.4/10' }
 */
export function parseScoreCellInfo(cell) {
  const s = String(cell ?? '').replace(/\*\*/g, '').trim();
  const v2 = s.match(/^[MW]\s*(\d+(?:\.\d+)?)\s*[ ·\/,]?\s*E\s*(\d+(?:\.\d+)?)$/i);
  if (v2) {
    const match = parseFloat(v2[1]);
    const ease = parseFloat(v2[2]);
    return { score: priorityOf(match, ease), match, ease, scoreLabel: `M${match} · E${ease}` };
  }
  const legacy = num(s);
  if (legacy !== null) return { score: legacy, match: null, ease: null, scoreLabel: `${legacy}/10` };
  return null;
}

/**
 * Parse one pipeline row into { company, companyKey, role, score, match, ease,
 * scoreLabel, source } or null. `source` is 'application' | 'scouting' and
 * selects which score columns apply (see above).
 */
export function parsePipelineRow(line, source) {
  const t = String(line ?? '').trim();
  if (!t.startsWith('|') || t.includes('---')) return null;
  if (/^\|\s*#\s*\|/.test(t)) return null;
  const parts = t.split('|').map((s) => s.trim());
  if (parts.length < 6) return null;
  const n = parseInt(parts[1], 10);
  if (Number.isNaN(n)) return null;
  const date = parts[2];
  const company = clean(parts[3]);
  const role = clean(parts[4]);
  if (!company || !role) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return null; // guard header noise

  let info;
  if (source === 'scouting') {
    if (/^T4$/i.test(parts[7] ?? '') || /^T4$/i.test(parts[6] ?? '')) return null; // a skip is not worth a favour
    const match = num(parts[5]);
    const ease = num(parts[6]);
    if (match !== null && ease !== null) {
      info = { score: priorityOf(match, ease), match, ease, scoreLabel: `M${match} · E${ease}` };
    } else if (match !== null && /^T[1-4]$/i.test(parts[6] ?? '')) {
      // Lenient: a pre-v2 row (`… | 7.5/10 | T2 | …`) keeps its single score as
      // the rank key rather than vanishing from the referral lens.
      info = parseScoreCellInfo(parts[5]);
    } else {
      return null; // Blocked ("—") or malformed: not a referral target
    }
  } else {
    if (decisionForStatus(parts[6]) === 'closed') return null; // rejected, discarded or skipped
    info = parseScoreCellInfo(parts[5]) ?? { score: 0, match: null, ease: null, scoreLabel: '' };
  }
  return { company, companyKey: companyKey(company), role, ...info, source };
}

/**
 * Build the deduped set of pipeline targets from applications + scouting text.
 * Keyed by (companyKey + normalized role); the higher Priority wins on collision,
 * and an 'application' source is preferred over 'scouting' for the same key
 * (you've decided to apply → it's a more committed target).
 * `discarded` / `history` are the raw data/discarded.tsv and data/score-history.tsv.
 */
export function parsePipeline(applicationsContent, scoutingContent, { discarded = '', history = '' } = {}) {
  const decide = listingDecisions({ applications: applicationsContent, discarded, history });
  const byKey = new Map();
  const add = (line, source) => {
    const r = parsePipelineRow(line, source);
    if (!r) return;
    const key = `${r.companyKey}|${r.role.toLowerCase().replace(/\s+/g, ' ').trim()}`;
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, r); return; }
    // Prefer application source; otherwise keep the higher score.
    const prevRank = prev.source === 'application' ? 1 : 0;
    const curRank = source === 'application' ? 1 : 0;
    if (curRank > prevRank || (curRank === prevRank && r.score > prev.score)) {
      byKey.set(key, r);
    }
  };
  for (const line of String(applicationsContent ?? '').split('\n')) add(line, 'application');
  for (const line of String(scoutingContent ?? '').split('\n')) {
    const row = parseScoutingRow(line.trim());
    if (row && decide(row).state) continue; // its application stands for it, or it is over
    add(line, 'scouting');
  }
  return [...byKey.values()];
}

/** Role summary carried on matches/gaps/paths: rank key + display label. */
function roleInfo(t) {
  return { role: t.role, score: t.score, match: t.match ?? null, ease: t.ease ?? null, scoreLabel: t.scoreLabel ?? '', source: t.source };
}

/* ───── The match: network × pipeline ───────────────────────────────────────── */

/**
 * Match the candidate's contacts against pipeline targets by company key, and
 * rank the referral paths per company. Pure.
 *
 * @param {Array} contacts   from parseNetwork()
 * @param {Array} pipeline   from parsePipeline()
 * @param {string} todayStr  YYYY-MM-DD (for recency); optional
 * @returns {object}
 *   - matches: per company with ≥1 contact AND ≥1 pipeline target:
 *       { company, companyKey, bestWarmth, contacts:[…ranked], roles:[…] }
 *   - gaps: pipeline targets (companyKey) with NO contact, ranked by best score
 *   - orphanContacts: contacts whose company isn't in the pipeline (latent leads
 *       — a person you know somewhere you haven't targeted yet)
 *   - counts: { matchedCompanies, contactsMatched, gaps, orphanContacts }
 */
export function matchNetworkToPipeline(contacts, pipeline, todayStr) {
  // Index pipeline targets by company key.
  const pipeByCompany = new Map();
  for (const p of pipeline) {
    const arr = pipeByCompany.get(p.companyKey) || [];
    arr.push(p);
    pipeByCompany.set(p.companyKey, arr);
  }

  // Index contacts by company key. Warmth is computed *with* the roles that
  // company is hiring for, so a contact's referral leverage (hiring manager /
  // peer / recruiter) folds into their rank. For orphan companies (not in the
  // pipeline) there are no target roles, so leverage stays neutral.
  const contactsByCompany = new Map();
  for (const c of contacts) {
    const arr = contactsByCompany.get(c.companyKey) || [];
    arr.push(c);
    contactsByCompany.set(c.companyKey, arr);
  }

  const matches = [];
  const orphanContacts = [];

  for (const [ck, cs] of contactsByCompany) {
    const targets = pipeByCompany.get(ck);
    const targetRoles = (targets || []).map((t) => t.role);
    const scored = cs.map((c) => {
      const tier = leverageTier(c.title, targetRoles);
      return { ...c, warmth: warmthScore(c, todayStr, targetRoles), leverage: tier, recentContact: isRecentContact(c.lastContact, todayStr) };
    });
    const ranked = scored.sort(rankContacts);
    if (!targets) {
      // Person you know at a company not in the pipeline — a latent lead.
      for (const c of ranked) orphanContacts.push(c);
      continue;
    }
    const roles = targets
      .slice()
      .sort((a, b) => b.score - a.score)
      .map((t) => roleInfo(t));
    matches.push({
      company: cs[0].company, // display name from the first contact's spelling
      companyKey: ck,
      bestWarmth: ranked[0].warmth,
      bestLeverage: ranked[0].leverage,
      topScore: roles[0]?.score ?? 0,
      contacts: ranked,
      roles,
    });
  }

  // Gaps: pipeline companies with no contact at all.
  const gaps = [];
  for (const [ck, targets] of pipeByCompany) {
    if (contactsByCompany.has(ck)) continue;
    const sorted = targets.slice().sort((a, b) => b.score - a.score);
    gaps.push({
      company: sorted[0].company,
      companyKey: ck,
      topScore: sorted[0].score,
      roles: sorted.map((t) => roleInfo(t)),
    });
  }

  // Rank matches: warmest path first, then highest-scoring role.
  matches.sort((a, b) => (b.bestWarmth - a.bestWarmth) || (b.topScore - a.topScore));
  // Rank gaps by the best role score (most worth finding a contact for).
  gaps.sort((a, b) => b.topScore - a.topScore);
  // Orphan leads: warmest first (most reusable if you ever target them).
  orphanContacts.sort((a, b) => b.warmth - a.warmth);

  return {
    matches,
    gaps,
    orphanContacts,
    counts: {
      matchedCompanies: matches.length,
      contactsMatched: matches.reduce((n, m) => n + m.contacts.length, 0),
      gaps: gaps.length,
      orphanContacts: orphanContacts.length,
    },
  };
}

/** Rank order for a leverage tier when warmth ties (manager > peer > … ). */
const LEVERAGE_RANK = { manager: 3, peer: 2, neutral: 1, recruiter: 0 };

/**
 * Sort comparator: warmer first (warmth already folds in leverage), then by
 * leverage tier (a hiring-manager path edges out an equal-warmth random tie),
 * then 1st-degree before 2nd, then by name. Stable and total.
 */
function rankContacts(a, b) {
  if (b.warmth !== a.warmth) return b.warmth - a.warmth;
  const la = LEVERAGE_RANK[a.leverage] ?? LEVERAGE_RANK.neutral;
  const lb = LEVERAGE_RANK[b.leverage] ?? LEVERAGE_RANK.neutral;
  if (lb !== la) return lb - la;
  if (a.degree !== b.degree) return a.degree - b.degree;
  return String(a.name).localeCompare(String(b.name));
}

/**
 * Resolve the best referral path(s) for a single named company — the query
 * behind "who do I know at {company}?". Returns the ranked contacts plus the
 * matching pipeline roles, or a not-found shape. Pure.
 */
export function pathsForCompany(companyName, contacts, pipeline, todayStr) {
  const ck = companyKey(companyName);
  const roles = pipeline
    .filter((p) => p.companyKey === ck)
    .sort((a, b) => b.score - a.score)
    .map((p) => roleInfo(p));
  const targetRoles = roles.map((r) => r.role);
  const ranked = contacts
    .filter((c) => c.companyKey === ck)
    .map((c) => ({
      ...c,
      warmth: warmthScore(c, todayStr, targetRoles),
      leverage: leverageTier(c.title, targetRoles),
      recentContact: isRecentContact(c.lastContact, todayStr),
    }))
    .sort(rankContacts);
  return {
    company: companyName,
    companyKey: ck,
    found: ranked.length > 0,
    inPipeline: roles.length > 0,
    contacts: ranked,
    roles,
  };
}

/* ───── A one-line, human-readable label for a referral path ─────────────────
 * Used by the CLI summary and re-usable by the mode/frontend. Explains WHY a
 * path ranks where it does, in plain words — including the referral-leverage
 * read (hiring manager / peer / recruiter) when it's known, so the user sees
 * not just how warm a contact is but how useful they are for *this* role.
 */
const LEVERAGE_LABEL = {
  manager: 'likely hiring manager',
  peer: 'peer on the team',
  recruiter: 'recruiter / talent',
};
export function pathLabel(contact) {
  const deg = contact.degree === 2
    ? (contact.via ? `2nd-degree via ${contact.via}` : '2nd-degree (needs an intro)')
    : '1st-degree (direct)';
  const rel = `${contact.relationship} tie`;
  const title = contact.title ? ` · ${contact.title}` : '';
  const lev = LEVERAGE_LABEL[contact.leverage] ? `, ${LEVERAGE_LABEL[contact.leverage]}` : '';
  return `${contact.name}${title} — ${rel}, ${deg}${lev}`;
}
