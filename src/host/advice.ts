import type { Catalog } from '../catalog.ts';
import { addDays, stayNights } from '../domain/dates.ts';
import { readFact } from '../domain/facts.ts';
import { priceAdvice, SOON_DAYS, type AdviceNight, type AdviceReason, type PriceSuggestion } from '../domain/priceAdvice.ts';
import type { Property, Unit } from '../domain/types.ts';
import { currentLang, type Lang } from '../i18n/index.ts';
import type { Store } from '../store.ts';

const reasonText = (r: AdviceReason, nl: boolean): string => {
  switch (r.code) {
    case 'short_gap':
      return nl ? `Een gat van ${r.nights} nacht(en) tussen twee verblijven, terwijl het minimum ${r.minNights} is: zo kan niemand het boeken.` : `A gap of ${r.nights} night(s) between two stays, while the minimum is ${r.minNights}: nobody can book it.`;
    case 'still_free_soon':
      return nl ? `Nog vrij terwijl het binnen ${SOON_DAYS} dagen is, en er geldt geen last-minute korting.` : `Still free within ${SOON_DAYS} days, and no last-minute discount applies.`;
    case 'busy_around':
      return nl ? `${r.bookedPercent}% van de nachten eromheen is al geboekt.` : `${r.bookedPercent}% of the nights around it are already booked.`;
    case 'often_searched':
      return nl ? `Agents zochten ${r.searches} keer naar deze nacht in 30 dagen; normaal is dat ${r.usual}.` : `Agents searched for this night ${r.searches} times in 30 days; ${r.usual} is usual.`;
  }
};

export type Advice = Omit<PriceSuggestion, 'reasons'> & { unit: string; reasons: { code: AdviceReason['code']; text: string }[] };

/** Nights sold through INNLI, per unit. An accepted booking closes a single room, so "closed" alone does not say it was sold. */
export function soldNights(store: Store, property: Property, unit: Unit): Map<string, number> {
  const sold = new Map<string, number>();
  for (const r of store.requestsFor(property.id)) {
    if (r.status !== 'accepted' || r.unitId !== unit.id) continue;
    for (const n of stayNights(r.checkin, r.checkout, 400)) sold.set(n, (sold.get(n) ?? 0) + (r.rooms ?? 1));
  }
  return sold;
}

/** Price advice for every room, from the owner's own bookings, prices and the searches agents did. */
export async function adviceFor(store: Store, catalog: Catalog, property: Property, opts: { days?: number; unitId?: string; lang?: Lang } = {}) {
  const lang = opts.lang ?? currentLang();
  const kind = property.booking.connector.kind;
  const base = { currency: property.currency, method: 'Rules on your own bookings, prices and agent searches. No model, no data of other properties; every suggestion lists its reasons.' };
  if (kind !== 'manual' && kind !== 'ical') {
    return { ...base, available: false, reason: kind === 'none' ? 'No calendar is connected, so INNLI does not know which nights are free.' : 'Prices come from the connected booking system; change them there.', suggestions: [] as Advice[], calendarErrors: [] as string[] };
  }
  const today = new Date().toISOString().slice(0, 10);
  const nights = stayNights(today, addDays(today, Math.min(365, Math.max(14, opts.days ?? 90))), 366);
  const searches: Record<string, number> = {};
  for (const d of store.demandFor(property.id, new Date(Date.now() - 30 * 86_400_000))) for (const [n, c] of Object.entries(d.nights ?? {})) searches[n] = (searches[n] ?? 0) + c;
  const min = readFact(property.facts, 'policy.minNights').value;
  const suggestions: Advice[] = [];
  const calendarErrors: string[] = [];
  for (const unit of property.units) {
    if (opts.unitId && unit.id !== opts.unitId) continue;
    const overview = await catalog.roomCalendar(property, unit, nights);
    if (overview.feedErrors.length) {
      // Without all calendars a booked night looks free: no advice rather than wrong advice.
      calendarErrors.push(`${unit.name}: ${overview.feedErrors.join('; ')}`);
      continue;
    }
    const sold = soldNights(store, property, unit);
    const inventory = Math.max(1, unit.inventory ?? 1);
    const list: AdviceNight[] = overview.nights.map((n) => ({
      date: n.date,
      state: n.state === 'open' ? 'free' : n.state === 'closed_by_owner' && !sold.has(n.date) ? 'closed' : 'booked',
      soldShare: inventory > 1 ? 1 - (n.free ?? inventory) / inventory : undefined,
      searches: searches[n.date],
    }));
    for (const s of priceAdvice(unit, list, { today, minNights: typeof min === 'number' ? min : null })) {
      suggestions.push({ ...s, unit: unit.name, reasons: s.reasons.map((r) => ({ code: r.code, text: reasonText(r, lang === 'nl') })) });
    }
  }
  suggestions.sort((a, b) => a.firstNight.localeCompare(b.firstNight));
  return { ...base, available: true, suggestions, calendarErrors };
}
