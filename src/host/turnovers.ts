import type { Catalog } from '../catalog.ts';
import { addDays, stayNights } from '../domain/dates.ts';
import type { Property } from '../domain/types.ts';
import { ownerLang, type Lang } from '../i18n/index.ts';
import type { Store } from '../store.ts';
import { icsText } from '../util/ics.ts';

/** One room to clean on one day. No guest names: this list goes to whoever cleans. */
export interface Turnover {
  date: string;
  unitId: string;
  unit: string;
  /** Rooms of this type that become empty. */
  rooms: number;
  /** New guests arrive the same day: clean this one first. */
  arrivalSameDay: boolean;
  /** Party that arrives that day, so beds and cots can be made ready. */
  nextParty?: { adults: number; children: number; dogs: number };
  /** calendar: known from a connected calendar (Airbnb, Booking.com…), which does not say who stays. */
  source: 'innli' | 'calendar';
}

/** Rooms that become empty in the coming days, the ones with an arrival on the same day first. */
export async function turnovers(store: Store, catalog: Catalog, property: Property, days = 14, today = new Date().toISOString().slice(0, 10)): Promise<{ turnovers: Turnover[]; calendarErrors: string[] }> {
  const end = addDays(today, days);
  const out: Turnover[] = [];
  const calendarErrors: string[] = [];
  const accepted = store.requestsFor(property.id).filter((r) => r.status === 'accepted');
  for (const unit of property.units) {
    const mine = accepted.filter((r) => r.unitId === unit.id);
    const departures = new Map<string, number>();
    for (const r of mine) if (r.checkout >= today && r.checkout < end) departures.set(r.checkout, (departures.get(r.checkout) ?? 0) + (r.rooms ?? 1));
    // Stays booked elsewhere: the last booked night in a connected calendar means a departure the next day.
    // For room types one feed holds many rooms, so a single departure cannot be told apart.
    const elsewhere = new Set<string>();
    if ((unit.inventory ?? 1) === 1 && property.booking.connector.kind === 'ical') {
      const overview = await catalog.roomCalendar(property, unit, stayNights(addDays(today, -1), addDays(end, 1), 400));
      calendarErrors.push(...overview.feedErrors.map((e) => `${unit.name}: ${e}`));
      for (const n of overview.nights) if (n.state === 'booked_elsewhere') elsewhere.add(n.date);
    }
    const arrives = (date: string) => mine.find((r) => r.checkin === date);
    const add = (date: string, rooms: number, source: Turnover['source']) => {
      const next = arrives(date);
      out.push({ date, unitId: unit.id, unit: unit.name, rooms, arrivalSameDay: Boolean(next) || (elsewhere.has(date) && !elsewhere.has(addDays(date, -1))), nextParty: next?.guests, source });
    };
    for (const [date, rooms] of departures) add(date, rooms, 'innli');
    for (const night of elsewhere) {
      const date = addDays(night, 1);
      if (!elsewhere.has(date) && date >= today && date < end && !departures.has(date)) add(date, 1, 'calendar');
    }
  }
  return { turnovers: out.sort((a, b) => a.date.localeCompare(b.date) || Number(b.arrivalSameDay) - Number(a.arrivalSameDay) || a.unit.localeCompare(b.unit)), calendarErrors };
}

/** The same list as a calendar to subscribe to. */
export function turnoversIcs(property: Property, list: Turnover[], lang: Lang = ownerLang(property)): string {
  const nl = lang === 'nl';
  const d = (s: string) => s.replace(/-/g, '');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//INNLI//Turnovers//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${icsText(`${property.name} – ${nl ? 'schoonmaak' : 'cleaning'}`)}`];
  for (const x of list) {
    const party = x.nextParty ? `${x.nextParty.adults + x.nextParty.children} ${nl ? 'gasten' : 'guests'}${x.nextParty.children ? ` (${x.nextParty.children} ${nl ? 'kind(eren)' : 'child(ren)'})` : ''}${x.nextParty.dogs ? `, ${x.nextParty.dogs} ${nl ? 'hond(en)' : 'dog(s)'}` : ''}` : '';
    const note = x.arrivalSameDay ? `${nl ? 'Nieuwe gasten komen dezelfde dag' : 'New guests arrive the same day'}${party ? `: ${party}` : ''}` : nl ? 'Geen aankomst op deze dag' : 'No arrival on this day';
    lines.push(
      'BEGIN:VEVENT',
      `UID:clean-${x.unitId}-${x.date}@${property.id}.innli`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${d(x.date)}`,
      `DTEND;VALUE=DATE:${d(addDays(x.date, 1))}`,
      `SUMMARY:${icsText(`${x.arrivalSameDay ? '! ' : ''}${nl ? 'Schoonmaken' : 'Clean'}: ${x.rooms > 1 ? `${x.rooms} × ` : ''}${x.unit}`)}`,
      `DESCRIPTION:${icsText(note)}`,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
