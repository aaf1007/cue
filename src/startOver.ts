// Back and Forward can show a page just as it was left, with the cut and the board it had in memory then. By now a
// later page in this tab may have saved those changes, given them up or gone on from them. So the page starts over: it
// loads what is on disk and offers what this tab kept (reloadRecovery.ts, ideaRecovery.ts). Until that load, nothing
// the old page still holds is saved, kept or asked about.
let over = false;
export const startingOver = (): boolean => over;

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function reload(): Promise<void> {
  const root = document.getElementById('root');
  if (root) root.inert = true;
  const cover = document.body.appendChild(document.createElement('div'));
  cover.className = 'starting-over';
  cover.setAttribute('role', 'status');
  const answered = async (): Promise<void> => {
    for (let tries = 0; ; tries++) {
      if (await fetch('/api/chat/stub', {cache: 'no-store'}).then((r) => r.ok, () => false)) return;
      if (tries) cover.textContent = 'Studio isn’t answering. This page opens again when it does.';
      await wait(1000); // a reload now would leave the browser's own error page here
    }
  };
  // The page being left may keep its changes only after this one shows.
  await Promise.all([answered(), wait(300)]);
  location.reload();
}

// Added as this module loads, which is before the editor and the board (they import it) add theirs: a window's
// listeners run in the order they were added.
if (typeof window !== 'undefined') {
  window.addEventListener('pageshow', (ev) => {
    if (!ev.persisted) return;
    over = true;
    void reload();
  });
  for (const type of ['beforeunload', 'pagehide']) {
    window.addEventListener(type, (ev) => {
      if (over) ev.stopImmediatePropagation();
    });
  }
}
