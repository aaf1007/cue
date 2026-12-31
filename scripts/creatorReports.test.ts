import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseReport} from '../src/desktop/creatorCsv.ts';
import {ReportError} from '../shared/creatorInsights.ts';

test('TikTok Studio keeps long IDs exact, including quoted captions and a CSV line break', () => {
  const {videos, skipped} = parseReport('tiktok', '\uFEFFVideo title,Video link,Post time,Total views,Total likes,Comments,Shares,Average watch time,Watched full video\r\n' +
    '"Friday,\r\n""again""",https://www.tiktok.com/@mac/video/7312345678901234567?utm_source=private,2026-03-10,"2,345",102,0,,5.4s,24.7%\r\n');
  assert.equal(skipped, 0);
  assert.deepEqual(videos, [{id:'7312345678901234567', title:'Friday, "again"', published:'2026-03-10',
    views:2345, likes:102, comments:0, watchSeconds:5.4, completion:24.7}]);
});

test('Meta exports only contribute Reels, keeping views separate from reach', () => {
  const {videos, skipped} = parseReport('instagram', 'sep=;\r\nPost ID;Description;Post type;Permalink;Views;Reach;Likes;Saves;Shares;Account name\r\n' +
    '081;unrelated;IG carousel;https://www.instagram.com/p/abc/;450;401;4;1;3;Shop\r\n' +
    '089;Surf;IG reel;https://www.instagram.com/reel/R_Hx-7/;0;0;0;0;--;Shop\r\n');
  assert.equal(skipped, 1);
  assert.deepEqual(videos, [{id:'089',title:'Surf',views:0,reach:0,likes:0,saves:0}]);
});

test('YouTube Studio skips the total, parses playback time and retains a missing count', () => {
  const {videos, skipped} = parseReport('youtube', 'Content\tVideo title\tViews\tComments added\tAverage view duration\tLikes\n' +
    'Total\t\t1200\t12\t0:01:07\t56\nABCd_1234-X\tSwell\t1200\t12\t0:01:07\t—');
  assert.equal(skipped, 1);
  assert.deepEqual(videos, [{id:'ABCd_1234-X',title:'Swell',views:1200,comments:12,watchSeconds:67}]);
});

test('a Reel permalink can stand in for a missing post ID, without its tracking parameters', () => {
  const {videos} = parseReport('instagram', 'Permalink,Plays,Saves\nhttps://www.instagram.com/reel/abc_2/?secret=ignored,918,8');
  assert.equal(videos[0].id, 'abc_2');
  assert.equal(videos[0].views, 918);
  assert.doesNotMatch(JSON.stringify(videos), /ignored|secret/);
});

for (const [reason, csv] of [
  ['summary only','Date,Views\n2026-04-01,23'],
  ['different platform','Permalink,Views\nhttps://www.instagram.com/reel/reelid/,4'],
  ['bad URL','Video link,Video views\nhttps://elsewhere.test/@x/video/123,4'],
  ['repeated post','Video ID,Video views\n115,4\n115,6'],
  ['missing counts','Video ID,Video views\n145,—'],
  ['negative count','Video ID,Video views\n145,-1'],
  ['rounded spreadsheet ID','Video ID,Video views\n7.31234E+18,4'],
  ['shifted field','Video ID,Video views\n145,1,000'],
  ['invalid watch time','Video ID,Video views,Average watch time\n145,20,1:99'],
  ['ambiguous double count','Video ID,Views,Video views\n145,200,230'],
  ['unclosed quote','Video ID,Video views\n145,"2'],
  ['invalid UTF-8','Video ID,Video views,Video title\n145,1,\uFFFD'],
]) test('refuse an unusable report before preview · ' + reason, () => {
  assert.throws(() => parseReport('tiktok', csv), ReportError);
});
