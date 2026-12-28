import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {build} from 'esbuild';

const {launch, CHROME} = createRequire(import.meta.url)('./cdp.mjs');

test('gradient pixels match between preview and composition, with isolated masks and stable seeking', {
  skip: !existsSync(CHROME) && 'Set STUDIO_CHROME for the SVG paint fixture',
}, async () => {
  const fixture = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {SceneFrame} from './remotion/Scene.tsx';
    const root = createRoot(document.body);
    document.body.style.cssText = 'margin:0;display:flex';
    const scene = gradient => ({
      version:1,id:'same',name:'Same',width:100,height:100,frames:31,from:0,background:'#000',
      layers:[{id:'a:b.c',type:'rect',x:50,y:50,width:100,height:100,fill:'#0f0',gradient,
        mask:'M-50 -50 L50 -50 L50 50 L-50 50 Z',keys:[{at:0,opacity:1},{at:1,opacity:0}]}]
    });
    const linear = {type:'linear',colors:['#f00','#00f']};
    const paints = [linear,linear,{...linear,angle:90},{type:'radial',colors:['#fff','#fff0']}];
    window.seek = frame => flushSync(() => root.render(paints.map((paint,index) =>
      <div key={index} style={{width:100,height:100}}>
        <SceneFrame scene={scene(paint)} frame={frame} urls={{}} composition={index===1}/>
      </div>)));
    window.seek(0);
  `;
  const result = await build({
    stdin: {contents:fixture,resolveDir:process.cwd(),loader:'tsx'},
    bundle:true,write:false,jsx:'automatic',
    plugins:[{name:'no-fonts',setup(builder) {
      builder.onLoad({filter:/\/remotion\/fonts\.ts$/},()=>({contents:'export const bundledFont = () => null'}));
    }}],
  });
  const page = await launch();
  const screenshot = async () => {
    await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
    return page.screenshot({x:0,y:0,width:400,height:100});
  };
  try {
    await page.evaluate(result.outputFiles[0].text);
    const ids:string[] = await page.evaluate('[...document.querySelectorAll("defs [id]")].map(el=>el.id)');
    assert.equal(ids.length,8);
    assert.equal(new Set(ids).size,8);
    const start = await screenshot();
    const pixels = await page.evaluate(`(async()=>{
      const png = Uint8Array.from(atob('${start.toString('base64')}'), c => c.charCodeAt(0));
      const canvas = document.createElement('canvas');
      canvas.width=400;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(await createImageBitmap(new Blob([png],{type:'image/png'})),0,0);
      const pixel = (x,y) => [...ctx.getImageData(x,y,1,1).data].slice(0,3);
      return [[4,50],[95,50],[104,50],[195,50],[250,4],[250,95],[350,50],[350,0]].map(p=>pixel(...p));
    })()`);
    const [left,right,copyLeft,copyRight,top,bottom,center,edge] = pixels;
    assert.deepEqual([left,right],[copyLeft,copyRight]);
    assert.ok(left[0]>225 && left[2]<30 && right[2]>225 && right[0]<30);
    assert.ok(top[0]>225 && bottom[2]>225);
    assert.ok(center[0]>240 && edge[0]<15);
    await page.evaluate('seek(30)');
    assert.ok(!(await screenshot()).equals(start));
    await page.evaluate('seek(0)');
    assert.ok((await screenshot()).equals(start),'A seek back to frame zero changed the rendered gradient');
    assert.deepEqual(page.errors,[]);
  } finally {
    await page.close();
  }
});
