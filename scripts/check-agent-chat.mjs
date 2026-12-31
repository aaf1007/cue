// node scripts/check-agent-chat.mjs — only the panel, synthetic video data and a disposable Chrome profile.
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {build} from 'esbuild';
import {launch} from './cdp.mjs';

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import './src/theme.css';
  import './src/styles.css';
  import './src/assistant.css';
  import './src/desktop/shell.css';
  import {EditingProvider} from './src/desktop/EditingContext.tsx';
  import {AgentChat} from './src/desktop/AgentChat.tsx';
  import {api} from './src/api.ts';
  import {desktopApi} from './src/desktop/api.ts';
  import {sourceRulesForEdit} from './shared/sourcePrivacy.ts';

  const root = createRoot(document.getElementById('root'));
  const ref = React.createRef();
  const one = {id:'one',projectId:'project',mediaIds:[],brief:'Keep the laugh at the end.',title:'Interview'};
  const two = {...one,id:'two',mediaIds:['media'],brief:'A different story'};
  const clip = {id:'same',src:'raw/take.mp4',in:0,out:4};
  const before = {version:2,width:1080,height:1920,fps:30,clips:[clip],texts:[]};
  const after = {...before,clips:[{...clip,in:0.25}]};
  const rules = sourceRulesForEdit({...before,clips:[{...clip,blur:[{x:0,y:0,w:1,h:1}]}]});
  const model = 'gpt-6-luna';
  const props = {video:one,hidden:false,revision:1,model,allowFrames:false,allowTranscript:false,
    onFind:()=>actions.push('local search'), setRange:range=>render({range}),
    onBusy:()=>{},onModel:model=>render({model}),onEnableSharing:choice=>render({[choice==='frames'?'allowFrames':'allowTranscript']:true}),onManual:()=>actions.push('manual'),
    onMedia:()=>actions.push('media'),onStyles:()=>actions.push('styles'),getEditor:()=>editor};
  const editor = {
    get project() {return props.video.id}, canLeave:()=>true, flush:async()=>{
      if (state.holdSave) await new Promise(resolve=>state.finishSave=resolve);
    },
    current:()=>({edit:state.edit,base:state.hash}),
    assistant:{selection:()=>state.selection, sourceRules:()=>state.localRules,pause:()=>{},
      focus:target=>{actions.push(['focus',target.id]);state.selection=target;render({revision:props.revision+1})}, deselect:()=>{state.selection=null; render({revision:props.revision+1})},
      apply:async (old,edit,selection,signal)=>{
        signal.throwIfAborted(); actions.push(['apply',editor.project,edit.clips[0].in,selection?.id]);
        state.edit=edit; state.hash=edit.clips[0].in?'after':'first'; render({revision:props.revision+1});
      }}
  };
  window.state = {edit:before,hash:'first',selection:{kind:'clip',id:'same'},localRules:[],savedRules:[],rules,
    availability:{Codex:'missing',Claude:'ready'},one,two,before,after,ref,checks:0,players:0};
  window.actions=[]; window.requests=[]; window.revoked=[]; window.sent=[];
  window.render=changes=>{
    Object.assign(props,changes);
    root.render(<div className="cue-desktop" style={{display:'grid',gridTemplate:'1fr / 1fr',padding:12}}>
      <EditingProvider initialSkills={[]}><AgentChat ref={ref} {...props}/></EditingProvider>
    </div>);
  };
  window.changeDefaults = changes => flushSync(()=>render(changes));
  const preview = (id,req)=>({id,model:req.model,effort:req.effort,prompt:'Exact outgoing text — '+req.message+(req.sharing.details?' with selection':''),
    sourceCount:req.sharing.details ? props.video.mediaIds.length : undefined,
    frames:req.reference?.frames?[{reference:true,description:'Style reference at 0.73s',url:document.createElement('canvas').toDataURL('image/jpeg')}]:
      req.sharing.frames?[{description:'Selected frame',url:document.createElement('canvas').toDataURL('image/jpeg')}]:[],
    analysis:req.reference?.kind==='file'?{shots:6,seconds:9,medianSeconds:1.35,looks:['warm','mono'],moves:['pan-up','push-in']}:undefined,
    omitted:req.sharing.transcript?[{kind:'Transcript',reason:'No cached speech for this clip.'}]:[],
    expiresAt:Date.now()+(state.lifetime??60000)});
  Object.assign(desktopApi,{
    media:async id=>[{id:'example',projectId:id,src:'raw/Example.mp4',duration:9},
      {id:'hidden',projectId:id,src:'raw/Masked.mp4',duration:3,protected:true},
      ...(state.imported?[{id:'imported',projectId:id,src:'raw/'+state.imported,duration:9}]:[])],
    importMedia:async(id,file)=>{
      if (file.name==='Unreadable.mp4') throw new Error('Cannot read this video');
      state.imported=file.name;
      return {mediaId:'imported'};
    },
    agents:async()=>{state.checks++;return {...state.availability}},
    prepare:async (req,signal)=>{
      state.prepareSignal=signal;
      const id='prepared-'+requests.push(req);
      if(state.delay) await new Promise(resolve=>state.release=resolve);
      return preview(id,req);
    },
    revoke:async id=>revoked.push(id),
    send:async (id,signal)=>{
      state.sendSignal=signal;
      sent.push(id);
      const req=requests[Number(id.split('-')[1])-1];
      if (state.expired) throw new Error('Sign in to Codex in Terminal');
      const target=state.noTarget?undefined:{kind:'clip',id:'same'};
      if (state.regenerate || state.advice) return new Promise(resolve=>state.reply=()=>resolve({
        type:'studio_reply',role:'Director',text:'Keep the last beat.',regenerate:state.regenerate,
        target:state.advice?target:undefined,recentTurns:state.recentTurns}));
      return new Promise(resolve=>state.reply=()=>resolve({type:'studio_reply',role:'Director',text:'The laugh stays in.', target,
        suggestion:{turn:req.turn,project:req.project,target,title:'Trim the opening',changes:['Remove the first 0.25 s'],automatic:true,
          posters:[{src:'raw/forbidden.jpg',at:0}]}}));
    }
  });
  Object.assign(api,{turn:async()=> {
    if (state.holdTurn) await new Promise(resolve=>state.readTurn=resolve);
    return {before,after};
  },project:async()=>{
    if (state.holdRead) await new Promise(resolve=>state.finishRead=resolve);
    return {edit:state.edit,hash:state.hash,sourceRules:state.savedRules,media:[{src:clip.src,missing:state.missing}]};
  }});
  render();
