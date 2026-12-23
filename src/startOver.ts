// Back and Forward can show a page just as it was left, with the cut and the board it had in memory then. By now a
// later page in this tab may have saved those changes, given them up or gone on from them. So the page starts over: it
// loads what is on disk and offers what this tab kept (reloadRecovery.ts, ideaRecovery.ts). Until that load, nothing
// the old page still holds is saved, kept or asked about.
// The exception: changes this tab had no room or permission to keep are only in the page itself, so it stays as it is.
let over = false;
let unkept = false;
export const startingOver = (): boolean => over;
export const couldNotKeep = (): void => {
  unkept = true;
};

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function reload(): Promise<void> {
  const root = document.getElementById('root');
  if (root) root.style.visibility = 'hidden'; // an open dialog too, which would show over the cover and still work
  const cover = document.body.appendChild(document.createElement('div'));
  cover.className = 'starting-over';
  cover.setAttribute('role', 'status');
  const answered = async (): Promise<void> => {
    while (!await fetch('/api/chat/stub', {cache: 'no-store', signal: AbortSignal.timeout(3000)}).then((r) => r.ok, () => false)) {
      cover.textContent = 'Studio isn’t answering. This page opens again when it does.';
      await wait(1000); // a reload now would leave the browser's own error page here
    }
  };
  // The page being left may keep its changes only after this one shows.
  await Promise.all([answered(), wait(300)]);
  location.reload();
  await wait(5000);
  cover.textContent = 'Reload this page to go on.'; // the load was stopped
}

// Added as this module loads, which is before the editor and the board (they import it) add theirs: a window's
// listeners run in the order they were added.
if (typeof window !== 'undefined') {
  window.addEventListener('pageshow', (ev) => {
    if (!ev.persisted || unkept) return;
    over = true;
    void reload();
  });
  for (const type of ['beforeunload', 'pagehide', 'keydown']) {
    window.addEventListener(type, (ev) => {
      if (over) ev.stopImmediatePropagation();
      else if (type === 'pagehide') unkept = false; // what the page keeps as it goes tells
    }, true);
  }
}

// Runs `goOn` when Back returns to a page that stays as it is. Returns how to stop listening.
export function onStay(goOn: () => void): () => void {
  const onShow = (ev: PageTransitionEvent): void => {
    if (ev.persisted && !over) goOn();
  };
  window.addEventListener('pageshow', onShow);
  return () => window.removeEventListener('pageshow', onShow);
}
