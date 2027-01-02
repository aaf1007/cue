// A control the mouse used doesn't keep the keyboard, so the editor's keys work right after a click (Space
// plays, ⌘Z undoes, the arrows step frames) and Enter doesn't press a button again. A checkbox, slider, button
// or link gives the keyboard back once released, also when its words (its <label>) were clicked. A select or a
// colour well opens a menu or a picker: it gives the keyboard back after a pick, and when the menu closed
// without one, the editor takes the next key (`mousePicker`, read by EditView's key handler). A control
// reached with Tab keeps the keyboard (a slider still steps with the arrow keys). App installs it.
const CONTROL = 'button, a[href], summary, input[type=checkbox], input[type=radio], input[type=range], input[type=color], select';

let picker: HTMLElement | null = null; // a select or colour well the mouse opened

export const mousePicker = () => picker;

const opens = (c: Element | null): c is HTMLSelectElement | HTMLInputElement =>
  c instanceof HTMLSelectElement || (c instanceof HTMLInputElement && c.type === 'color');

const release = (c: Element | null) => {
  if (c instanceof HTMLElement && document.activeElement === c) c.blur();
};

export function releaseFocusAfterMouse(): () => void {
  let pressed: Element | null = null;
  const down = (e: PointerEvent) => {
    const t = e.target instanceof Element ? e.target : null;
    const words = t && !t.closest('input, textarea, select, button, [contenteditable]') ? (t.closest('label')?.control ?? null) : null;
    pressed = t?.closest(CONTROL) ?? (words?.matches(CONTROL) ? words : null);
    // A select's words open no menu (it goes back like the rest); a colour well's words open its picker.
    picker = opens(pressed) && !(pressed instanceof HTMLSelectElement && pressed === words) ? pressed : null;
  };
  const up = () => {
    const c = pressed;
    // A click can open a dialog that restores focus to its trigger before
    // this timer runs. That focus belongs to the return from the dialog.
    if (c && c !== picker) setTimeout(() => {
      if (pressed === c) release(c);
    });
  };
  const changed = (e: Event) => {
    const c = picker;
    if (!c || e.target !== c) return;
    // After the page's own change handler, so a pick stays inside the field's undo step.
    setTimeout(() => {
      release(c);
      if (picker === c) picker = null;
    });
  };
  // Not on focusout: a picker in its own window (the colour panel) takes the focus from the page and gives it back.
  const moved = (e: FocusEvent) => {
    if (e.target !== pressed) pressed = null;
    if (e.target !== picker) picker = null;
  };
  const keyed = (e: KeyboardEvent) => {
    pressed = null;
    if (e.key === 'Tab') picker = null;
  };
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('change', changed, true);
  window.addEventListener('focusin', moved, true);
  window.addEventListener('keydown', keyed, true);
  return () => {
    pressed = null;
    window.removeEventListener('pointerdown', down, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('change', changed, true);
    window.removeEventListener('focusin', moved, true);
    window.removeEventListener('keydown', keyed, true);
  };
}
