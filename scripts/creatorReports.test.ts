import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseReport} from '../src/desktop/creatorCsv.ts';
import {ReportError} from '../shared/creatorInsights.ts';
import {compareSnapshot, rankVideos, saveSnapshot, setEditLink} from '../src/desktop/creatorReports.ts';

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
  assert.deepEqual(videos, [{id:'089',reelCode:'R_Hx-7',title:'Surf',views:0,reach:0,likes:0,saves:0}]);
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


const report = parseReport('tiktok', 'Video ID,Title,Views,Comments,Shares\n110,Spring,100,1,\n111,Winter,0,,0\n112,Sun,40,8,22\n113,Autumn,10,4,21');

test('ranking is stable, leaves missing values last and computes medians on reported videos', () => {
  const views = rankVideos(report.videos, 'views');
  assert.deepEqual(views.records.map(v => v.title), ['Spring','Sun','Autumn','Winter']);
  assert.equal(views.median, 25);
  assert.equal(views.total, 150);
  const shares = rankVideos(report.videos, 'shares');
  assert.deepEqual(shares.records.map(v => v.title), ['Sun','Autumn','Winter','Spring']);
  assert.equal(shares.measured, 3);
  assert.equal(shares.median, 21);
  assert.equal(shares.total, undefined);
  assert.equal(rankVideos(report.videos, 'likes').median, undefined);
  assert.deepEqual(report.videos.map(v => v.title), ['Spring','Winter','Sun','Autumn']);
});

test('a person may see two Reels, so Cue never adds up reach or averages', () => {
  const values = [{id:'01', title:'May', reach:80, watchSeconds:8, completion:60}];
  for (const metric of ['reach','watchSeconds','completion'] as const) assert.equal(rankVideos(values, metric).total, undefined);
});

test('refresh carries links for matching IDs only, without retaining raw API fields or changing an edit', () => {
  const initial = saveSnapshot(report,'csv');
  const one = setEditLink(initial,'110','video-1');
  const two = setEditLink(one,'111','video-2');
  assert.equal(initial.links.size,0);
  assert.notEqual(one.revision,two.revision);
  assert.equal(initial.importedAt,two.importedAt);
  const raw = {...report, token:'discard', videos:[{...report.videos[0], views:500, extra:'discard'}]};
  const next = saveSnapshot(raw,'api',two);
  assert.equal(next.videos.length,1);
  assert.equal(next.videos[0].views,500);
  assert.doesNotMatch(JSON.stringify(next),/discard/);
  assert.deepEqual([...next.links],[['110','video-1']]);
  assert.equal(setEditLink(next,'110','').links.size,0);
  assert.throws(() => setEditLink(next,'111','video-2'),ReportError);
  assert.equal(saveSnapshot({...raw,platform:'instagram'},'csv',two).links.size,0);
});

test('accepts a pasted Shorts table and forgets query parameters on video links', () => {
  const {videos} = parseReport('youtube', 'Video link\tTitle\tViews\n' +
    'https://www.youtube.com/shorts/fLM1y2-2_kk?si=private\tBerries\t5\n' +
    'https://youtu.be/xy123456789?t=2\tPause\t7\n' +
    'https://youtube.com/watch?v=let3tesT_01&t=11\tShort\t15');
  assert.deepEqual(videos.map(row => row.id), ['fLM1y2-2_kk','xy123456789','let3tesT_01']);
  assert.doesNotMatch(JSON.stringify(videos), /private|youtu/);
  assert.throws(() => parseReport('youtube', 'Video link,Views\nhttps://youtube.com.other.test/shorts/fLM1y2-2_kk,10'), ReportError);
});

test('a blank primary ID can use the link on that row without hiding a conflicting TikTok ID', () => {
  const header = 'Video ID,Video link,Title,Views\n';
  const link = 'https://www.tiktok.com/@example/video/123';
  assert.equal(parseReport('tiktok', header + ',' + link + ',Sun,10').videos[0].id, '123');
  assert.throws(() => parseReport('tiktok', header + '456,' + link + ',Sun,10'), ReportError);
  const reel = parseReport('instagram', 'Post ID,Permalink,Views\n,https://www.instagram.com/reel/abc_2/,8');
  assert.equal(reel.videos[0].id, 'abc_2');
});

