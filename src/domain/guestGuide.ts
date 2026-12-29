import { addDays } from './dates.ts';
import type { GuestGuide } from './types.ts';

/** Days before arrival that door codes and wifi passwords appear, unless the owner chose otherwise. */
export const DEFAULT_REVEAL_DAYS = 3;
export const MAX_GUIDE_SECTIONS = 30;

export interface GuideStay {
  status: string;
  checkin: string;
  checkout: string;
  unitIds: string[];
  /** Personal data was removed: the link no longer belongs to a guest. */
  anonymised?: boolean;
}

export interface GuideSectionView {
  title: string;
  /** Left out while the section is not visible yet. */
  text?: string;
  unitId?: string;
  /** First day a door code or password is shown. */
  availableFrom?: string;
}

/**
 * What one guest may read today: only with a confirmed booking, only about the
 * rooms booked, until the day of departure, and codes only shortly before arrival.
 */
export function guideForStay(guide: GuestGuide | undefined, stay: GuideStay, today: string): GuideSectionView[] {
  if (!guide?.sections.length || stay.status !== 'accepted' || stay.anonymised || today > stay.checkout) return [];
  const from = addDays(stay.checkin, -guide.revealDays);
  return guide.sections
    .filter((s) => !s.unitId || stay.unitIds.includes(s.unitId))
    .map((s) => ({ title: s.title, unitId: s.unitId, ...(s.access && today < from ? { availableFrom: from } : { text: s.text }) }));
}
