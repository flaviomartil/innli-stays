import { addDays, isWeekendNight } from './dates.ts';
import { bestDiscount, checkinDaysFor, listPrices, minStay, nightPrices } from './rates.ts';
import type { Unit } from './types.ts';

/**
 * Price advice an owner can check. Every suggestion says which rule led to it
 * and which numbers the rule saw; there is no model and no data of others.
 * Nothing changes until the owner, or an assistant with their yes, applies it.
 */
export type AdviceReason =
  | { code: 'short_gap'; nights: number; minNights: number }
  | { code: 'still_free_soon'; days: number }
  | { code: 'busy_around'; bookedPercent: number }
  | { code: 'often_searched'; searches: number; usual: number };

export interface AdviceNight {
  date: string;
  /** free: sellable · booked: sold here or elsewhere · closed: the owner does not sell it. */
  state: 'free' | 'booked' | 'closed';
  /** For a room type: the share of its rooms that is sold (0–1). */
  soldShare?: number;
  /** Searches by agents in the last 30 days that asked for this night. */
  searches?: number;
}

export interface PriceSuggestion {
  unitId: string;
  /** First and last night, both included. */
  firstNight: string;
  lastNight: string;
  nights: number;
  currentPerNight: { from: number; to: number };
  /** Left out when only the minimum stay should change. */
  suggestedPerNight?: number;
  changePercent?: number;
  suggestedMinNights?: number;
  reasons: AdviceReason[];
  /** Extra (or given away) for all these nights together, if they sell. */
  differenceIfSold?: number;
}

export const SOON_DAYS = 10;
/** Without a floor or ceiling from the owner, advice stays within this share of the normal price. */
const MAX_CHANGE = 20;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const share = (n: AdviceNight) => (n.state === 'booked' ? 1 : (n.soldShare ?? 0));

export function priceAdvice(unit: Unit, nights: AdviceNight[], opts: { today: string; minNights: number | null }): PriceSuggestion[] {
  const { today } = opts;
  const dates = nights.map((n) => n.date);
  const list = listPrices(unit, dates);
  const current = nightPrices(unit, dates);
  const usual = { weekend: average(nights.filter((n) => isWeekendNight(n.date))), week: average(nights.filter((n) => !isWeekendNight(n.date))) };

  const perNight = nights.map((night, i) => {
    if (night.state !== 'free') return null;
    const reasons: AdviceReason[] = [];
    const lead = daysBetween(today, night.date);

    // A gap between two stays that is shorter than the minimum stay can never be sold.
    let from = i;
    let to = i;
    while (from > 0 && nights[from - 1].state === 'free') from--;
    while (to < nights.length - 1 && nights[to + 1].state === 'free') to++;
    const gap = to - from + 1;
    const bounded = to < nights.length - 1;
    const min = bounded ? minStay(unit, dates.slice(from, to + 1), opts.minNights) : null;
    const arrival = checkinDaysFor(unit, dates[from]);
    const arrivalOk = !arrival || arrival.days.includes(new Date(`${dates[from]}T00:00:00Z`).getUTCDay());
    let suggestedMinNights: number | undefined;
    if (min && gap < min.minNights && arrivalOk) {
      suggestedMinNights = gap;
      reasons.push({ code: 'short_gap', nights: gap, minNights: min.minNights });
    }

    // A price the owner chose for this very date is left alone; that also keeps advice from piling up on itself.
    let percent = 0;
    if (!current[i].dated) {
      const around = nights.slice(Math.max(0, i - 3), i + 4).filter((n) => n.date !== night.date && n.state !== 'closed');
      const booked = around.length ? around.reduce((s, n) => s + share(n), 0) / around.length : 0;
      const sold = Math.max(night.soldShare ?? 0, around.length >= 4 ? booked : 0);
      if (lead > SOON_DAYS) {
        if (sold >= 0.65) {
          percent += 10;
          reasons.push({ code: 'busy_around', bookedPercent: Math.round(sold * 100) });
        }
        const normal = isWeekendNight(night.date) ? usual.weekend : usual.week;
        if ((night.searches ?? 0) >= 5 && night.searches! >= 2 * normal) {
          percent += 10;
          reasons.push({ code: 'often_searched', searches: night.searches!, usual: Math.round(normal * 10) / 10 });
        }
      } else if (sold < 0.65 && !bestDiscount(unit, night.date, 1, today)) {
        percent = lead <= 3 ? -15 : -10;
        reasons.push({ code: 'still_free_soon', days: lead });
      }
    }
    percent = Math.max(-MAX_CHANGE, Math.min(MAX_CHANGE, percent));
    let price: number | undefined;
    if (percent) {
      price = Math.round(list[i].amount * (1 + percent / 100));
      if (unit.rates?.floor !== undefined) price = Math.max(price, unit.rates.floor);
      if (unit.rates?.ceiling !== undefined) price = Math.min(price, unit.rates.ceiling);
      // The bounds may leave nothing to change, or turn a discount into a rise.
      if (Math.abs(price - current[i].amount) < 1 || Math.sign(price - current[i].amount) !== Math.sign(percent)) price = undefined;
    }
    if (price === undefined && suggestedMinNights === undefined) return null;
    return { date: night.date, price, minNights: suggestedMinNights, now: current[i].amount, reasons: price === undefined ? reasons.filter((r) => r.code === 'short_gap') : reasons };
  });

  const out: PriceSuggestion[] = [];
  let open: { key: string; items: NonNullable<(typeof perNight)[number]>[] } | null = null;
  const close = () => {
    if (!open) return;
    const { items } = open;
    const first = items[0];
    const now = items.map((x) => x.now);
    const sum = now.reduce((a, b) => a + b, 0);
    out.push({
      unitId: unit.id,
      firstNight: first.date,
      lastNight: items[items.length - 1].date,
      nights: items.length,
      currentPerNight: { from: Math.min(...now), to: Math.max(...now) },
      suggestedPerNight: first.price,
      changePercent: first.price === undefined || !sum ? undefined : Math.round(((first.price * items.length - sum) / sum) * 100),
      suggestedMinNights: first.minNights,
      reasons: first.reasons,
      differenceIfSold: first.price === undefined ? undefined : Math.round((first.price * items.length - sum) * 100) / 100,
    });
    open = null;
  };
  for (const n of perNight) {
    // Nights go together when they get the same price for the same kind of reasons.
    const key = n && `${n.price}|${n.minNights}|${n.reasons.map((r) => r.code).join(',')}`;
    const last = open?.items.at(-1)?.date;
    if (open && (!n || open.key !== key || addDays(last!, 1) !== n.date)) close();
    if (!n) continue;
    if (open) open.items.push(n);
    else open = { key: key!, items: [n] };
  }
  close();
  return out;
}

function average(nights: AdviceNight[]): number {
  return nights.length ? nights.reduce((s, n) => s + (n.searches ?? 0), 0) / nights.length : 0;
}
