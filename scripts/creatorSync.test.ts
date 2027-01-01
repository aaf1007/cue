import assert from 'node:assert/strict';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {test} from 'node:test';
import express from 'express';
import {fetchCreatorReport, registerCreatorSync} from '../server/creatorSync.ts';
import {ReportError} from '../shared/creatorInsights.ts';

const accessToken = 'test-fixture-only';
const signal = new AbortController().signal;
const video = {id:'7462382439852231876', title:'After dark', view_count:324, like_count:9,
  comment_count:0, share_count:3, create_time:1735689600, extra:'private'};

test('the desktop route responds without caching credentials or raw platform data', async t => {
  const app = express();
  app.use(express.json());
  registerCreatorSync(app);
  const server = app.listen(0,'127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server,'listening');
  const send = globalThis.fetch;
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/desktop/insights';
  const post = (platform: string) => send(url, {method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({platform, accessToken})});
  const remote = t.mock.method(globalThis,'fetch', async () => Response.json({data:{videos:[video]}}));
  assert.equal((await post('youtube')).status,400);
  assert.equal(remote.mock.callCount(),0);
  const reply = await post('tiktok');
  assert.equal(reply.status,200);
  assert.equal(reply.headers.get('Cache-Control'),'no-store');
  const text = await reply.text();
  assert.doesNotMatch(text,/test-fixture|private/);
  assert.equal(JSON.parse(text).videos[0].views,324);
});

test('a provider that repeats a full page never triggers more reads after 20 distinct videos', async t => {
  const videos = Array.from({length:20}, (_,i) => ({...video,id:String(i+1)}));
  const remote = t.mock.method(globalThis,'fetch', async () => Response.json({data:{videos,has_more:true,cursor:100}}));
  assert.equal((await fetchCreatorReport({platform:'tiktok',accessToken},signal)).videos.length,20);
  assert.equal(remote.mock.callCount(),1);
});

test('TikTok reads only the authenticated video list and follows a short page without repeating a post', async t => {
  const cursors: number[] = [];
  t.mock.method(globalThis,'fetch',async (input:URL, request:RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin+url.pathname,'https://open.tiktokapis.com/v2/video/list/');
    assert.equal(url.href.includes(accessToken),false);
    assert.equal(request.method,'POST');
    assert.equal(request.redirect,'error');
    assert.equal(new Headers(request.headers).get('Authorization'),'Bearer '+accessToken);
    const {cursor,max_count} = JSON.parse(String(request.body));
    assert.ok(max_count <= 20);
    cursors.push(cursor);
    const videos = cursor ? [video, {...video,id:'23',title:'Next'}] : [video];
    return Response.json({data:{videos, cursor:123456, has_more:!cursor},error:{code:'ok'}});
  });
  const report = await fetchCreatorReport({platform:'tiktok', accessToken},signal);
  assert.deepEqual(cursors,[undefined,123456]);
  assert.equal(report.videos.length,2);
  assert.deepEqual(report.videos[0],{id:video.id,title:video.title,published:'2025-01-01',views:324,likes:9,comments:0,shares:3});
  assert.doesNotMatch(JSON.stringify(report),/private|test-fixture/);
});

test('Instagram uses the authorized account, reads Reel metrics, and never follows the returned next URL', async t => {
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input:URL, request:RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin,'https://graph.instagram.com');
    assert.equal(url.href.includes(accessToken),false);
    assert.equal(request.redirect,'error');
    assert.equal(new Headers(request.headers).get('Authorization'),'Bearer '+accessToken);
    const path = url.pathname.replace(/^\/v\d+\.0\//, '');
    paths.push(path);
    if (path === 'me') return Response.json({user_id:'12345',username:'sample'});
    if (path === '12345/media' && !url.searchParams.has('after')) {
      return Response.json({data:[{id:'11', media_type:'IMAGE'}],
        paging:{next:'https://other.invalid/?access_token=leak', cursors:{after:'page2'}}});
    }
    if (path === '12345/media') {
      assert.equal(url.searchParams.get('after'),'page2');
      return Response.json({data:[{id:'987',media_type:'VIDEO',timestamp:'2026-12-03T10:15:00+0000',
        permalink:'https://www.instagram.com/reel/SURF_01/'}]});
    }
    assert.equal(path,'987/insights');
    assert.ok(url.searchParams.get('metric')?.includes('views'));
    return Response.json({data:[{name:'views',values:[{value:500}]},{name:'reach',total_value:{value:17}},
      {name:'shares',values:[]},{name:'saved',values:[{value:0}]}]});
  });
  const report = await fetchCreatorReport({platform:'instagram', accessToken},signal);
  assert.deepEqual(paths,['me','12345/media','12345/media','987/insights']);
  assert.equal(report.videos[0].reelCode,'SURF_01');
  assert.equal(report.videos.length,1);
  assert.equal(report.videos[0].views,500);
  assert.equal(report.videos[0].reach,17);
  assert.equal(report.videos[0].saves,0);
  assert.equal(report.videos[0].shares,undefined);
  assert.doesNotMatch(JSON.stringify(report),/test-fixture|access_token/);
});

for (const [name, reply] of [
  ['revoked access',() => Response.json({error:{message:accessToken}}, {status:401})],
  ['throttle',() => new Response(accessToken,{status:429})],
  ['remote error',() => Response.json({error:{code:'denied',message:accessToken}})],
  ['embedded error',() => Response.json({error:{code:'bad'},data:{videos:[video]}})],
  ['invalid JSON',() => new Response(accessToken)],
  ['oversized reply',() => new Response('x'.repeat(600_000))],
  ['bad post',() => Response.json({data:{videos:[{...video,id:721384791283479134}]}})],
  ['network failure',() => { throw Error(accessToken); }],
] as const) test('API errors stay private · '+name, async t => {
  t.mock.method(globalThis,'fetch',reply);
  await assert.rejects(fetchCreatorReport({platform:'tiktok',accessToken},signal), error =>
    error instanceof ReportError && !error.message.includes(accessToken));
});

test('credentials only travel to selected providers and cancellation prevents the next page', async t => {
  const abort = new AbortController();
  const requests = t.mock.method(globalThis, 'fetch', async () => {
    abort.abort();
    return Response.json({data:{videos:[video],has_more:true,cursor:123}});
  });
  for (const input of [{platform:'unknown',accessToken}, {platform:'tiktok',accessToken,url:'https://elsewhere.invalid'},
    {platform:'instagram',accessToken:' '}, {platform:'tiktok',accessToken:'token\nother'}]) {
    await assert.rejects(fetchCreatorReport(input, signal), ReportError);
  }
  assert.equal(requests.mock.callCount(), 0);
  await assert.rejects(fetchCreatorReport({platform:'tiktok',accessToken},abort.signal));
  assert.equal(requests.mock.callCount(), 1);
});
