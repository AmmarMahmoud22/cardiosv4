/**
 * Dose slot helpers.
 *
 * The slot shown to the patient, and the moment a dose counts as missed, both
 * come from the prescription's own wording. Nothing here invents a slot: when
 * the wording does not name a time of day (or names more than one, as in
 * "مرتين يومياً"), the slot is null and the UI shows no slot at all.
 */

export type DoseSlot = 'Morning' | 'Afternoon' | 'Evening';

export const SLOT_LABEL_AR: Record<DoseSlot, string> = {
  Morning: 'صباحاً',
  Afternoon: 'ظهراً',
  Evening: 'مساءً'
};

/** End of each slot's window, in minutes since midnight. */
const SLOT_END_MINUTES: Record<DoseSlot, number> = {
  Morning: 12 * 60,
  Afternoon: 17 * 60,
  Evening: 24 * 60
};

/** Wording that means more than one dose a day, so no single slot is right. */
const MULTI_DOSE_WORDS = [
  'مرتين', 'مرتان', 'ثلاث مرات', 'كل ساعتين',
  'twice', 'three times', 'two times', 'bid', 'tid', 'qid',
  'every 4', 'every 6', 'every 8', 'every 12', 'كل 4', 'كل 6', 'كل 8', 'كل 12'
];

const SLOT_WORDS: Array<[DoseSlot, string[]]> = [
  ['Morning', ['صباح', 'افطار', 'morning', 'breakfast']],
  ['Afternoon', ['ظهر', 'غداء', 'lunch', 'noon', 'afternoon', 'midday']],
  ['Evening', ['مساء', 'نوم', 'عشاء', 'evening', 'night', 'bedtime', 'bed time', 'dinner']]
];

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '') // Arabic diacritics and tatweel
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي');
}

/** The dose slot named by the prescription text, or null when it names none. */
export function slotFromInstructions(instructions?: string): DoseSlot | null {
  if (!instructions) return null;
  const text = normalize(instructions).trim();
  if (!text) return null;
  if (MULTI_DOSE_WORDS.some((word) => text.includes(word))) return null;
  const matches = SLOT_WORDS
    .filter(([, words]) => words.some((word) => text.includes(word)))
    .map(([slot]) => slot);
  return matches.length === 1 ? matches[0] : null;
}

/** "08:00" -> 480. Null when the value is not a valid HH:MM time. */
export function parseClockMinutes(value?: string): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function slotFromClock(minutes: number): DoseSlot {
  if (minutes < 12 * 60) return 'Morning';
  if (minutes < 17 * 60) return 'Afternoon';
  return 'Evening';
}

/**
 * Minutes since midnight when this dose becomes due.
 * A reminder clock that agrees with the prescription's own slot wins; otherwise
 * the end of the prescription's slot is used; with neither, there is no time.
 */
export function doseDueMinutes(instructions?: string, reminderTime?: string): number | null {
  const slot = slotFromInstructions(instructions);
  const clock = parseClockMinutes(reminderTime);
  if (clock !== null && (slot === null || slotFromClock(clock) === slot)) return clock;
  if (slot) return SLOT_END_MINUTES[slot];
  return null;
}

/** Whether this dose is past due at `nowMinutes` (minutes since midnight). */
export function isDoseOverdue(
  instructions: string | undefined,
  reminderTime: string | undefined,
  nowMinutes: number,
  graceMinutes = 0
): boolean {
  const due = doseDueMinutes(instructions, reminderTime);
  if (due === null) return false;
  return nowMinutes >= due + graceMinutes;
}

/**
 * The text shown beside a medication: "08:00 صباحاً", "صباحاً", "08:00", or ""
 * when the prescription says nothing about a time and there is no reminder clock.
 */
export function doseSlotText(instructions?: string, reminderTime?: string): string {
  const slot = slotFromInstructions(instructions);
  const clock = parseClockMinutes(reminderTime);
  const time = clock === null ? '' : String(reminderTime).trim();
  if (slot && clock !== null) {
    return slotFromClock(clock) === slot ? `${time} ${SLOT_LABEL_AR[slot]}` : SLOT_LABEL_AR[slot];
  }
  if (slot) return SLOT_LABEL_AR[slot];
  return time;
}
