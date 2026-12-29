/** Today as YYYY-MM-DD on the user's clock. `toISOString()` gives the UTC day,
 *  which is yesterday for the first hours of a day east of Greenwich. */
export function localToday(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
}
