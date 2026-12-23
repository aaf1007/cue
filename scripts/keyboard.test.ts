import test from 'node:test';
import assert from 'node:assert/strict';
import {opensGuide, pressesControl, shortcutGroups} from '../src/keyboard.ts';

test('a focused button or disclosure takes Enter and Space, a link only Enter', () => {
  for (const tag of ['BUTTON', 'SUMMARY']) {
    assert.equal(pressesControl(tag, 'Enter'), true);
    assert.equal(pressesControl(tag, ' '), true);
  }
  assert.equal(pressesControl('A', 'Enter'), true);
  assert.equal(pressesControl('A', ' '), false);
});

test('the editor keeps its other keys on a button, and every key on the page or a clip', () => {
  for (const key of ['s', 't', 'z', '[', '?', 'Escape', 'Backspace', 'ArrowLeft']) assert.equal(pressesControl('BUTTON', key), false, key);
  for (const tag of ['BODY', 'DIV']) {
    for (const key of ['Enter', ' ']) assert.equal(pressesControl(tag, key), false, tag);
  }
});

const plain = {metaKey: false, ctrlKey: false, altKey: false};

test('? opens the guide wherever the layout has it', () => {
  // The same character from US, German and French keyboards, then what those keys type otherwise.
  for (const code of ['Slash', 'Minus', 'KeyM']) {
    const event = {...plain, key: '?', code, shiftKey: true};
    assert.equal(opensGuide(event), true, code);
  }
  for (const key of ['/', '_', 'ß', ',']) assert.equal(opensGuide({...plain, key}), false, key);
});

test('? with a modifier other than Shift stays the browser’s', () => {
  for (const modifier of ['metaKey', 'ctrlKey', 'altKey']) {
    assert.equal(opensGuide({...plain, key: '?', [modifier]: true}), false, modifier);
  }
});

test('the guide has every key the timeline and the search answer to', () => {
  const keys = new Set(shortcutGroups(true).flatMap(group => group.shortcuts.flatMap(shortcut => shortcut.keys)));
  for (const key of ['↑', '↓', 'Shift ↑', 'Shift ↓', 'Home', 'End', '/']) assert.ok(keys.has(key), key);
});

test('the guide names the modifiers of the keyboard in use', () => {
  const words = (mac: boolean): Set<string> =>
    new Set(shortcutGroups(mac).flatMap(group => group.shortcuts.flatMap(shortcut => shortcut.keys.flatMap(keys => keys.split(' ')))));
  const mac = words(true);
  const other = words(false);
  assert.ok(mac.has('Cmd') && mac.has('Option') && !mac.has('Ctrl') && !mac.has('Alt'));
  assert.ok(other.has('Ctrl') && other.has('Alt') && !other.has('Cmd') && !other.has('Option'));
});
