import React, {createContext, lazy, Suspense, useContext, useEffect, useState, useSyncExternalStore} from 'react';
import type {InstalledSkill} from '../../shared/skillLibrary.ts';
import {req} from '../api.ts';
import {DirectionBook} from './directionBook.ts';

const SkillLibrary = lazy(async () => ({default:(await import('./SkillLibrary.tsx')).SkillLibrary}));
type Editing = {
  book:DirectionBook; library:InstalledSkill[]; loading:boolean; manage:()=>void;
  draftPoster: HTMLSpanElement | null; setDraftPoster: (host: HTMLSpanElement | null) => void;
};
const EditingContext = createContext<Editing | null>(null);

export function EditingProvider({children,initialSkills,direction}:{
  children:React.ReactNode; initialSkills?:InstalledSkill[]; direction?:DirectionBook;
}):React.ReactElement {
  const [book] = useState(()=>direction ?? new DirectionBook());
  const [skills,setSkills] = useState<InstalledSkill[] | undefined>(initialSkills);
  const [failure,setFailure] = useState<'warn'|'dismissed'>();
  const [retry,setRetry] = useState(0);
  const [manager,setManager] = useState(false);
  const [draftPoster,setDraftPoster] = useState<HTMLSpanElement | null>(null);
  function reload():void {
    setFailure(undefined);
    setRetry(value=>value+1);
  }
  useEffect(() => {
    if (initialSkills) return;
    const abort = new AbortController();
    void req<InstalledSkill[]>('GET','/api/desktop/skills',undefined,{},{signal:abort.signal}).then(items=>{
      if (!abort.signal.aborted) setSkills(items);
    }).catch(()=>{ if (!abort.signal.aborted) setFailure('warn'); });
    return () => abort.abort();
  },[retry,initialSkills]);
  const manage = () => {
    if (failure) reload();
    setManager(true);
  };
  return <EditingContext.Provider value={{book,library:skills ?? [],loading:!skills && failure!=='dismissed',manage,draftPoster,setDraftPoster}}>
    {children}
    {failure==='warn' && <div className="cue-app-notice" role="alert">Couldn’t load your skills. Cue can still use built-in direction.
      <button className="cue-pill" onClick={reload}>Retry</button>
      <button className="cue-pill" onClick={()=>{setManager(false);setFailure('dismissed');}}>Continue</button>
    </div>}
    {manager && skills && <Suspense fallback={<span role="status">Opening skills…</span>}>
      <SkillLibrary skills={skills} onChange={setSkills} onClose={()=>setManager(false)}/>
    </Suspense>}
  </EditingContext.Provider>;
}

export function useEditing():Editing {
  const context = useContext(EditingContext);
  if (!context) throw new Error('Editing controls need an open Cue workspace.');
  useSyncExternalStore(context.book.subscribe,context.book.snapshot);
  return context;
}
