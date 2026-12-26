// Check navigation while an actual desktop creation request is still awaiting its response.
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {makeCueRoot, startCue} from './desktop-test.mjs';

const root = await makeCueRoot();
const page = await startCue({root, staged:process.argv.includes('--staged')}).catch(async error => {
  await rm(root, {recursive:true, force:true});
  throw error;
});
const {evaluate, waitFor, press} = page;
const view = name => 'document.querySelector(".cue-desktop")?.dataset.view === ' + JSON.stringify(name);
const project = title => '[aria-label="Choose project, ' + title + '"]';
const visible = selector => 'document.querySelector(' + JSON.stringify(selector) + ')?.offsetWidth > 0';
const nav = index => '.cue-nav-list > button:nth-child(' + index + ')';
const failures = [];
async function test(label, check) {
  try {
    await check();
    console.log('ok   ', label);
  } catch (error) {
    failures.push(error);
    console.error('FAIL ', label, error.message);
    await page.send('Page.reload');
    await waitFor(visible('.cue-recent [aria-label^="Earlier"]'));
  }
}

async function setup() {
  await page.viewport(1440,855);
  await waitFor(view('new'));
  await evaluate(`(async () => {
    const create = async (path, input) => {
      const response = await fetch('/api/desktop/' + path, {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(input)
      });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    };
    const {id} = await create('projects', {title:'Lake'});
    await create('projects', {title:'Hill'});
    await create('videos', {projectId:id, title:'Earlier', mediaIds:[]});
  })()`);
  await page.send('Page.reload');
  await waitFor(visible('.cue-recent [aria-label^="Earlier"]'));
}

async function createWhile(goElsewhere, checkDestination, title) {
  await press(nav(1));
  await press('[aria-label="Video title"]');
  await page.key('a',4,['selectAll']);
  await page.type(title);
  // Only delay the response, so the real new video is already on disk when we navigate.
  await evaluate(`(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (args[0] === '/api/desktop/videos' && args[1]?.method === 'POST') {
        window.fetch = original;
        if (!response.ok) throw new Error(await response.text());
        await new Promise(resume => window.resumeCreate = resume);
      }
      return response;
    };
  })()`);
  await press('.nv-create');
  await waitFor('typeof window.resumeCreate === "function"');
  await goElsewhere();
  await evaluate('window.resumeCreate(); delete window.resumeCreate');
  await waitFor(visible('.cue-recent [aria-label^="' + title + '"]'));
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  await checkDestination();
}

async function newInLake() {
  if (!await evaluate(visible('[aria-label="New video in Lake"]'))) await press('.cue-folder [aria-label="Lake"]');
  await press('[aria-label="New video in Lake"]');
}

async function chooseStyle(value) {
  await evaluate(`(() => {
    const choice = document.querySelector('[aria-label="Style"]');
    choice.value = ${JSON.stringify(value)};
    choice.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
}

try {
  await setup();
  await test('Choosing the same style again overrides a manual No style selection', async () => {
    for (let i = 0; i < 2; i++) {
      await press(nav(3));
      await press('[aria-label="Customize Serif"]');
      await press('.style-bar .cue-primary');
      await waitFor(view('new'));
      assert.equal(await evaluate(`document.querySelector('[aria-label="Style"]').value`), 'serif');
      await chooseStyle('');
    }
  });
  await test('A late response leaves the current video open', async () => {
    await createWhile(async () => {
      await press('.cue-recent [aria-label^="Earlier"]');
      await waitFor(view('agent') + ' && !!window.__studio?.edit');
    }, async () => {
      assert.equal(await evaluate('document.querySelector(".cue-path strong")?.textContent'), 'Earlier');
    }, 'Still copying');
  });
  await test('A new project choice survives a previous creation completing', async () => {
    await createWhile(newInLake, async () => {
      assert.ok(await evaluate(view('new') + ' && ' + visible(project('Lake'))));
      assert.ok(await evaluate('!document.querySelector(".nv-create").disabled'));
    }, 'Long import');
  });
  await test('Repeated New video here replaces a manually chosen project and keeps the brief', async () => {
    await newInLake();
    await press('[aria-label="Describe your video"]');
    await page.type('Hold this thought');
    await press(project('Lake'));
    await waitFor(visible('dialog .nv-row'));
    await evaluate('[...document.querySelectorAll(".nv-row")].find(row=>row.innerText.includes("Hill")).click()');
    await waitFor(visible(project('Hill')));
    await newInLake();
    assert.ok(await evaluate(visible(project('Lake'))));
    assert.equal(await evaluate(`document.querySelector('[aria-label="Describe your video"]').value`), 'Hold this thought');
  });
  await test('Settings, keyboard and sidebar navigation respect unsaved style edits', async () => {
    await press(nav(3));
    await press('[aria-label="New style"]');
    for (const action of [() => press('.cue-nav-footer .cue-nav-link'), () => page.key('n',4), () => press(nav(2))]) {
      await action();
      await waitFor(visible('dialog.style-menu[open]'), {timeout:1800});
      await press('dialog.style-menu button:first-of-type');
      assert.ok(await evaluate(view('styles')));
    }
    await press(nav(2));
    await press('dialog.style-menu[open] button:last-of-type');
    await waitFor(view('library'));
  });
  await test('Project rename, explicit No style and inheriting the app style stay distinct', async () => {
    for (const value of [undefined, '', '@default']) {
      await waitFor('!!document.querySelector(\'[aria-label="Rename project Lake"]\')');
      await evaluate('document.querySelector(\'[aria-label="Rename project Lake"]\').click()');
      await waitFor(visible('.cue-modal select'));
      if (value !== undefined) await evaluate(`(() => {
        const choice = document.querySelector('.cue-modal select');
        choice.value = ${JSON.stringify(value)};
        choice.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await press('.cue-modal .cue-primary');
      await waitFor('!document.querySelector(".cue-modal")');
      const projects = await evaluate('fetch("/api/desktop/library").then(r=>r.json()).then(l=>l.projects)');
      assert.equal(projects.find(p=>p.title==='Lake').defaultStyleId, value === '' ? null : undefined);
    }
  });
  await test('Repeated Escape keeps a pending media update open', async () => {
    await press('.cue-recent [aria-label^="Earlier"]');
    await waitFor(view('agent') + ' && !!window.__studio?.edit');
    await press('[aria-label="Add media"]');
    await waitFor(visible('dialog.cue-media-dialog'));
    await evaluate(`(() => {
      const original = window.fetch;
      window.fetch = async (...args) => {
        if (args[1]?.method === 'PATCH' && args[0].startsWith('/api/desktop/videos/')) {
          window.fetch = original;
          await new Promise(release => window.finishMedia = release);
        }
        return original(...args);
      };
    })()`);
    await press('.cue-media-dialog .cue-primary');
    await waitFor('!!window.finishMedia');
    // Chromium can leave focus on the document after disabling the button
    // that started the save. No keydown reaches the dialog in that state.
    await evaluate('document.activeElement.blur()');
    await page.key('Escape');
    await page.key('Escape');
    const waiting = await evaluate(visible('dialog.cue-media-dialog[open]'));
    await evaluate('window.finishMedia(); delete window.finishMedia');
    await waitFor('!document.querySelector("dialog.cue-media-dialog")');
    assert.ok(waiting, 'The media dialog disappeared mid-save');
  });
  assert.deepEqual(page.errors, []);
  if (failures.length) throw new AggregateError(failures, 'Desktop creation failed');
} finally {
  await page.close();
  await rm(root, {recursive:true, force:true, maxRetries:4});
}
