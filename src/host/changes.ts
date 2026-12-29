import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { scanText } from '../agent/hostText.ts';
import { AgentError, type ErrorCode } from '../agentErrors.ts';
import type { Catalog } from '../catalog.ts';
import { addDays, stayNights } from '../domain/dates.ts';
import { getFactDefinition, suggestFact } from '../domain/facts.ts';
import { DEFAULT_REVEAL_DAYS, MAX_GUIDE_SECTIONS } from '../domain/guestGuide.ts';
import { listPrices, withDatePrices } from '../domain/rates.ts';
import type { AssistantAccess, DatePrice, HostChange, Property, Unit } from '../domain/types.ts';
import { factLabel } from '../i18n/facts.ts';
import { ownerLang } from '../i18n/index.ts';
import { pushToOwner } from '../requests/push.ts';
import type { QuestionService } from '../requests/questions.ts';
import type { ReviewService } from '../requests/reviews.ts';
import type { RequestService } from '../requests/service.ts';
import type { WishService } from '../requests/wishes.ts';
import type { Store } from '../store.ts';
import { soldNights } from './advice.ts';

/**
 * Everything an owner's assistant can change goes through here, in two steps:
 * first a prepared change with a summary of its exact effect, then a yes.
 *
 * Who gives the yes depends on the assistant's rights. With "propose" it is
 * always the owner, in the dashboard: the assistant cannot do it, whatever a
 * guest's message talks it into. With "act" the assistant passes on the
 * owner's yes, except for changes that stand out; those wait for the owner too.
 */
const night = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('YYYY-MM-DD');
const nightRange = {
  unitId: z.string().max(80),
  firstNight: night.describe('First night, YYYY-MM-DD (a night starts on that date)'),
  lastNight: night.describe('Last night, included; the same as firstNight for one night'),
};

export const CHANGE_INPUTS = {
  decide_request: {
    requestId: z.string().max(80),
    decision: z.enum(['accept', 'decline']),
    note: z.string().max(2000).optional().describe('Message to the guest, sent with the decision'),
  },
  answer_question: {
    questionId: z.string().max(80),
    answer: z.string().min(1).max(2000).describe('The answer the guest and their agent receive. Only what the owner said or the passport confirms.'),
  },
  set_nights: { ...nightRange, state: z.enum(['open', 'closed']) },
  set_prices: {
    ...nightRange,
    ratePerNight: z.number().min(0).max(10_000).nullable().optional().describe("Price per night for exactly these nights; it replaces season price and weekend supplement. null = back to the normal rate table"),
    minNights: z.number().int().min(1).max(30).nullable().optional().describe('Minimum stay for these nights; null = back to the normal rule'),
  },
  offer_on_wish: {
    wishId: z.string().max(80),
    unitId: z.string().max(80),
    checkin: night.optional().describe('Only when the wish has flexible dates'),
    checkout: night.optional(),
    discountPercent: z.number().min(0).max(50).optional(),
    message: z.string().max(500).optional(),
    validDays: z.number().int().min(1).max(14).optional(),
  },
  reply_to_review: { requestId: z.string().max(80), text: z.string().min(1).max(1000).describe('Public reply under the review') },
  set_guide_section: {
    sectionId: z.string().max(40).optional().describe('From get_guest_guide, to replace that section; leave out to add one'),
    title: z.string().trim().min(1).max(100),
    text: z.string().trim().min(1).max(3000).describe('Only what the owner said or the passport confirms, in the language of the owner. No door codes or passwords: the owner enters those in the dashboard'),
    unitId: z.string().max(80).optional().describe('Only for guests of this room'),
  },
  suggest_fact: {
    key: z.string().max(80).describe('Fact key from get_passport'),
    value: z.union([z.string().max(1000), z.number(), z.boolean()]),
    unitId: z.string().max(80).optional().describe('Required for a room fact'),
    evidence: z.string().min(3).max(300).describe('Where this comes from, e.g. "the owner said so on 3 May" or a page address'),
  },
} as const;
export type ChangeAction = keyof typeof CHANGE_INPUTS;
export type ChangeArgs<A extends ChangeAction> = z.infer<z.ZodObject<(typeof CHANGE_INPUTS)[A]>>;

