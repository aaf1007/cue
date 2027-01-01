import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {VideoReport,VideoStats} from '../shared/creatorInsights.ts';
import {coachComparison} from '../src/desktop/creatorReports.ts';

const row=(id:string,views?:number,shares?:number):VideoStats=>({id,title:id,views,shares});
function report(...videos:VideoStats[]):VideoReport {
  return {platform:'tiktok',videos,skipped:0};
}

test('compare the selected video with other posts in this report, weighting each post once',()=>{
  const sample=report(row('a',34260,253),row('b',28350,67),row('c',19490,115),
    row('d',12420,32),row('bag',9530,116),row('e',5610,28));
  const result=coachComparison(sample,'bag','shares');
  assert.equal(result.value?.toFixed(1),'12.2');
  assert.equal(result.median?.toFixed(1),'5.0');
  assert.equal(result.count,5);
  assert.equal(result.excluded,0);
  assert.deepEqual(sample.videos.map(video=>video.id),['a','b','c','d','bag','e']);
});

test('missing counts and invalid denominators are excluded, real zeros count, even medians use both middle posts',()=>{
  const input=report(row('me',250,1),row('zero',100,0),row('b',100,1),row('c',50,1),row('d',25,2),
    row('no-views',0,100),row('no-shares',3),row('missing',undefined,3),row('bad',5,NaN));
  const result=coachComparison(input,'me','shares');
  assert.equal(result.median,15);
  assert.equal(result.excluded,4);
  assert.equal(result.count,4);
  for (const id of ['no-views','missing','no-shares','another-report','bad']) {
    const check=coachComparison(input,id,'shares');
    assert.equal(check.value,undefined);
    assert.equal(check.median,undefined);
    assert.ok(check.problem);
  }
});

test('two peers are insufficient. No previous snapshot or off-platform link fills in a gap',()=>{
  const input={...report(row('a',20,1),row('b',30,5),row('c',40,0),row('d',0,10)),
    comparison:{values:new Map([['d',{views:400,shares:50}]])},links:new Map([['d','external']])};
  const check=coachComparison(input,'a','shares');
  assert.equal(check.count,2);
  assert.equal(check.median,undefined);
  assert.match(check.problem ?? '',/three other/);
  assert.equal(coachComparison(input,'a','views').median,30);
});

test('preserve percentages, watch seconds and reach. Never treat plays as people',()=>{
  const posts=[0,1,2,3].map((n)=>({...row(String(n),500),completion:10+n,watchSeconds:n+.5,reach:125+n}));
  const input=report(...posts);
  assert.equal(coachComparison(input,'0','completion').median,12);
  assert.equal(coachComparison(input,'0','watchSeconds').median,2.5);
  assert.equal(coachComparison(input,'0','reach').median,127);
  assert.equal(coachComparison(input,'0','saves').median,undefined);
});
