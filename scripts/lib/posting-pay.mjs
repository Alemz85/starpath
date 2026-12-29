/**
 * posting-pay.mjs — the pay a posting's structured data states, as one line
 * ("EUR 1,500–1,700 per month"), or '' when it states none. Boards often keep
 * the figure out of the description, and a worker that never sees it would
 * estimate pay the employer disclosed. Pure; used by liveness-ladder.mjs and
 * posting-guard.mjs.
 */

const num = (v) => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[\s,]/g, ''));
  return String(v ?? '').trim() !== '' && Number.isFinite(n) && n > 0 ? n : null;
};
const oneLine = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, 200) : '');
/** "MONTH", "per-year-salary", "1 YEAR" → "month", "year", "year". */
const unitOf = (s) => /hour|day|week|month|year/i.exec(String(s ?? ''))?.[0].toLowerCase() ?? (/annual/i.test(String(s ?? '')) ? 'year' : '');

function range(min, max, currency, interval) {
  const [lo, hi] = [num(min), num(max)];
  if (lo === null && hi === null) return '';
  const f = (n) => n.toLocaleString('en-US');
  const amount = lo !== null && hi !== null && lo !== hi ? `${f(lo)}–${f(hi)}` : lo === null ? `up to ${f(hi)}` : hi === null ? `from ${f(lo)}` : f(lo);
  const unit = unitOf(interval);
  return [oneLine(currency), amount, unit && `per ${unit}`].filter(Boolean).join(' ');
}

/** Lever `salaryRange` {currency, interval, min, max}. */
export function leverPay(o) {
  const r = o?.salaryRange;
  return r ? range(r.min, r.max, r.currency, r.interval) : '';
}

/**
 * Ashby `compensation` (board API, `includeCompensation=true`): its own summary
 * plus the currency and period of the salary part, which the summary leaves out.
 */
export function ashbyPay(o) {
  if (o?.shouldDisplayCompensationOnJobPostings === false) return '';
  const c = o?.compensation ?? o ?? {};
  const summary = oneLine(c.compensationTierSummary);
  const salary = (c.summaryComponents ?? []).find((x) => x?.compensationType === 'Salary');
  if (!summary) return salary ? range(salary.minValue, salary.maxValue, salary.currencyCode, salary.interval) : '';
  const unit = unitOf(salary?.interval);
  const note = [oneLine(salary?.currencyCode), unit && `per ${unit}`].filter(Boolean).join(' ');
  return note ? `${summary} (${note})` : summary;
}

/** schema.org JobPosting `baseSalary`: a MonetaryAmount with a value or a range, a bare number, or a list. */
export function jsonLdPay(posting) {
  const out = [].concat(posting?.baseSalary ?? []).map((b) => {
    if (typeof b !== 'object') return range(b, b, posting.salaryCurrency, '');
    const v = b?.value !== null && typeof b?.value === 'object' ? b.value : { value: b?.value, minValue: b?.minValue, maxValue: b?.maxValue };
    return range(v.minValue ?? v.value, v.maxValue ?? v.value, b?.currency ?? v.currency ?? posting.salaryCurrency, v.unitText ?? b?.unitText);
  });
  return [...new Set(out.filter(Boolean))].join('; ');
}