`;
const player = `
  import React from 'react';
  export function CutPlayer({player,start,edit}) {
    const [frame,setFrame] = React.useState(start);
    React.useImperativeHandle(player,()=>({pause(){},seekTo:setFrame,getCurrentFrame:()=>frame}));
    React.useEffect(()=>{state.players++},[]);
    return <button id="player" onClick={()=>setFrame(37)}>{edit.clips[0].in ? 'Proposed' : 'Current'} {frame}</button>;
  }
`;
const {outputFiles} = await build({
  stdin:{contents:fixture,loader:'tsx',resolveDir:process.cwd()}, bundle:true, write:false, outdir:'test',
  loader:{'.woff2':'dataurl'}, define:{'process.env.NODE_ENV':'"production"'},
  plugins:[{name:'fake-player',setup(build) {
    build.onLoad({filter:/\/DraftStage\.tsx$/},()=>({contents:'export function DraftStage(){ throw Error("This fixture has no playback stage"); }'}));
    build.onLoad({filter:/\/ShotStrip\.tsx$/},()=>({contents:'export function SelectedShot(){ throw Error("This fixture has no editor snapshot"); }'}));
    build.onResolve({filter:/\/CutPlayer\.tsx$/},()=>({path:'fake-player',namespace:'local'}));
    build.onLoad({filter:/.*/,namespace:'local'},()=>({contents:player,loader:'tsx',resolveDir:process.cwd()}));
  }}],
});

const screenshots = process.argv.includes('--screenshots') && await mkdtemp(path.join(tmpdir(), 'cue-agent-chat-'));
const page = await launch({width:510,height:802});
const {evaluate,waitFor,key} = page;
const wait = what => waitFor(what,{timeout:3000});
const text = value => wait('document.body.innerText.includes('+JSON.stringify(value)+')');
const label = name => `document.querySelector('[aria-label="${name}"]')`;
const click = async name => {
  const query = `[...document.querySelectorAll('button')].find(el=>el.checkVisibility() && !el.disabled && (el.ariaLabel===${JSON.stringify(name)} || el.innerText.trim()===${JSON.stringify(name)}))`;
  await wait(`!!(${query})`);
  await evaluate(`(${query}).click()`);
};
const draft = 'document.querySelector("textarea")';
const prepared = () => wait('document.querySelector(".cue-outgoing pre")?.textContent.includes("Exact outgoing text")');
const openContext = async () => {
  await click('Message context');
  await prepared();
  assert.equal(await evaluate('!!document.querySelector("dialog[open]")'),false);
};
const check = async name => {
  await evaluate(label(name)+'.click()');
  await prepared();
};
const importReference = name => evaluate(`{const files=new DataTransfer();files.items.add(new File(['sample'],${JSON.stringify(name)}));
  const field=document.querySelector('.cue-reference input[type="file"]');field.files=files.files;
  field.dispatchEvent(new Event("change",{bubbles:true}));}`);
const shot = async name => {
  if (screenshots) await writeFile(path.join(screenshots,name+'.png'),await page.screenshot());
};
const fits = () => wait(`[...document.querySelectorAll('.cue-chat, .cue-chat [class], dialog[open]')].every(el =>
  !el.checkVisibility() || el.clientWidth===0 || el.scrollWidth<=el.clientWidth+2 || ['hidden','clip'].includes(getComputedStyle(el).overflowX))`);
try {
  // This origin is fulfilled entirely in memory, including its local storage.
  const external = [];
  await page.send('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
  page.on('Fetch.requestPaused',({requestId,request})=>{
    if (!['https://synthetic.invalid/','https://synthetic.invalid/favicon.ico'].includes(request.url)) external.push(request.url);
    void page.send('Fetch.fulfillRequest',{requestId,responseCode:200,body:Buffer.from('<!doctype html><div id="root"></div>').toString('base64'),
      responseHeaders:[{name:'Content-Type',value:'text/html'}]});
  });
  await page.goto('https://synthetic.invalid/');
  for(const file of outputFiles) {
    if(file.path.endsWith('.css')) await evaluate('document.head.appendChild(document.createElement("style")).textContent='+JSON.stringify(file.text)+'; void 0');
    else await evaluate(file.text);
  }
  await text('Check again');
  assert.ok(await evaluate('document.querySelector("aside.cue-chat").getBoundingClientRect().height>700'));
  assert.equal(await evaluate(draft+'.value'),'Keep the laugh at the end.');
  await click('Show tracks');
  await click('Add footage');
  assert.deepEqual(await evaluate('actions.splice(0)'),['manual','media']);
  await shot('setup');
  await evaluate('state.one.mediaIds=["media"]; render({video:state.one,range:{from:3,to:60}})');
  await text('Media · 1');
  await click('Find a moment');
  assert.deepEqual(await evaluate('actions.splice(0)'),['local search']);
  assert.deepEqual(await evaluate('[requests.length,sent.length]'),[0,0]);
  await evaluate('state.availability.Codex="ready";render({allowFrames:true,allowTranscript:true})');
  await click('Check again');
  await wait('state.checks===2 && !document.body.innerText.includes("Check again")');
  await evaluate('state.ref.current.send("A note",{frames:true})');
  await wait(draft+'.value.includes("A note")');
  await evaluate('state.holdSave=true;'+draft+'.focus()');
  await key('Enter');
  await wait('!!state.finishSave');
  await page.type(' continued');
  await evaluate('state.holdSave=false;state.finishSave()');
  await wait('!'+label('Send message')+'.disabled');
  assert.equal(await evaluate(draft+'.value.includes(" continued")'),true);
  assert.equal(await evaluate('!!document.querySelector("dialog[open]")'),false);
  assert.deepEqual(await evaluate('[requests.length,sent.length]'),[0,0]);
  await openContext();
  assert.deepEqual(await evaluate('requests[0].sharing'),{details:true,transcript:false,frames:false,notes:false,history:false});
  assert.deepEqual(await evaluate('requests[0].range'),{from:3,to:60});
  await text('Cue’s message to Codex');
  assert.equal(await evaluate('requests[0].policy'), 'Edit');
  assert.equal(await evaluate('!!' + label('Edit approval')), false);
  await evaluate('document.querySelector(".cue-outgoing summary").click()');
  await text('may add its own instructions');
  await text('with selection');
  await check('Timeline');
  assert.equal(await evaluate('requests.at(-1).sharing.details'),false);
  await check('Still frames');
  await wait('document.images.length===1 && revoked.length===2');
  await shot('preview');
  await evaluate('render({allowFrames:false})');
  await wait('revoked.length===3 && !document.querySelector("dialog[open]") && !document.images.length');
  await evaluate('state.delay=true');
  await click('Message context');
  await wait('!!state.release');
  await click('Reset');
  await evaluate('state.delay=false; state.release()');
  await wait('revoked.length===4');
  assert.deepEqual(await evaluate('sent'),[]);
  await openContext();
  await evaluate('state.selection=null');
  await click('Send message');
  await wait('revoked.length===5');
  assert.deepEqual(await evaluate('sent'),[]);
  await evaluate('state.selection={kind:"clip",id:"same"}');
  await click('Send message');
  // A real click can submit the form if React reuses Stop as the submit button.
  const previewsBeforeStop = await evaluate('requests.length');
  const stop = await wait(`(() => {
    const r = ${label('Stop request')}?.getBoundingClientRect();
    return r && {x:r.x+r.width/2, y:r.y+r.height/2};
  })()`);
  await page.click(stop.x,stop.y);
  await evaluate('state.reply()');
  await wait('revoked.length===6');
  assert.equal(await evaluate('requests.length'),previewsBeforeStop,'Stop reopened a consent preview');
  assert.equal(await evaluate('!!document.querySelector("dialog[open]")'),false);
  assert.ok(await evaluate(draft+'.value.includes("A note")'));
  await evaluate('state.expired=true');
  await click('Send message');
  await text('Check again');
  await text('codex login');
  assert.ok(await evaluate(draft+'.value.includes("A note")'));
  await evaluate('state.expired=false');
  await click('Check again');
  await wait('state.checks===3 && !document.body.innerText.includes("Check again")');
  assert.equal(await evaluate('sent.length'),2);
  await click('Send message');
  await wait('sent.length===3');
  assert.equal(await evaluate('!!document.querySelector("dialog[open],.cue-message-context")'),false);
  // Switching videos remounts the editor. Neither the range nor the selection survives.
  await evaluate('state.selection=null;render({video:state.two,range:undefined})');
  await wait(draft+'.value==="A different story"');
  await click('Model');
  await evaluate('document.querySelector(`[role="menuitemradio"][value="claude-opus-5-5"]`).click()');
  await wait('document.querySelector(".cue-model-trigger").innerText.includes("Opus 5.5")');
  assert.equal(await evaluate('state.sendSignal.aborted || revoked.includes(sent.at(-1))'),false,'sibling cancelled the paid request');
  await evaluate('state.reply()');
  await wait('Object.values(localStorage).some(value=>value.includes("The laugh stays in."))');
  assert.ok(!await evaluate('document.body.innerText.includes("The laugh stays in.")'));
  await evaluate('render({video:state.one})');
  await text('The laugh stays in.');
  assert.deepEqual(await evaluate('actions'),[]);
  assert.equal(await evaluate('document.images.length'),0);
  assert.equal(await evaluate('document.querySelectorAll(".cue-watch").length'),0);
  await click('Restore selection');
  await text('Selected clip');
  await text('0:00.10–0:02.00');
  await text('Watch change');
  assert.deepEqual(await evaluate('actions.splice(0)'),[['focus','same']]);
  assert.equal(await evaluate('sent.length'),3);
  await evaluate('render({model:"gpt-6-luna"})');
  await click('New chat');
  await wait(draft+'.value==="" && !document.body.innerText.includes("The laugh stays in.")');
  await evaluate(draft+'.focus()');
  await page.type('Another question');
  await click('Previous chats');
  await wait('!!document.querySelector("dialog[open]")');
  await evaluate('document.querySelector("dialog[open] button[data-chat]").click()');
  await text('The laugh stays in.');
  await shot('conversation');
  await evaluate('state.holdTurn=true');
  await click('Watch change');
  await wait('!!state.readTurn');
  await evaluate('state.savedRules=state.rules;state.holdTurn=false;state.readTurn();state.readTurn=null');
  await text('protected footage');
  await click('Show tracks');
  assert.deepEqual(await evaluate('actions.splice(0)'),['manual']);
  assert.equal(await evaluate('state.players'),0);
  await evaluate('state.savedRules=[]');
  await click('Watch change');
  await wait('!!document.getElementById("player")');
  await shot('comparison');
  await evaluate('document.getElementById("player").click()');
  await click('Current');
  await text('Current 37');
  await click('Proposed');
  await text('Proposed 37');
  await evaluate('state.localRules=state.rules');
  await click('Apply');
  await text('protected footage');
  assert.deepEqual(await evaluate('actions'),[]);
  await evaluate('state.localRules=[]');
  await click('Watch change');
  await text('Proposed');
  await evaluate('state.localRules=state.rules;render({revision:7})');
  await wait('!document.querySelector("dialog[open]") && !document.getElementById("player")');
  await evaluate('state.localRules=[]');
  await click('Watch change');
  await text('Proposed');
  await evaluate('state.localRules=state.rules;render({})');
  await wait('!document.querySelector("dialog[open]") && !document.getElementById("player")');
  await evaluate('state.localRules=[]');
  await click('Watch change');
  await click('Apply');
  await text('Applied');
  await click('Watch change');
  await click('Undo');
  await text('Undone');
  assert.deepEqual(await evaluate('actions.splice(0)'),[['apply','one',0.25,'same'],['focus','same'],['apply','one',0,'same']]);
  await evaluate('document.documentElement.dataset.theme="dark";render({revision:20})');
  await page.viewport(306,550);
  await wait(label('Find a moment')+'.querySelector("svg").checkVisibility()');
  // Checking only the bar's width misses ellipses on the built-in Skills and mode labels.
  for (const mode of ['Quick draft', 'Direct with me']) {
    await wait('!!'+label('Editing mode · '+mode));
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.cue-direction-bar .direction-trigger > span')]
      .filter(el=>el.clientWidth && el.scrollWidth<=el.clientWidth).map(el=>el.textContent)`),[mode,'Skills · Auto']);
    await click('Editing mode · '+mode);
    await evaluate('document.querySelector(".direction-menu:popover-open button[aria-pressed=false]").click()');
  }
  await wait('!!'+label('Editing mode · Quick draft'));
  await shot('dark');
  await fits();
  const thread = 'document.querySelector(".cue-chat-scroll")';
  const layout = () => evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
  await page.viewport(306,330);
  await wait(`((el) => el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop < 2)(${thread})`);
  await evaluate(thread + '.scrollTop = 0');
  await layout();
  await page.viewport(306,300);
  await layout();
  assert.equal(await evaluate(thread + '.scrollTop'), 0, 'Resizing keeps older messages in view when reading back');
  await page.viewport(306,550);
  await evaluate('state.ref.current.send("Small change")');
  await evaluate(draft+'.focus()');
  await key('Enter');
  assert.equal(await evaluate('!!document.querySelector("dialog[open],.cue-message-context")'),false);
  await wait('sent.length===4');
  await evaluate('state.reply()');
  await wait('actions.length===1');
  assert.deepEqual(await evaluate('actions.splice(0)'),[['apply','one',0.25,'same']]);
  await click('Undo');
  await wait('actions.length===1');
  assert.deepEqual(await evaluate('actions.splice(0)'),[['apply','one',0,'same']]);
  await evaluate('state.ref.current.send("Please trim this clip.")');
  await openContext();
  await check('Transcript');
  await text('No cached speech for this clip.');
  await text('Not included');
  await click('Send message');
  await wait('sent.length===5');
  await evaluate('render({allowTranscript:false})');
  await wait('revoked.includes(sent.at(-1))');
  await evaluate('state.reply()');
  await wait(draft+'.value==="Please trim this clip."');
  await openContext();
  await wait('!'+label('Transcript')+'.disabled && !'+label('Transcript')+'.checked');
  await text('also enables sharing in Settings');
  await check('Transcript');
  assert.equal(await evaluate('requests.at(-1).sharing.transcript'), true);
  await check('Transcript');
  await click('Send message');
  await wait('sent.length===6');
  await evaluate('state.hash="manual-trim"; render({revision:30})');
  await wait('!document.querySelector("dialog[open]")');
  await evaluate('state.reply()');
  await text('The cut or selection changed');
  assert.equal(await evaluate('document.querySelectorAll(".cue-watch:enabled").length'),0);
  assert.deepEqual(await evaluate('actions'),[]);
  await click('Dismiss');
  await evaluate('state.hash="first"; state.holdTurn=true;state.ref.current.send("Another small edit")');
  await click('Send message');
  await wait('sent.length===7');
  await evaluate('state.reply()');
  await wait('!!state.readTurn');
  await evaluate('render({video:state.two})');
  await wait(draft+'.value==="A different story"');
  await evaluate('state.readTurn();render({video:state.one})');
  await text('Watch change');
  assert.deepEqual(await evaluate('actions'),[]);
  await click('Dismiss');
  await evaluate('state.readTurn=null;state.ref.current.send("Cancel this edit")');
  await click('Send message');
  await wait('sent.length===8');
  await evaluate('state.reply()');
  await wait('!!state.readTurn');
  await click('Stop request');
  await evaluate('state.readTurn()');
  await wait('!document.body.innerText.includes("Checking the cut…")');
  assert.deepEqual(await evaluate('actions'),[]);
  assert.equal(await evaluate(draft+'.value'),'Cancel this edit');
  assert.ok(await evaluate('!document.querySelector(".cue-chat-answer:last-of-type .cue-watch")'));
  await evaluate('state.holdTurn=false');
  await click('New chat');
  await evaluate('state.ref.current.send("a".repeat(16000))');
  await wait(draft+'.value.length===16000');
  await fits();
  await openContext();
  await fits();
  await click('Reset');
  await wait(draft+'.value.length===16000 && !document.querySelector("dialog[open]")');
  await evaluate('render({hidden:true})');
  await wait('!document.querySelector("aside.cue-chat").checkVisibility()');
  await evaluate('render({hidden:false})');
  await wait(draft+'.value.length===16000 && '+draft+'.checkVisibility()');
  assert.equal(await evaluate('sent.length'),8);
  await click('New chat');
  await evaluate('state.noTarget=true;state.selection=null;state.ref.current.send("Reorder the shots")');
  await click('Send message');
  await wait('sent.length===9');
  await evaluate('state.reply()');
  await text('Applied');
  await click('Watch change');
  await wait('actions.length===2');
  assert.deepEqual(await evaluate('actions.splice(0)'),[['apply','one',0.25,null],['focus','same']]);
  await click('Undo');
  await text('Undone');
  assert.deepEqual(await evaluate('actions.splice(0)'),[['apply','one',0,'same']]);
  await evaluate('render({allowFrames:true});state.ref.current.send("Check the crop")');
  await openContext();
  await check('Still frames');
  await wait('document.images.length===1');
  await evaluate('state.localRules=state.rules;render({})');
  await wait('!document.images.length && !document.querySelector("dialog[open]") && revoked.includes("prepared-"+requests.length)');
  assert.equal(await evaluate('sent.length'),9);
  // A first cut can use source aliases and durations without a transcript or stills.
  await click('New chat');
  await evaluate('state.localRules=[];state.selection=null;state.edit={...state.before,clips:[]};render({range:undefined,allowTranscript:true,guidance:"Private style instructions",references:[{id:"ref-1",title:"Library / First version"}]})');
  const reference = label('Reference video');
  const cannotSend = label('Send message') + '.disabled';
  const beforeMatch = await evaluate('requests.length');
  await click('Add reference');
  await text('Choose a reference video');
  assert.ok(await evaluate(cannotSend));
  assert.ok(await evaluate(label('Clip list') + '.checked'));
  await wait('!' + reference + '.disabled');
  assert.equal(await evaluate('requests.length'), beforeMatch);
  await importReference('Reference.mp4');
  await wait('requests.at(-1).reference?.id==="imported" && !' + cannotSend);
  await importReference('Unreadable.mp4');
  await text('Cannot read this video');
  assert.equal(await evaluate('requests.length'), beforeMatch + 1);
  assert.ok(await evaluate(cannotSend));
  await click('Reset');
  await click('New chat');
  await evaluate('state.ref.current.send("Make a first cut")');
  await openContext();
  assert.deepEqual(await evaluate('requests.at(-1).sharing'),{details:true,transcript:false,frames:false,notes:false,history:false});
  await shot('first-cut');
  await evaluate('document.querySelector("fieldset .cue-request-more summary").click()');
  await check('Clip list');
  await wait('!requests.at(-1).sharing.details');
  assert.ok(await evaluate(reference + '?.disabled'));
  assert.equal(await evaluate('requests.at(-1).reference'), undefined);
  await check('Clip list');
  await wait('requests.at(-1).sharing.details');
  assert.equal(await evaluate('JSON.stringify(requests.at(-1)).includes("Private style instructions")'),false);
  await evaluate(`{const field=${reference};field.value="ref-1";field.dispatchEvent(new Event("change",{bubbles:true}));}`);
  await wait('requests.at(-1).reference?.id==="ref-1"');
  assert.ok(await evaluate('!JSON.stringify(requests.at(-1)).includes("First version")'));
  await shot('style-reference');
  await wait('!!' + reference + `.querySelector('option[value="file:example"]')`);
  assert.equal(await evaluate(reference + '.textContent.includes("Masked")'), false);
  await importReference('Reference.mp4');
  await wait('requests.at(-1).reference?.id==="imported" && !!document.querySelector(".cue-reference-summary")');
  assert.equal(await evaluate('state.imported'), 'Reference.mp4');
  assert.deepEqual(await evaluate('requests.at(-1).reference'), {kind:'file',id:'imported',frames:false});
  await text('Camera movement · Tilt up, Push in');
  assert.ok(await evaluate('!JSON.stringify(requests.at(-1)).includes("Reference.mp4")'));
  await check('Reference stills');
  await wait('requests.at(-1).reference?.frames && document.images.length===1');
  assert.equal(await evaluate('requests.at(-1).sharing.frames'), false);
  await evaluate('document.querySelector(".cue-reference").scrollIntoView()');
  await fits();
  await shot('finished-reference');
  await evaluate(`{const field=${reference};field.value="file:example";field.dispatchEvent(new Event("change",{bubbles:true}));}`);
  await wait('requests.at(-1).reference?.id==="example" && !requests.at(-1).reference.frames && !document.images.length');
  await check('Clip list');
  await wait('!requests.at(-1).reference');
  assert.ok(await evaluate(reference + '.disabled && !' + reference + '.value'));
  await check('Clip list');
  await wait('requests.at(-1).sharing.details && !requests.at(-1).reference');
  await check('Transcript');
  await check('Notes & style guidance');
  await wait('requests.at(-1).guidance==="Private style instructions"');
  await check('Transcript');
  await wait('!requests.at(-1).guidance && !requests.at(-1).sharing.notes');
  await click('Reset');

  // A settings change invalidates even a delayed local preview.
  await evaluate('state.delay=true;state.release=null');
  await evaluate(draft+'.focus()');
  await key('Enter');
  await wait('!!state.release');
  await evaluate('changeDefaults({model:"claude-opus-5-5"})');
  await wait('state.prepareSignal.aborted');
  await evaluate('state.delay=false;state.release()');
  await wait('revoked.includes("prepared-"+requests.length)');
  assert.equal(await evaluate('sent.length'),9);
  await openContext();
  await text('Cue’s message to Claude Code');
  await click('Send message');
  await wait('sent.length===10');
  await evaluate('render({hidden:true,model:"gpt-6-luna"})');
  await wait('!document.querySelector("aside.cue-chat").checkVisibility()');
  assert.equal(await evaluate('state.sendSignal.aborted'),false);
  await evaluate('state.reply()');
  await wait('JSON.parse(localStorage["cue.chats.one"])[0].turns.length===1');
  await evaluate('render({hidden:false})');
  await text('The laugh stays in.');
  assert.equal(await evaluate('document.querySelector(".cue-chat-byline b").innerText'),'Claude Code');
  await click('Dismiss');
  await click('New chat');
  await click('Make a first cut');
  await wait('sent.length===11');
  await evaluate('render({video:state.two})');
  await wait(draft+'.value==="A different story"');
  await evaluate('render({video:state.one})');
  await click('Stop request');
  assert.ok(await evaluate('state.sendSignal.aborted && revoked.includes(sent.at(-1))'));
  await evaluate('state.reply()');
  await wait(draft+'.value==="Make a first cut"');
  assert.equal(await evaluate('document.querySelectorAll(".cue-chat-answer").length'),0);

  // The server returned the paid answer after the cut changed. Save only the text
  // in its original conversation, even if the user has gone elsewhere.
  await evaluate('state.edit=state.before;state.hash="first";state.noTarget=false;state.selection={kind:"clip",id:"same"};state.regenerate="The saved cut changed while waiting.";render({})');
  await click('Send message');
  await wait('sent.length===12');
  await click('New chat');
  await wait(draft+'.value===""');
  await evaluate('state.hash="trimmed";render({video:state.two})');
  await wait(draft+'.value==="A different story"');
  await evaluate('state.reply()');
  await wait('localStorage["cue.chats.one"].includes("Keep the last beat.")');
  assert.ok(!await evaluate('document.body.innerText.includes("Keep the last beat.")'));
  await evaluate('render({video:state.one})');
  await wait(draft+'.value===""');
  assert.ok(!await evaluate('document.body.innerText.includes("Keep the last beat.")'));
  await click('Previous chats');
  await wait('!!document.querySelector("dialog[open] button[data-chat]")');
  await evaluate('document.querySelector("dialog[open] button[data-chat]").click()');
  await text('The saved cut changed while waiting.');
  await text('Keep the last beat.');
  assert.equal(await evaluate('document.querySelectorAll(".cue-watch").length'),0);
  await evaluate('state.ref.current.send("Save this draft")');
  await wait(draft+'.value==="Save this draft"');
  await click('Ask again');
  await wait(draft+'.value==="Save this draft\\nMake a first cut" && !document.querySelector("dialog[open]")');
  await click('Ask again');
  assert.equal(await evaluate(draft+'.value'),'Save this draft\nMake a first cut');
  assert.equal(await evaluate('sent.length'),12);
  await openContext();
  assert.deepEqual(await evaluate('requests.at(-1).sharing'),{details:true,transcript:false,frames:false,notes:false,history:false});
  await click('Reset');

  // Even if a selection changes before React redraws, old advice cannot focus it.
  await click('New chat');
  await evaluate('state.regenerate=undefined;state.advice=true;state.ref.current.send("Where should I trim?")');
  await click('Send message');
  await wait('sent.length===13');
  await evaluate('state.reply()');
  await text('Show clip');
  await evaluate('state.selection=null');
  await click('Show clip');
  await text('selection changed');
  assert.deepEqual(await evaluate('actions'),[]);
  await evaluate('state.selection={kind:"clip",id:"same"};render({range:{from:2,to:10}})');
  await wait('!document.querySelector(".cue-watch:enabled")');
  await click('Ask again');
  await wait(draft+'.value==="Where should I trim?"');
  assert.equal(await evaluate('sent.length'),13);
  await openContext();
  await evaluate('state.edit=state.after');
  await click('Send message');
  await wait('revoked.includes("prepared-"+requests.length)');
  assert.equal(await evaluate('sent.length'),13);
  await evaluate('state.ref.current.send("x".repeat(16000))');
  await wait(draft+'.value.length>16000 && '+label('Send message')+'.disabled');
  await text('16,000 characters');
  // Keep the selected target, but change one authorization at a time after dispatch.
  await click('New chat');
  await evaluate('state.advice=false;state.edit=state.before;state.hash="first";render({range:undefined})');
  for (const change of [{model:'claude-opus-5-5'}, {range:{from:2,to:12}}]) {
    await evaluate('state.ref.current.send("Trim this clip")');
    await click('Send message');
    await wait('sent.at(-1)==="prepared-"+requests.length');
    await evaluate('changeDefaults('+JSON.stringify(change)+')');
    assert.equal(await evaluate(label('Model')+'.value'),'gpt-6-luna');
    await evaluate('state.reply()');
    await text('Trim the opening');
    assert.deepEqual(await evaluate('actions'),[]);
    await click('Dismiss');
    await click('New chat');
    await evaluate('render({model:"gpt-6-luna",range:undefined})');
  }

  // A delayed restoration cannot replace a freshly selected clip or revive a trimmed cut.
  await evaluate('state.ref.current.send("Change this section");render({range:{from:5,to:40}})');
  await click('Send message');
  await evaluate('state.selection=null;render({revision:40,range:undefined})');
  await wait('!document.querySelector(".cue-chat-target")');
  await evaluate('state.reply()');
  await text('Restore selection');
  await evaluate('state.holdTurn=true;state.readTurn=null');
  await click('Restore selection');
  await wait('!!state.readTurn');
  await evaluate('state.selection={kind:"clip",id:"same"};state.readTurn()');
  await text('Your selection changed');
  assert.deepEqual(await evaluate('actions'),[]);
  await evaluate('state.selection=null;state.readTurn=null;changeDefaults({revision:41})');
  await click('Restore selection');
  await wait('!!state.readTurn');
  await evaluate('state.edit={...state.before,clips:[{...state.before.clips[0],out:3}]};state.holdTurn=false;state.readTurn()');
  await text('The cut changed');
  assert.deepEqual(await evaluate('actions'),[]);
  assert.equal(await evaluate('!!document.querySelector(".cue-chat-target")'),false);
  await evaluate('state.edit=state.before;state.savedRules=state.rules');
  await click('Restore selection');
  await text('protected footage');
  assert.deepEqual(await evaluate('actions'),[]);
  await evaluate('state.savedRules=[]');
  await click('Restore selection');
  await click('Watch change');
  await text('Proposed');
  await evaluate('state.selection=null');
  await click('Apply');
  await text('Your selection changed');
  assert.deepEqual(await evaluate('actions.splice(0)'),[['focus','same']]);
  await click('Restore selection');
  await click('Watch change');
  await text('Proposed');
  await evaluate('changeDefaults({range:{from:6,to:40}})');
  await wait('!document.querySelector("dialog[open]")');
  assert.deepEqual(await evaluate('actions.splice(0)'),[['focus','same']]);
  await click('Restore selection');
  await click('Watch change');
  await click('Apply');
  await text('Applied');
  assert.deepEqual(await evaluate('actions.splice(0)'),[['focus','same'],['apply','one',0.25,'same']]);

  // Add another shot at the front. Watching follows the original shot, never a previous frame number.
  await evaluate(`state.other={...state.before.clips[0],id:'new'};
    state.selection={kind:'clip',id:'new'};state.edit={...state.after,clips:[state.other,...state.after.clips]};
    state.hash='reordered';render({revision:41,range:undefined})`);
  await wait('!document.body.innerText.includes("Undo")');
  await evaluate('state.savedRules=state.rules');
  await click('Watch change');
  await text('protected footage');
  await evaluate('state.savedRules=[];state.missing=true');
  await click('Watch change');
  await text('Relink');
  assert.deepEqual(await evaluate('actions'),[]);
  await evaluate('state.missing=false;state.holdRead=true');
  await click('Watch change');
  await wait('!!state.finishRead');
  await evaluate(draft+'.focus()');
  await page.type('Make the stroke orange');
  assert.equal(await evaluate(draft+'.value'), 'Make the stroke orange', 'Typing while Watch checks the cut was lost');
  assert.equal(await evaluate(label('Send message')+'.disabled'), true);
  await evaluate('state.holdRead=false;state.finishRead()');
  await wait('actions.length===1');
  assert.equal(await evaluate(draft+'.value'), 'Make the stroke orange');
  assert.deepEqual(await evaluate('actions.splice(0)'),[['focus','same']]);
  assert.equal(await evaluate('document.body.innerText.includes("Undo")'),false);
  await evaluate('state.edit={...state.before,clips:[state.other]};state.selection=null;state.hash="removed";render({revision:42})');
  await wait('!document.querySelector(".cue-watch")');
  await text('Ask again');
  assert.deepEqual(await evaluate('actions'),[]);

  await click('New chat');
  await evaluate('state.ref.current.send("Share one frame");render({allowFrames:true})');
  await openContext();
  await check('Still frames');
  await click('Send message');
  await evaluate('render({video:state.two,allowFrames:false})');
  await wait('state.sendSignal.aborted && revoked.includes(sent.at(-1))');
  await evaluate('state.reply();render({video:state.one})');
  await wait(draft+'.value==="Share one frame"');
  // A saved advice-only conversation can make the requested cut with no retyping.
  const original = 'Can u make me a diml video';
  const beforeRetry = await evaluate('sent.length');
  await evaluate(`state.edit={...state.before,clips:[]};state.selection=null;
    localStorage["cue.chats.old"]=JSON.stringify([{id:"old-chat",draft:"",turns:[
      {project:"old",conversation:"old-chat",turn:"previous",base:"first",model:"gpt-6-luna",date:Date.now(),
        message:${JSON.stringify(original)},policy:"Ask",answer:"Try using shorter clips.\\n- **Hook** first\\n- Then a title <img src=x>"}
    ]}]);render({video:{...state.two,id:"old"},range:undefined})`);
  await wait('document.querySelector(".cue-answer-text li strong")?.innerText==="Hook"');
  assert.deepEqual(await evaluate('[document.querySelectorAll(".cue-answer-text li").length,document.images.length]'), [2,0]);
  await shot('recover');
  await click('Make this cut');
  await wait('sent.length==='+String(beforeRetry+1));
  assert.equal(await evaluate('!!document.querySelector("dialog[open],.cue-message-context")'),false);
  assert.deepEqual(await evaluate('((r)=>[r.project,r.message,r.policy,r.sharing.details,r.sharing.frames,r.history.length])(requests.at(-1))'),
    ['old',original,'Edit',true,false,0]);
  assert.equal(await evaluate('sent.length'),beforeRetry+1);
  await click('Stop request');
  await wait(draft+'.value==='+JSON.stringify(original));
  // Local analysis is cancellable. A late preview must never reach the provider.
  await evaluate('state.delay=true;state.release=null;'+draft+'.focus()');
  await key('Enter');
  await wait('!!state.release');
  await click('Stop request');
  await evaluate('state.delay=false;state.release()');
  await wait('revoked.includes("prepared-"+requests.length)');
  assert.equal(await evaluate('sent.length'),beforeRetry+1);
  assert.equal(await evaluate(draft+'.value'),original);

  // The composer is available during preparation and while the reply is in flight.
  await evaluate('state.delay=true;state.release=null;state.reply=null;state.regenerate=undefined;state.noTarget=true;state.advice=true;state.recentTurns=1');
  await click('Send message');
  await wait('!!state.release && !!'+label('Stop request')+' && !'+draft+'.value');
  await evaluate(draft+'.focus()');
  await page.type('Keep the first beat.');
  assert.equal(await evaluate(draft+'.value'),'Keep the first beat.');
  await evaluate('state.delay=false;state.release()');
  await wait('!!state.reply');
  assert.equal(await evaluate('requests.at(-1).message'),original);
  await key('Enter',8);
  await page.type('Shorten the ending.');
  await key('Enter');
  await shot('follow-up');
  await evaluate('state.reply()');
  await wait('!!'+label('Send message'));
  const followUp = 'Keep the first beat.\nShorten the ending.';
  assert.equal(await evaluate(draft+'.value'),followUp);
  assert.equal(await evaluate('sent.length'),beforeRetry+2);
  await openContext();
  assert.equal(await evaluate(label('Recent chat')+'.checked'),true);
  await check('Recent chat');
  assert.deepEqual(await evaluate('requests.at(-1).history'),[]);
  await click('Message context');
  assert.equal(await evaluate(label('Message context')+'.ariaExpanded'),'false');
  await openContext();
  assert.equal(await evaluate(label('Recent chat')+'.checked'),false);
  await check('Recent chat');
  await check('Still frames');
  assert.deepEqual(await evaluate('requests.at(-1).history'),[]);
  await click('Reset');
  await evaluate('state.reply=null;'+draft+'.focus()');
  await key('Enter');
  await wait('!!state.reply');
  assert.equal(await evaluate('requests.at(-1).message'),followUp);
  assert.deepEqual(await evaluate('requests.at(-1).history'),[
    {role:'user',text:original},{role:'assistant',text:'Keep the last beat.'},
  ]);
  await page.type('Use a softer transition');
  await click('Stop request');
  await wait(draft+'.value==="Use a softer transition"');
  assert.equal(await evaluate('sent.length'),beforeRetry+3);
  await fits();
  await evaluate('state.reply=null;render({video:{...state.two,id:"empty",mediaIds:[],brief:"Make a first cut"}})');
  await wait(draft+'.value==="Make a first cut"');
  await click('Send message');
  await text('Add a recording to make this cut');
  assert.equal(await evaluate('sent.length'),beforeRetry+3);
  await click('New chat');
  await evaluate(draft+'.focus()');
  await page.type('How long should a vlog be?');
  await key('Enter');
  await wait('!!state.reply');
  assert.equal(await evaluate('sent.length'),beforeRetry+4);
  await evaluate('state.reply()');
  await text('Keep the last beat.');
  await evaluate(draft+'.focus()');
  await page.type('Could it fit in thirty seconds?');
  await openContext();
  await evaluate('state.delay=true;state.release=null;state.reply=null;'+label('Recent chat')+'.click()');
  await wait('!!state.release');
  const pendingPreview = await evaluate('requests.length');
  await evaluate(draft+'.focus()');
  await key('Escape');
  assert.equal(await evaluate(label('Message context')+'.ariaExpanded'),'false');
  await key('Enter');
  await wait('!!'+label('Stop request'));
  assert.equal(await evaluate('sent.length'),beforeRetry+4);
  await evaluate('state.delay=false;state.release()');
  await wait('!!state.reply');
  assert.equal(await evaluate('requests.length'),pendingPreview);
  assert.equal(await evaluate('sent.at(-1)'),'prepared-'+pendingPreview);
  assert.deepEqual(await evaluate('requests.at(-1).history'),[]);
  await evaluate('state.reply()');
  await wait('!!'+label('Send message'));
  // A stale preview in a collapsed panel must neither disable Send nor reuse
  // an expired token, and refreshing it must preserve the sharing choices.
  await evaluate('state.lifetime=500;state.reply=null;'+draft+'.focus()');
  await page.type('What about a shorter intro?');
  await openContext();
  await check('Recent chat');
  const expiredToken = await evaluate('requests.length');
  await click('Message context');
  await wait('revoked.includes("prepared-"+'+expiredToken+')');
  assert.equal(await evaluate('sent.length'),beforeRetry+5);
  await evaluate('state.lifetime=60000');
  await click('Send message');
  await wait('!!state.reply');
  assert.deepEqual(await evaluate('[sent.length,sent.at(-1),requests.at(-1).history]'),
    [beforeRetry+6,'prepared-'+(expiredToken+1),[]]);
  await evaluate('state.reply()');
  await wait('!!'+label('Send message'));
  assert.deepEqual(external,[]);
  assert.deepEqual(page.errors,[]);
  console.log('Desktop agent chat passed.', screenshots || '');
} catch(error) {
  console.error(await evaluate('document.body.innerText'),page.errors);
  console.error(await evaluate(`[...document.querySelectorAll('.cue-chat, .cue-chat [class]')].filter(el=>el.checkVisibility() && el.scrollWidth>el.clientWidth+2).map(el=>[el.className,el.clientWidth,el.scrollWidth])`));
  if(screenshots) console.error(screenshots);
  throw error;
} finally { await page.close(); }
