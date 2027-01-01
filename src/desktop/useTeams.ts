import {useEffect, useState, useSyncExternalStore} from 'react';
import type {TeamReply} from '../../shared/team.ts';
import {req} from '../api.ts';
import {desktopApi} from './api.ts';
import {TeamRunner} from './teamRunner.ts';
import {TeamStore,teamKey} from './teamStore.ts';
import type {Assignment} from './teamPlan.ts';

export function useTeams(ready:boolean,refresh:()=>Promise<void>,onError:(message:string)=>void) {
  const [book]=useState(()=>new TeamStore());
  const [runner]=useState(()=>new TeamRunner(book,{
    accounts:desktopApi.agents,
    ask:(input,signal)=>req<TeamReply>('POST','/api/desktop/teams/reply',input,{},{signal}),
    async create(id,draft) {
      await req('POST','/api/desktop/team-drafts',{id,draft});
      await refresh();
    },
  }));
  const [drafts]=useState(()=>new Map<string,Assignment>());
  const [selected,select]=useState('');
  const {teams,paused}=useSyncExternalStore(book.subscribe,book.snapshot);
  const activity=useSyncExternalStore(runner.subscribe,runner.snapshot);
  const enabled=ready && !paused && !book.full && teams.some(team=>team.routine);
  useEffect(()=>{
    for (const id of drafts.keys()) if (!teams.some(room=>room.id===id)) drafts.delete(id);
  },[teams,drafts]);
  useEffect(()=>{
    const stop=()=>runner.stop();
    const stale=(event:StorageEvent)=>{
      if (event.key===teamKey || event.key===null) stop();
    };
    window.addEventListener('pagehide',stop);
    window.addEventListener('storage',stale);
    return ()=>{
      window.removeEventListener('pagehide',stop);
      window.removeEventListener('storage',stale);
      stop();
    };
  },[runner]);
  useEffect(()=>{
    if (!enabled) return;
    let blocked=false;
    const check=()=>{
      if (blocked) return;
      void runner.tick(Date.now()).catch(error=>{
        blocked=true;
        onError(error instanceof Error?error.message:'Reopen Cue to check the team schedule.');
      });
    };
    const timer=window.setInterval(check,15000);
    window.addEventListener('focus',check);
    document.addEventListener('visibilitychange',check);
    check();
    return ()=>{
      clearInterval(timer);
      window.removeEventListener('focus',check);
      document.removeEventListener('visibilitychange',check);
    };
  },[enabled,runner,onError]);
  return {book,teams,runner,paused,activity,selected,select,drafts};
}

export type TeamsState = ReturnType<typeof useTeams>;
