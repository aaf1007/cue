import React, {createContext, lazy, Suspense, useContext, useEffect, useState, useSyncExternalStore} from 'react';
import type {InstalledSkill} from '../../shared/skillLibrary.ts';
import {req} from '../api.ts';
import {DirectionBook} from './directionBook.ts';

const SkillLibrary = lazy(async () => ({default:(await import('./SkillLibrary.tsx')).SkillLibrary}));
type Editing = {book:DirectionBook; library:InstalledSkill[]; loading:boolean; manage:()=>void};
const EditingContext = createContext<Editing | null>(null);

export function EditingProvider({children,initialSkills,direction}:{
  children:React.ReactNode; initialSkills?:InstalledSkill[]; direction?:DirectionBook;
}):React.ReactElement {
  const [book] = useState(()=>direction ?? new DirectionBook());
  const [skills,setSkills] = useState<InstalledSkill[] | undefined>(initialSkills);
  const [failed,setFailed] = useState(false);
  const [retry,setRetry] = useState(0);
  const [manager,setManager] = useState(false);
  useEffect(() => {
    if (initialSkills) return;
    const abort = new AbortController();
    void req<InstalledSkill[]>('GET','/api/desktop/skills',undefined,{},{signal:abort.signal}).then(items=>{
      if (!abort.signal.aborted) setSkills(items);
    }).catch(()=>{ if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  },[retry,initialSkills]);
  return <EditingContext.Provider value={{book,library:skills ?? [],loading:!skills && !failed,manage:()=>setManager(true)}}>
    {children}
    {failed && <div className="cue-app-notice" role="alert">Couldn’t load your skills. Cue can still use built-in direction.
      <button className="cue-pill" onClick={()=>{setFailed(false);setRetry(value=>value+1);}}>Retry</button>
      <button className="cue-pill" onClick={()=>{setManager(false);setSkills([]);setFailed(false);}}>Continue</button>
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
