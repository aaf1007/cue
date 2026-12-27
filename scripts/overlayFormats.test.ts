import assert from 'node:assert/strict';
import {test} from 'node:test';
import {LOOKS, placementOf, textCanvas} from '../remotion/styles.ts';
import {CARDS} from '../shared/cards.ts';
import {CARD_NAMES, type TextItem} from '../shared/types.ts';

const items: TextItem[] = [
  ...(['title', 'caption', 'label', 'bubble', 'popup', 'end'] as const).map(kind => ({kind, id:kind, text:'A short line'})),
  ...CARD_NAMES.map(card => ({id:card, kind:'card' as const, card, text:'', ...CARDS[card].start})),
];

for (const [width, height] of [[720,1280], [320,180], [1280,320], [320,1280], [854,480], [2160,3840], [3840,2160]]) {
  test('overlay positions and sizes scale together at ' + width + ' × ' + height, () => {
    const canvas = textCanvas(width, height);
    assert.equal(Math.min(canvas.width, canvas.height), 1080);
    assert.equal(canvas.width * canvas.scale, width);
    assert.equal(canvas.height * canvas.scale, height);
    for (const look of Object.values(LOOKS)) for (const item of items) {
      const layout = placementOf(item, look, width, height);
      assert.deepEqual(layout, placementOf(item, look, canvas.width, canvas.height));
      assert.equal(layout.w <= 1 && layout.x >= 0 && layout.x <= 1, true, item.id);
      if (width * 16 === height * 9) assert.deepEqual(layout, placementOf(item, look));
    }
  });
}

test('a new picture fits in both directions while an explicit position and width are respected', () => {
  for (const [width, height, ratio] of [[1280,320,1], [1920,1080,9/16], [360,640,16/9], [1080,1920,1]]) {
    const item = {kind:'picture' as const, ratio};
    const initial = placementOf(item, LOOKS.clean, width, height);
    assert.ok(initial.w <= .5 && initial.w * width / ratio <= .5 * height);
    const own = {x:.3, y:.54, w:.7, align:'left' as const};
    assert.deepEqual(placementOf({...item,...own}, LOOKS.clean, width, height), own);
  }
});