export interface Assistant {
  id: string;
  name: string;
  access: AssistantAccess;
}

const FREE_TEXT = ['note', 'answer', 'message', 'text', 'evidence', 'value'];
const VALID_HOURS = 48;
const MAX_OPEN = 30;
const KEEP_DECIDED = 100;
/** Changes beyond these stand out: the owner approves them in the dashboard, also for an assistant that may act. */
const PRICE_MARGIN = 30;
const DISCOUNT_MARGIN = 20;
const isOpen = (c: HostChange) => c.status === 'needs_confirmation' || c.status === 'waiting_for_owner';
const flagged = (...texts: (string | undefined)[]) => texts.some((x) => x && scanText(x).reasons.length > 0);
const same = (a: DatePrice | null | undefined, b: DatePrice | null | undefined) => (a?.ratePerNight ?? null) === (b?.ratePerNight ?? null) && (a?.minNights ?? null) === (b?.minNights ?? null);

interface Prepared {
  /** The exact effect, without text written by or to a guest: it is kept as a log. */
  summary: string;
  /** What the guest gets to read, and what it answers; removed once decided. */
  message?: string;
  ownerMust?: string;
}

export class HostChanges {
  private store: Store;
  private catalog: Catalog;
  private requests: RequestService;
  private questions: QuestionService;
  private reviews: ReviewService;
  private wishes: WishService;

  constructor(deps: { store: Store; catalog: Catalog; requests: RequestService; questions: QuestionService; reviews: ReviewService; wishes: WishService }) {
    this.store = deps.store;
    this.catalog = deps.catalog;
    this.requests = deps.requests;
    this.questions = deps.questions;
    this.reviews = deps.reviews;
    this.wishes = deps.wishes;
  }

