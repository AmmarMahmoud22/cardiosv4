/**
 * Small helpers shared by the keyboard shortcuts.
 *
 * Ctrl+K and Ctrl+N must never fire while someone is typing: not in an input, a
 * textarea, a select, a contenteditable, and not inside the AI chat panel.
 */

export const SHORTCUT_EVENTS = {
  focusPatientSearch: 'cardios:focus-patient-search',
  newClinicalNote: 'cardios:new-clinical-note'
};

/** True when the keystroke belongs to a field the user is typing in. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  const tag = (el.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (el.isContentEditable) return true;
  // The AI assistant and any dialog own their keys.
  if (el.closest('[data-cardios-chat="1"]')) return true;
  if (el.closest('[role="dialog"]')) return true;
  return false;
}

/** Ctrl+key on Windows/Linux, Cmd+key on macOS. */
export function isShortcutKey(event: KeyboardEvent, key: string): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
  return String(event.key || '').toLowerCase() === key.toLowerCase();
}

/**
 * New clinical note. Chrome and Firefox keep Ctrl+N for themselves (a new
 * browser window), so Alt+N is accepted too and reaches the page everywhere.
 */
export function isNoteShortcut(event: KeyboardEvent): boolean {
  if (String(event.key || '').toLowerCase() !== 'n') return false;
  if (event.altKey && !event.ctrlKey && !event.metaKey) return true;
  return (event.ctrlKey || event.metaKey) && !event.altKey;
}
