// What the editor's key handler (EditView) and its keyboard guide (KeyboardGuide.tsx) share.

// The keys the browser turns into a press of the focused control. A link takes only Enter: Space still plays.
// By tag, not role: a clip is a div with a button's role, and no key presses it.
export const pressesControl = (tagName: string, key: string): boolean => {
  if (tagName === 'A') return key === 'Enter';
  return (tagName === 'BUTTON' || tagName === 'SUMMARY') && (key === 'Enter' || key === ' ');
};

// ? by the character typed, not the key's place: keyboard layouts have it on different keys, most with Shift.
export const opensGuide = (e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>): boolean =>
  e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey;

// keys: the ways to do it, each the keys held together with a space between them.
export type Shortcut = {action: string; keys: string[]};
export type ShortcutGroup = {title: string; shortcuts: Shortcut[]};

// Words for the modifiers, not ⌘ and ⌥, so a screen reader says them.
export const shortcutGroups = (mac: boolean): ShortcutGroup[] => {
  const cmd = mac ? 'Cmd' : 'Ctrl';
  const alt = mac ? 'Option' : 'Alt';
  return [
    {title: 'Playback', shortcuts: [
      {action: 'Play or pause', keys: ['Space']},
      {action: 'Step one frame', keys: ['←', '→']},
      {action: 'Step 10 frames', keys: ['Shift ←', 'Shift →']},
      {action: 'Go to the previous or next cut', keys: ['↑', '↓']},
      {action: 'Go to the start or the last frame', keys: ['Home', 'End']},
    ]},
    {title: 'Editing', shortcuts: [
      {action: 'Split at the playhead', keys: ['S']},
      {action: 'Duplicate the selection', keys: [`${cmd} D`]},
      {action: 'Delete the selection', keys: ['Delete']},
      {action: 'Clear the selection', keys: ['Esc']},
      {action: 'Start the text or sound at the playhead', keys: ['[']},
      {action: 'End the text or sound at the playhead', keys: [']']},
      {action: 'Move the focused shot earlier or later', keys: ['Shift ↑', 'Shift ↓']},
      {action: 'Comment on this moment', keys: ['C']},
      {action: 'Undo', keys: [`${cmd} Z`]},
      {action: 'Redo', keys: [`Shift ${cmd} Z`]},
    ]},
    {title: 'Text', shortcuts: [
      {action: 'New caption at the playhead', keys: ['T']},
      {action: 'Find and replace', keys: ['/']},
      {action: 'Type in the selected text', keys: ['Enter']},
      {action: 'Finish typing', keys: ['Esc', `${cmd} Enter`]},
      {action: 'Nudge text 1 px', keys: [`${alt} Arrows`]},
      {action: 'Nudge text 10 px', keys: [`Shift ${alt} Arrows`]},
    ]},
    {title: 'Source preview', shortcuts: [
      {action: 'Mark the start', keys: ['I']},
      {action: 'Mark the end', keys: ['O']},
    ]},
  ];
};