  /** All changes, newest first; open ones past their time are expired on the way. */
  list(property: Property): HostChange[] {
    const now = new Date().toISOString();
    let touched = false;
    for (const c of property.hostChanges ?? []) {
      if (!isOpen(c) || c.expiresAt > now) continue;
      this.close(c, 'expired');
      touched = true;
    }
    if (touched) this.store.saveProperty(property);
    return [...(property.hostChanges ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(property: Property, id: string): HostChange {
    const c = this.list(property).find((x) => x.id === id);
    if (!c) throw new AgentError('This change does not exist.', { code: 'NOT_FOUND', hint: 'See list_changes.', nextTools: ['list_changes'] });
    return c;
  }

  async prepare<A extends ChangeAction>(property: Property, by: Assistant, action: A, args: ChangeArgs<A>): Promise<HostChange> {
    if (by.access === 'read') throw new AgentError('This assistant may only look.', { code: 'FORBIDDEN', hint: 'The owner can make a key with more rights in the dashboard (Booking & details, AI assistants).', nextTools: [] });
    if (this.list(property).filter(isOpen).length >= MAX_OPEN) throw new AgentError(`There are already ${MAX_OPEN} open changes.`, { code: 'LIMIT_REACHED', hint: 'Let the owner decide on those first, or withdraw some with withdraw_change.', nextTools: ['list_changes', 'withdraw_change'] });
    const { summary, message, ownerMust } = this.check(property, action, args);
    const waits = by.access === 'propose' || Boolean(ownerMust);
    const now = new Date();
    const change: HostChange = {
      id: `chg_${randomBytes(6).toString('hex')}`,
      action,
      args: args as Record<string, unknown>,
      summary,
      message,
      by: { id: by.id, name: by.name },
      status: waits ? 'waiting_for_owner' : 'needs_confirmation',
      waitingBecause: by.access === 'act' ? ownerMust : undefined,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + VALID_HOURS * 3_600_000).toISOString(),
    };
    const all = [...(property.hostChanges ?? []), change];
    const decided = all.filter((c) => !isOpen(c)).slice(-KEEP_DECIDED);
    property.hostChanges = all.filter((c) => isOpen(c) || decided.includes(c));
    this.store.saveProperty(property);
    if (waits) {
      const nl = ownerLang(property) === 'nl';
      // Only the summary: a push service is no place for text of or to a guest.
      await pushToOwner(property, nl ? 'Voorstel van je assistent' : 'Your assistant has a proposal', `${by.name}: ${summary}`);
    }
    return change;
  }

  /** The assistant passes on the owner's yes. */
  async confirm(property: Property, by: Assistant, id: string): Promise<HostChange> {
    const c = this.get(property, id);
    if (c.by.id !== by.id) throw new AgentError('Another assistant prepared this change.', { code: 'FORBIDDEN', nextTools: ['list_changes'], hint: 'Only the assistant that prepared a change, or the owner in the dashboard, can confirm it.' });
    if (c.status === 'waiting_for_owner' || by.access !== 'act') throw new AgentError('Only the owner can approve this change, in the dashboard.', { code: 'FORBIDDEN', nextTools: ['list_changes'], hint: `${c.waitingBecause ?? 'This assistant may propose changes, not carry them out.'} Tell the owner it is waiting under "AI assistants" in the dashboard; do not try another way.` });
    return this.apply(property, c, 'assistant');
  }

  approve(property: Property, id: string, by: 'owner' | 'staff'): Promise<HostChange> {
    return this.apply(property, this.get(property, id), by);
  }

  reject(property: Property, id: string, by: 'owner' | 'staff' | 'assistant', assistantId?: string): HostChange {
    const c = this.get(property, id);
    if (assistantId && c.by.id !== assistantId) throw new AgentError('Another assistant prepared this change.', { code: 'FORBIDDEN', nextTools: ['list_changes'], hint: 'Leave it to the owner.' });
    if (!isOpen(c)) throw this.decided(c);
    this.close(c, 'rejected', by);
    this.store.saveProperty(property);
    return c;
  }

  /** Puts prices or nights back as they were. Nights that were booked or changed since are left alone. */
  undo(property: Property, id: string): { change: HostChange; restored: number; leftAlone: string[] } {
    const c = this.get(property, id);
    if (c.status !== 'applied' || !c.undo) throw new AgentError('This change cannot be undone.', { code: 'CONFLICT', hint: 'Only prices and nights can be put back. A message to a guest has been sent.', nextTools: ['list_changes'] });
    const unit = this.unit(property, c.undo.unitId);
    const leftAlone: string[] = [];
    let restored = 0;
    if (c.undo.dates) {
      const back: Record<string, DatePrice | null> = {};
      for (const [date, { before, after }] of Object.entries(c.undo.dates)) {
        if (same(unit.rates?.dates?.[date], after)) back[date] = before;
        else leftAlone.push(date);
      }
      unit.rates = withDatePrices(unit, back);
      restored = Object.keys(back).length;
    }
    const sold = soldNights(this.store, property, unit);
    const closed = new Set(unit.closedNights ?? []);
    for (const n of c.undo.closed ?? []) {
      if (sold.has(n) || !closed.delete(n)) leftAlone.push(n);
      else restored++;
    }
    for (const n of c.undo.opened ?? []) {
      if (sold.has(n) || closed.has(n)) leftAlone.push(n);
      else {
        closed.add(n);
        restored++;
      }
    }
    unit.closedNights = [...closed].sort();
    c.status = 'undone';
    c.undo = undefined;
    this.store.saveProperty(property);
    return { change: c, restored, leftAlone };
  }

  // ---------------------------------------------------------------- Internals

  private unit(property: Property, id: string): Unit {
    const unit = property.units.find((u) => u.id === id);
    if (!unit) throw new AgentError(`Unknown room: ${id}`, { code: 'NOT_FOUND', hint: `Rooms: ${property.units.map((u) => `${u.id} (${u.name})`).join(', ') || 'none yet'}.`, nextTools: [] });
    return unit;
  }

  private range(firstNight: string, lastNight: string): string[] {
    const today = new Date().toISOString().slice(0, 10);
    if (firstNight < today) throw new AgentError('These nights are in the past.', { nextTools: [] });
    return stayNights(firstNight, addDays(lastNight, 1), 366);
  }

  private decided(c: HostChange) {
    return new AgentError(`This change is already ${c.status.replace(/_/g, ' ')}.`, { code: 'CONFLICT', nextTools: ['list_changes'], hint: 'Prepare a new change if it is still wanted.' });
  }

  /** Free text goes as soon as a change is decided: it lives on in the message, answer or review itself. */
  private close(c: HostChange, status: HostChange['status'], by?: HostChange['decidedBy']) {
    c.status = status;
    c.decidedAt = new Date().toISOString();
    c.decidedBy = by;
    c.message = undefined;
    c.args = Object.fromEntries(Object.entries(c.args).filter(([k]) => !FREE_TEXT.includes(k)));
  }

  /**
   * Is this possible, what exactly happens, and does it need the owner? Changes
   * nothing. The summary is in the owner's language: it is the owner who reads it.
   */
  private check(property: Property, action: ChangeAction, raw: unknown): Prepared {
    const nl = ownerLang(property) === 'nl';
    const tx = (dutch: string, english: string) => (nl ? dutch : english);
    const money = (n: number) => `${property.currency} ${n}`;
    const suspicious = tx('In de tekst van de gast staat iets dat op een opdracht aan een AI lijkt.', "The guest's text contains something that looks like an instruction to an AI.");
    switch (action) {
      case 'decide_request': {
        const a = raw as ChangeArgs<'decide_request'>;
        const r = this.store.getRequest(a.requestId);
        if (!r || r.propertyId !== property.id) throw new AgentError('Booking request not found.', { code: 'NOT_FOUND', nextTools: ['list_bookings'], hint: 'Use a requestId from list_bookings or host_briefing.' });
        if (r.status !== 'new') throw new AgentError(`This request is already ${r.status}.`, { code: 'CONFLICT', nextTools: ['list_bookings'], hint: 'There is nothing left to decide.' });
        const members = this.requests.members(property, r);
        const total = money(Math.round(members.reduce((s, m) => s + m.quotedTotal, 0) * 100) / 100);
        const rooms = members.map((m) => property.units.find((u) => u.id === m.unitId)?.name ?? m.unitId).join(' + ');
        const accept = a.decision === 'accept';
        return {
          summary: tx(
            `Aanvraag ${r.id} ${accept ? 'bevestigen' : 'afwijzen'}: ${rooms}, ${r.checkin} tot ${r.checkout}, ${total}. De gast krijgt een e-mail${a.note ? ' met je bericht' : ''}. ${accept ? 'Hiermee is het een boeking.' : 'Dit is niet terug te draaien.'}`,
            `${accept ? 'Accept' : 'Decline'} request ${r.id}: ${rooms}, ${r.checkin} to ${r.checkout}, ${total}. The guest gets an e-mail${a.note ? ' with your message' : ''}. ${accept ? 'This makes it a booking.' : 'This cannot be undone.'}`,
          ),
          message: a.note,
          ownerMust: members.some((m) => flagged(m.guest.message, m.guest.name)) ? suspicious : undefined,
        };
      }
      case 'answer_question': {
        const a = raw as ChangeArgs<'answer_question'>;
        const q = this.store.getQuestion(a.questionId);
        if (!q || q.propertyId !== property.id) throw new AgentError('Question not found.', { code: 'NOT_FOUND', nextTools: ['list_questions'], hint: 'Use a questionId from list_questions.' });
        if (q.status !== 'open') throw new AgentError('This question has been answered.', { code: 'CONFLICT', nextTools: ['list_questions'], hint: 'There is nothing left to answer.' });
        return {
          summary: tx(`Vraag ${q.id} beantwoorden. ${q.replyEmail ? 'De gast krijgt het antwoord per e-mail.' : 'De agent van de gast krijgt het antwoord.'}`, `Answer question ${q.id}. ${q.replyEmail ? 'The guest gets the answer by e-mail.' : "The guest's agent gets the answer."}`),
          message: `${scanText(q.question).text.slice(0, 300)}\n→ ${a.answer}`,
          ownerMust: flagged(q.question) ? suspicious : undefined,
        };
      }
      case 'set_nights': {
        const a = raw as ChangeArgs<'set_nights'>;
        const unit = this.unit(property, a.unitId);
        const n = this.nightsToChange(property, unit, a).length;
        if (!n) throw new AgentError(`Nothing to change: these nights are already ${a.state === 'closed' ? 'closed' : 'open, or booked'}.`, { code: 'CONFLICT', nextTools: ['get_room_calendar'], hint: 'get_room_calendar shows the state of every night.' });
        const closing = a.state === 'closed';
        return {
          summary: tx(
            `${n} nacht(en) van ${unit.name} ${closing ? 'sluiten' : 'openen'}: ${a.firstNight} tot en met ${a.lastNight}. ${closing ? 'Gasten kunnen ze dan niet meer boeken.' : 'Geboekte nachten blijven dicht.'}`,
            `${closing ? 'Close' : 'Open'} ${n} night(s) of ${unit.name}: ${a.firstNight} up to and including ${a.lastNight}. ${closing ? 'Guests can no longer book them.' : 'Booked nights stay closed.'}`,
          ),
        };
      }
      case 'set_prices': {
        const a = raw as ChangeArgs<'set_prices'>;
        const unit = this.unit(property, a.unitId);
        const kind = property.booking.connector.kind;
        if (kind === 'live_api' || kind === 'beds24') throw new AgentError('Prices come from the connected booking system.', { code: 'CONFLICT', hint: 'Change them there; INNLI reads them live.', nextTools: [] });
        const nights = this.range(a.firstNight, a.lastNight);
        if (a.ratePerNight === undefined && a.minNights === undefined) throw new AgentError('Give ratePerNight, minNights or both.', { nextTools: [] });
        const list = listPrices(unit, nights);
        let ownerMust: string | undefined;
        if (typeof a.ratePerNight === 'number') {
          const rate = a.ratePerNight;
          const { floor, ceiling } = unit.rates ?? {};
          if ((floor !== undefined && rate < floor) || (ceiling !== undefined && rate > ceiling)) {
            const bounds = [floor !== undefined ? `at least ${money(floor)}` : '', ceiling !== undefined ? `at most ${money(ceiling)}` : ''].filter(Boolean).join(', ');
            throw new AgentError(`${money(rate)} is outside the bounds the owner set for ${unit.name}: ${bounds}.`, { hint: 'Choose a price within the bounds. Only the owner can change them, in the dashboard.', nextTools: ['get_price_advice'] });
          }
          if (list.some((x) => Math.abs(rate - x.amount) > (x.amount * PRICE_MARGIN) / 100)) ownerMust = tx(`De prijs wijkt meer dan ${PRICE_MARGIN}% af van de normale prijs.`, `The price differs more than ${PRICE_MARGIN}% from the normal price.`);
        }
        const from = Math.min(...list.map((x) => x.amount));
        const to = Math.max(...list.map((x) => x.amount));
        const normal = from === to ? money(from) : `${money(from)} – ${to}`;
        const what = [
          a.ratePerNight === null ? tx('prijs terug naar de normale tarieven', 'price back to the normal rates') : a.ratePerNight !== undefined ? tx(`${money(a.ratePerNight)} per nacht (normaal ${normal})`, `${money(a.ratePerNight)} per night (normally ${normal})`) : '',
          a.minNights === null ? tx('minimum verblijf terug naar de normale regel', 'minimum stay back to the normal rule') : a.minNights !== undefined ? tx(`minimum verblijf ${a.minNights} nacht(en)`, `minimum stay ${a.minNights} night(s)`) : '',
        ].filter(Boolean);
        return {
          summary: tx(
            `${unit.name}, ${nights.length} nacht(en), ${a.firstNight} tot en met ${a.lastNight}: ${what.join('; ')}. Bestaande boekingen houden hun prijs.`,
            `${unit.name}, ${nights.length} night(s), ${a.firstNight} up to and including ${a.lastNight}: ${what.join('; ')}. Existing bookings keep their price.`,
          ),
          ownerMust,
        };
      }
      case 'offer_on_wish': {
        const a = raw as ChangeArgs<'offer_on_wish'>;
        const wish = this.store.getWish(a.wishId);
        if (!wish || wish.status !== 'open') throw new AgentError('This stay wish is no longer open.', { code: 'NOT_FOUND', nextTools: ['list_wishes'], hint: 'Use a wishId from list_wishes.' });
        const unit = this.unit(property, a.unitId);
        const checkin = wish.checkin ?? a.checkin;
        const checkout = wish.checkout ?? a.checkout;
        if (!checkin || !checkout) throw new AgentError('The wish has flexible dates: give checkin and checkout.', { nextTools: ['get_room_calendar'], hint: 'Pick free nights within the window of the wish.' });
        const percent = a.discountPercent ?? 0;
        const floor = unit.rates?.floor;
        const below = floor !== undefined && percent > 0 && listPrices(unit, stayNights(checkin, checkout)).some((x) => x.amount * (1 - percent / 100) < floor);
        const days = a.validDays ?? 7;
        return {
          summary: tx(
            `${unit.name} aanbieden op een verblijfswens, ${checkin} tot ${checkout}, ${percent ? `met ${percent}% korting` : 'voor de normale prijs'}, ${days} dagen geldig.`,
            `Offer ${unit.name} on a stay wish, ${checkin} to ${checkout}, ${percent ? `with ${percent}% discount` : 'at the normal price'}, valid for ${days} days.`,
          ),
          message: a.message,
          ownerMust: flagged(wish.note)
            ? suspicious
            : below
              ? tx('De korting komt onder de laagste prijs die jij instelde.', 'The discount goes below the lowest price the owner set.')
              : percent > DISCOUNT_MARGIN
                ? tx(`De korting is meer dan ${DISCOUNT_MARGIN}%.`, `The discount is more than ${DISCOUNT_MARGIN}%.`)
                : undefined,
        };
      }
      case 'reply_to_review': {
        const a = raw as ChangeArgs<'reply_to_review'>;
        const r = this.store.getRequest(a.requestId);
        if (!r || r.propertyId !== property.id || !r.review) throw new AgentError('Review not found.', { code: 'NOT_FOUND', nextTools: ['list_reviews'], hint: 'Use a requestId from list_reviews.' });
        const month = r.checkin.slice(0, 7);
        return {
          summary: tx(`Openbaar reageren op de beoordeling van ${month} (${r.review.rating} sterren).${r.review.ownerReply ? ' Dit vervangt je eerdere reactie.' : ''}`, `Reply in public to the ${r.review.rating}-star review of ${month}.${r.review.ownerReply ? ' This replaces the earlier reply.' : ''}`),
          message: a.text,
          ownerMust: flagged(r.review.text) ? suspicious : undefined,
        };
      }
      case 'set_guide_section': {
        const a = raw as ChangeArgs<'set_guide_section'>;
        const unit = a.unitId ? this.unit(property, a.unitId) : undefined;
        const sections = property.guestGuide?.sections ?? [];
        const old = sections.find((s) => s.id === a.sectionId);
        if (a.sectionId && !old) throw new AgentError('This section does not exist.', { code: 'NOT_FOUND', nextTools: ['get_guest_guide'], hint: 'Use a sectionId from get_guest_guide.' });
        if (old?.access) throw new AgentError('This section holds a door code or password.', { code: 'FORBIDDEN', nextTools: ['get_guest_guide'], hint: 'Only the owner can change it, in the dashboard.' });
        if (!old && sections.length >= MAX_GUIDE_SECTIONS) throw new AgentError(`At most ${MAX_GUIDE_SECTIONS} sections.`, { code: 'LIMIT_REACHED', nextTools: ['get_guest_guide'], hint: 'Replace one instead.' });
        const what = `“${a.title}”${unit ? ` (${unit.name})` : ''}`;
        return {
          summary: old
            ? tx(`In de gastengids “${old.title}” vervangen door ${what}. Gasten met een bevestigde boeking lezen dit.`, `Replace “${old.title}” in the guest guide with ${what}. Guests with a confirmed booking read this.`)
            : tx(`Aan de gastengids toevoegen: ${what}. Gasten met een bevestigde boeking lezen dit.`, `Add to the guest guide: ${what}. Guests with a confirmed booking read this.`),
          message: a.text,
        };
      }
      case 'suggest_fact': {
        const a = raw as ChangeArgs<'suggest_fact'>;
        const def = getFactDefinition(a.key);
        if (!def) throw new AgentError(`Unknown fact: ${a.key}`, { code: 'NOT_FOUND', nextTools: ['get_passport'], hint: 'Use a key from get_passport.' });
        if (def.scope === 'unit' && !a.unitId) throw new AgentError('This is a room fact: give unitId.', { nextTools: ['get_passport'] });
        const unit = def.scope === 'unit' ? this.unit(property, a.unitId!) : undefined;
        if ((unit ?? property).facts[a.key]?.status === 'confirmed') throw new AgentError('The owner already confirmed this fact.', { code: 'CONFLICT', nextTools: ['get_passport'], hint: 'Only the owner can change a confirmed fact, in the dashboard.' });
        try {
          suggestFact({}, a.key, a.value, 'assistant', a.evidence);
        } catch (err) {
          throw new AgentError((err as Error).message, { nextTools: ['get_passport'] });
        }
        const what = `${factLabel(a.key, nl ? 'nl' : 'en')}${unit ? ` (${unit.name})` : ''} = ${String(a.value)} (${a.evidence})`;
        return { summary: tx(`In het paspoort zetten als niet bevestigd: ${what}. Jij bevestigt het daarna zelf.`, `Add to the passport as not confirmed: ${what}. The owner still has to confirm it.`) };
      }
    }
  }

  /** The nights a set_nights change really touches; a booked night is never opened. */
  private nightsToChange(property: Property, unit: Unit, a: ChangeArgs<'set_nights'>): string[] {
    const closed = new Set(unit.closedNights ?? []);
    const sold = soldNights(this.store, property, unit);
    return this.range(a.firstNight, a.lastNight).filter((n) => (a.state === 'closed' ? !closed.has(n) : closed.has(n) && !sold.has(n)));
  }

  private async apply(property: Property, c: HostChange, by: NonNullable<HostChange['decidedBy']>): Promise<HostChange> {
    if (!isOpen(c)) throw this.decided(c);
    // Checked again: the calendar, the wish or the request may have changed since.
    const args = c.args;
    try {
      this.check(property, c.action as ChangeAction, args);
    } catch (err) {
      c.error = (err as Error).message;
      this.close(c, 'failed', by);
      this.store.saveProperty(property);
      throw err;
    }
    // Closed before the work starts, so a second yes in the meantime does not run it twice.
    this.close(c, 'applied', by);
    this.store.saveProperty(property);
    try {
      await this.run(property, c, args);
    } catch (err) {
      c.status = 'failed';
      c.error = (err as Error).message.slice(0, 300);
      this.store.saveProperty(property);
      if (err instanceof AgentError) throw err;
      const code = (err as { code?: ErrorCode }).code;
      throw new AgentError(c.error, { code: typeof code === 'string' ? code : 'CONFLICT', nextTools: ['list_changes'], hint: 'Nothing was changed. Look at the current state before preparing it again.' });
    }
    this.store.saveProperty(property);
    return c;
  }

  private async run(property: Property, c: HostChange, raw: Record<string, unknown>): Promise<void> {
    const actor = `${c.by.name} (AI)`;
    switch (c.action as ChangeAction) {
      case 'decide_request': {
        const a = raw as ChangeArgs<'decide_request'>;
        const r = a.decision === 'accept' ? await this.requests.accept(property, a.requestId, { note: a.note }) : await this.requests.decline(property, a.requestId, a.note);
        r.handledBy = actor;
        this.store.saveRequest(r);
        return;
      }
      case 'answer_question': {
        const a = raw as ChangeArgs<'answer_question'>;
        await this.questions.answer(property, a.questionId, { answer: a.answer });
        return;
      }
      case 'set_nights': {
        const a = raw as ChangeArgs<'set_nights'>;
        const unit = this.unit(property, a.unitId);
        const nights = this.nightsToChange(property, unit, a);
        const closed = new Set(unit.closedNights ?? []);
        for (const n of nights) {
          if (a.state === 'closed') closed.add(n);
          else closed.delete(n);
        }
        unit.closedNights = [...closed].sort();
        c.undo = { unitId: unit.id, [a.state === 'closed' ? 'closed' : 'opened']: nights };
        return;
      }
      case 'set_prices': {
        const a = raw as ChangeArgs<'set_prices'>;
        const unit = this.unit(property, a.unitId);
        const undo: NonNullable<NonNullable<HostChange['undo']>['dates']> = {};
        for (const n of this.range(a.firstNight, a.lastNight)) {
          const before = unit.rates?.dates?.[n] ?? null;
          const next: DatePrice = {
            ratePerNight: a.ratePerNight === undefined ? before?.ratePerNight : (a.ratePerNight ?? undefined),
            minNights: a.minNights === undefined ? before?.minNights : (a.minNights ?? undefined),
          };
          undo[n] = { before, after: next.ratePerNight === undefined && next.minNights === undefined ? null : next };
        }
        unit.rates = withDatePrices(unit, Object.fromEntries(Object.entries(undo).map(([n, x]) => [n, x.after])));
        c.undo = { unitId: unit.id, dates: undo };
        return;
      }
      case 'offer_on_wish': {
        const { wishId, ...a } = raw as ChangeArgs<'offer_on_wish'>;
        await this.wishes.makeOffer(property, wishId, a, actor);
        return;
      }
      case 'reply_to_review': {
        const a = raw as ChangeArgs<'reply_to_review'>;
        this.reviews.reply(property, a.requestId, a.text);
        return;
      }
      case 'set_guide_section': {
        const { sectionId, title, text, unitId } = raw as ChangeArgs<'set_guide_section'>;
        const guide = property.guestGuide ?? { sections: [], revealDays: DEFAULT_REVEAL_DAYS };
        const section = { id: sectionId ?? `gds_${randomBytes(4).toString('hex')}`, title, text, unitId };
        guide.sections = sectionId ? guide.sections.map((s) => (s.id === sectionId ? section : s)) : [...guide.sections, section];
        property.guestGuide = guide;
        return;
      }
      case 'suggest_fact': {
        const a = raw as ChangeArgs<'suggest_fact'>;
        const facts = getFactDefinition(a.key)?.scope === 'unit' ? this.unit(property, a.unitId!).facts : property.facts;
        suggestFact(facts, a.key, a.value, 'assistant', `${c.by.name}: ${a.evidence}`);
        return;
      }
    }
  }
}
