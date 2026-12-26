import assert from 'node:assert/strict';
import test, {afterEach, mock} from 'node:test';
import {plain, searchPictures, takePicture} from '../server/pictureSearch.ts';

const signal = new AbortController().signal;
const page = (id: number, more: object = {}, info: object = {}) => ({
  pageid: id, title: `File:Ramen_bowl ${id}.jpg`, index: id, imageinfo: [{
    width: 3000, height: 2000, thumburl: `https://thumb.wikimedia.org/a/${id}.jpg`, url: `https://upload.wikimedia.org/a/${id}.jpg`, descriptionurl: `https://commons.wikimedia.org/wiki/File:Ramen_${id}.jpg`,
    extmetadata: {Artist: {value: '<a href="//x">Jo &amp; <b>Kim</b></a>'}, LicenseShortName: {value: 'CC BY 4.0'}}, ...info,
  }], ...more,
});
// Answers one request after another, and keeps what was asked.
function answers(...list: (object | Error)[]): URL[] {
  const asked: URL[] = [];
  mock.method(globalThis, 'fetch', async (url: string) => {
    asked.push(new URL(url));
    const next = list[Math.min(asked.length, list.length) - 1];
    if (next instanceof Error) throw next;
    return Response.json(next);
  });
  return asked;
}
const busy = {error: {code: 'cirrussearch-too-busy-error', info: 'busy'}};
afterEach(() => mock.reset());

test('what is written about a file is read as words', () => {
  assert.equal(plain('<a href="//x">Jo &amp; <b>Kim</b></a>&nbsp;&#8211; &#x41; &nope;'), 'Jo & Kim – A &nope;');
  assert.equal(plain(undefined), '');
  assert.equal(plain('&#9999999;'), '&#9999999;');
});

test('a search gives the pictures in order, with whom to credit', async () => {
  const asked = answers({query: {pages: [page(2), page(1)]}, continue: {gsroffset: 24}});
  assert.deepEqual(await searchPictures('  ramen   bowl ', 0, signal), {
    found: [1, 2].map((id) => ({id, name: 'Ramen bowl ' + id, by: 'Jo & Kim', license: 'CC BY 4.0', thumb: `https://thumb.wikimedia.org/a/${id}.jpg`, ratio: 1.5})), more: 24,
  });
  assert.equal(asked[0].origin, 'https://commons.wikimedia.org');
  assert.equal(asked[0].searchParams.get('gsrsearch'), 'ramen bowl filetype:bitmap');
  await assert.rejects(searchPictures(' ', 0, signal), /Type what to look for/);
  assert.equal(asked.length, 1);
});

test('only what is on Wikimedia is shown', async () => {
  answers({query: {pages: [
    page(1, {}, {thumburl: 'http://thumb.wikimedia.org/a.jpg'}), page(2, {}, {thumburl: 'https://evil.org/a.jpg'}), page(3, {}, {thumburl: 'https://wikimedia.org.evil.org/a.jpg'}),
    page(4, {}, {thumburl: 'https://127.0.0.1/a.jpg'}), page(5, {}, {descriptionurl: 'javascript:alert(1)'}), page(6, {imageinfo: undefined}), page(7, {}, {width: undefined}), page(8, {}, {extmetadata: {}}),
  ]}});
  const {found, more} = await searchPictures('ramen', 0, signal);
  assert.deepEqual([found.map(({id, by, license}) => [id, by, license]), more], [[[8, 'unknown author', 'see its page']], undefined]);
});

test('a busy search is tried again, and one that stays busy says so', async () => {
  mock.timers.enable({apis: ['setTimeout']});
  const hurry = async <T>(work: Promise<T>): Promise<T> => {
    let done = false;
    void work.catch(() => {}).then(() => (done = true));
    while (!done) {
      await new Promise((resolve) => setImmediate(resolve));
      mock.timers.tick(5000);
    }
    return work;
  };
  const asked = answers(busy, {query: {pages: [page(1)]}});
  assert.equal((await hurry(searchPictures('ramen', 0, signal))).found.length, 1);
  assert.equal(asked.length, 2);
  mock.restoreAll();
  const again = answers(busy);
  await assert.rejects(hurry(searchPictures('ramen', 0, signal)), /too busy to search right now/);
  assert.equal(again.length, 4);
  mock.restoreAll();
  answers(new TypeError('fetch failed'));
  await assert.rejects(hurry(searchPictures('ramen', 0, signal)), /can’t be reached/);
});

test('one that is asked for by anything but its number, or is gone, is refused', async () => {
  const asked = answers({query: {pages: [{pageid: undefined, title: 'gone'}]}});
  for (const wrong of [0, -1, 1.5, NaN]) await assert.rejects(takePicture('p', wrong, signal), /not a picture on Wikimedia/);
  assert.equal(asked.length, 0);
  await assert.rejects(takePicture('p', 5, signal), /no longer on Wikimedia/);
});