test('an optional comparison retains one earlier value per matching post and measurement only', () => {
  const original = saveSnapshot({platform:'tiktok', skipped:0, videos:[
    {id:'01', title:'Old name', views:0,likes:10}, {id:'02',title:'Gone',views:10},
    {id:'03',title:'Private',shares:7},
  ]}, 'csv');
  const current = saveSnapshot({platform:'tiktok',skipped:0,videos:[
    {id:'01',title:'New name',views:52}, {id:'03',title:'Another',likes:2}, {id:'04',title:'New',views:15},
  ]}, 'api', original);
  assert.equal(current.comparison, undefined);
  const saved = compareSnapshot(original, current);
  assert.ok(saved);
  assert.equal(saved.importedAt,original.importedAt);
  assert.deepEqual([...saved.values], [['01',{views:0}]]);
  assert.equal(compareSnapshot(original, {...current,platform:'instagram'}),undefined);
  const second = {...current,comparison:saved};
  const refreshed = saveSnapshot(current,'csv',second);
  assert.equal(refreshed.comparison, undefined);
  assert.equal(compareSnapshot(second,refreshed)?.values.get('01')?.views,52);
});

test('links and comparisons survive switching between a Reel URL and a numeric ID with the same permalink', () => {
  const url = 'https://www.instagram.com/reel/Sea_xyz/?si=private';
  const raw = parseReport('instagram','Permalink,Views\n' + url + ',12');
  const first = setEditLink(saveSnapshot(raw,'paste'),'Sea_xyz','my-cut');
  const updated = parseReport('instagram','Post ID,Permalink,Views\n123,' + url + ',31');
  const numeric = saveSnapshot(updated,'api',first);
  assert.equal(numeric.links.get('123'),'my-cut');
  assert.equal(compareSnapshot(first,numeric)?.values.get('123')?.views,12);
  assert.equal(saveSnapshot(raw,'csv',numeric).links.get('Sea_xyz'),'my-cut');
  assert.doesNotMatch(JSON.stringify(numeric),/private|https:/);
  const conflict = parseReport('instagram','Post ID,Permalink,Views\n999,' + url + ',7');
  assert.equal(saveSnapshot(conflict,'csv',numeric).links.size,0);
  assert.equal(compareSnapshot(numeric,conflict),undefined);
  const swapped = parseReport('instagram','Post ID,Permalink,Views\n123,https://instagram.com/reel/Else/,10');
  assert.equal(saveSnapshot(swapped,'csv',numeric).links.size,0);
  assert.throws(() => parseReport('instagram','Post ID,Permalink,Views\n1,'+url+',2\n2,'+url+',3'),ReportError);
});

test('a numeric Instagram shortcode cannot inherit links from an unrelated media ID', () => {
  const source = parseReport('instagram','Post ID,Views\n123,10');
  const previous = setEditLink(saveSnapshot(source,'csv'),'123','my-cut');
  const next = parseReport('instagram','Permalink,Views\nhttps://instagram.com/reel/123/,50');
  assert.equal(saveSnapshot(next,'csv',previous).links.size,0);
});

test('reject conflicting or duplicate Reel matches before replacing the current report', () => {
  const link = 'https://instagram.com/reel/Cove/';
  assert.throws(() => parseReport('instagram','Post ID,Permalink,Views\n'+link+',https://instagram.com/reel/Snow/,2'),ReportError);
  const initial = parseReport('instagram','Post ID,Permalink,Views\n100,'+link+',1');
  const previous = setEditLink(saveSnapshot(initial,'api'),'100','edit');
  const next = parseReport('instagram','Post ID,Permalink,Views\n100,,2\n,'+link+',3');
  assert.throws(() => saveSnapshot(next,'csv',previous), /Two rows/);
  assert.equal(previous.links.get('100'),'edit');
  for (const reelCode of [link,'','code?token=private']) {
    assert.throws(() => saveSnapshot({...initial,videos:[{...initial.videos[0],reelCode}]},'api'),ReportError);
  }
  assert.throws(() => saveSnapshot({...initial,platform:'tiktok'},'api'),ReportError);
});
