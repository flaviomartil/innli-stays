import { t } from '../i18n/index.ts';
import { isWeekendNight } from './dates.ts';
import type { DatePrice, Season, Unit } from './types.ts';

const MMDD = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function isValidMonthDay(s: string): boolean {
  return MMDD.test(s);
}

/** Whether a night (YYYY-MM-DD) falls in a recurring season, including seasons that wrap the year end. */
export function inSeason(season: Season, night: string): boolean {
  const md = night.slice(5);
  return season.from <= season.to ? md >= season.from && md <= season.to : md >= season.from || md <= season.to;
}

export interface NightPrice {
  date: string;
  amount: number;
  season?: string;
  weekend: boolean;
  /** The owner set a price for this date itself. */
  dated?: boolean;
}

/** Price per night from the owner's rate table: the price of that date, else season rate (or base rate) plus weekend supplement. */
export function nightPrices(unit: Unit, nights: string[]): NightPrice[] {
  const seasons = unit.rates?.seasons ?? [];
  const supplement = unit.rates?.weekendSupplement ?? 0;
  return nights.map((date) => {
    // The last matching season wins, so a short "Kerst" period can sit inside a longer "Winter".
    const season = [...seasons].reverse().find((s) => inSeason(s, date));
    const weekend = isWeekendNight(date);
    const own = unit.rates?.dates?.[date]?.ratePerNight;
    if (own !== undefined) return { date, amount: own, weekend, dated: true };
    return { date, amount: (season?.ratePerNight ?? unit.baseRatePerNight) + (weekend ? supplement : 0), season: season?.name, weekend };
  });
}

/** Price per night without the prices set for single dates: what the night costs by the rate table alone. */
export const listPrices = (unit: Unit, nights: string[]): NightPrice[] => nightPrices({ ...unit, rates: unit.rates && { ...unit.rates, dates: undefined } }, nights);

export interface MinStay {
  minNights: number;
  /** The season that asks for it; empty when it is the general rule or a rule for that date. */
  season?: string;
}

/**
 * Minimum stay for these nights: the strictest rule of any night the stay
 * touches. A minimum set for a date replaces the general rule and the season
 * for that night, so the owner can open a short gap between two bookings.
 */
export function minStay(unit: Unit, nights: string[], general: number | null = null): MinStay | null {
  let best: MinStay | null = null;
  const consider = (m: MinStay) => {
    if (!best || m.minNights > best.minNights) best = m;
  };
  for (const n of nights) {
    const own = unit.rates?.dates?.[n]?.minNights;
    if (own !== undefined) {
      consider({ minNights: own });
      continue;
    }
    if (general !== null) consider({ minNights: general });
    for (const s of unit.rates?.seasons ?? []) if (s.minNights && inSeason(s, n)) consider({ minNights: s.minNights, season: s.name });
  }
  return best;
}

/** Sets or clears (null) price and minimum stay of single dates; past dates are dropped. */
export function withDatePrices(unit: Unit, changes: Record<string, DatePrice | null>, today = new Date().toISOString().slice(0, 10)): NonNullable<Unit['rates']> {
  const dates: Record<string, DatePrice> = {};
  for (const [date, v] of Object.entries({ ...unit.rates?.dates, ...changes }).sort(([a], [b]) => a.localeCompare(b))) {
    if (date >= today && v && (v.ratePerNight !== undefined || v.minNights !== undefined)) dates[date] = v;
  }
  return { ...(unit.rates ?? { seasons: [] }), dates: Object.keys(dates).length ? dates : undefined };
}

/** Best single discount for a stay (no stacking), or null. Only applies to the owner's own rates. */
export function bestDiscount(unit: Unit, checkin: string, nights: number, today = new Date().toISOString().slice(0, 10)): { label: string; percent: number } | null {
  const d = unit.rates?.discounts;
  if (!d) return null;
  const lead = Math.round((Date.parse(`${checkin}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const options: { label: string; percent: number }[] = [];
  for (const l of d.longStay ?? []) if (nights >= l.minNights) options.push({ label: t('disc.longStay', { n: l.minNights }), percent: l.percent });
  if (d.lastMinute && lead <= d.lastMinute.withinDays) options.push({ label: t('disc.lastMinute'), percent: d.lastMinute.percent });
  if (d.earlyBird && lead >= d.earlyBird.minDaysAhead) options.push({ label: t('disc.earlyBird'), percent: d.earlyBird.percent });
  return options.sort((a, b) => b.percent - a.percent)[0] ?? null;
}

/** Weekdays arrival is allowed on for this stay (season of the arrival night first, then the unit's rule), or null when any day is fine. */
export function checkinDaysFor(unit: Unit, checkin: string): { days: number[]; season?: string } | null {
  const season = [...(unit.rates?.seasons ?? [])].reverse().find((s) => s.checkinDays?.length && inSeason(s, checkin));
  if (season) return { days: season.checkinDays!, season: season.name };
  return unit.rates?.checkinDays?.length ? { days: unit.rates.checkinDays } : null;
}
