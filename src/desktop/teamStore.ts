import {MODELS, type ModelId} from '../../shared/assistant.ts';
import {botName, maxBots, onlyKeys, teamText, validAnswer, type Bot, type TeamReply} from '../../shared/team.ts';
import {nextRun, speakers, validAssignment, validRoutine, validTeam, type Assignment, type Routine, type TeamSettings} from './teamPlan.ts';

export type Line = TeamReply & {name:string; model:ModelId; decision?:'joined'|'declined'};
export type Round = {
  id:string; started:number; assignment:Assignment; lines:Line[];
  scheduled?:true; done?:true; issue?:string;
};
export type Team = {
  id:string; settings:TeamSettings; rounds:Round[];
  routine?:{plan:Routine; next:number};
};
type Archive = {teams:Team[]; paused:boolean};
type Disk = Pick<Storage,'getItem'|'setItem'>;
export const teamKey='cue.teams.v1';
// Leave space for the last replies, pause controls and other editor preferences.
const historyLimit=1_500_000;
function skipMissed(teams:Team[],now:number):Team[] {
  return teams.map(room=>{
    if (!room.routine || room.routine.next>now) return room;
    const {plan}=room.routine;
    return {...room,routine:{plan,next:nextRun(plan,now)}};
  });
}
const uuid=(id:string)=>typeof id==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
const unique=(items:{id:string}[])=>new Set(items.map(item=>item.id)).size===items.length;

function validLine(line:Line):boolean {
  const {name,model,decision,tokens,...answer}=line;
  return botName(name) && MODELS.some(item=>item.id===model) && validAnswer(answer) &&
    (tokens===undefined || Number.isSafeInteger(tokens) && tokens>=0) &&
    (decision===undefined || !!answer.invite && (decision==='joined' || decision==='declined'));
}

const timestamp=(ms:number)=>Number.isSafeInteger(ms) && ms>0 && Number.isFinite(new Date(ms).getTime());
function validRoom(room:Team):boolean {
  const {routine,rounds}=room;
  return onlyKeys(room,['id','settings','routine','rounds']) && uuid(room.id) && validTeam(room.settings) &&
    (routine===undefined || onlyKeys(routine,['plan','next']) && validRoutine(routine.plan) && timestamp(routine.next) &&
    speakers(room.settings,routine.plan.brief).length>0) &&
    Array.isArray(rounds) && rounds.every(round=>
      onlyKeys(round,['id','started','assignment','lines','done','scheduled','issue']) &&
      uuid(round.id) && validAssignment(round.assignment) && timestamp(round.started) &&
      (round.done===undefined || round.done===true) && (round.scheduled===undefined || round.scheduled===true) &&
      (round.issue===undefined || teamText(round.issue,600)) &&
      Array.isArray(round.lines) && round.lines.length<=maxBots && round.lines.every(validLine));
}

function check(data:Archive):void {
  if (!onlyKeys(data,['teams','paused']) || typeof data.paused!=='boolean' ||
    !Array.isArray(data.teams) || !unique(data.teams) || !data.teams.every(validRoom) ||
    !unique(data.teams.flatMap(team=>team.rounds))) {
    throw new Error('Check the team name, distinct handles, instructions and model choices.');
  }
  const names=data.teams.map(team=>team.settings.name.normalize('NFKC').trim().toLowerCase());
  if (new Set(names).size!==names.length) throw new Error('You already have a team with this name. Choose another.');
}

export class TeamStore {
  private readonly disk:Disk;
  private raw:string|null=null;
  private archive:Archive={teams:[],paused:false};
  private listeners=new Set<()=>void>();
  warning='';

  constructor(disk:Disk={getItem:key=>localStorage.getItem(key),setItem:(key,text)=>localStorage.setItem(key,text)}) {
    this.disk=disk;
    try {
      this.raw=disk.getItem(teamKey);
      if (this.raw!==null) {
        const saved:Archive=JSON.parse(this.raw);
        check(saved);
        this.archive=saved;
      }
    } catch {
      this.warning='Cue couldn’t read your teams. Routines are off. The original data is untouched.';
    }
  }

  snapshot=():Archive=>this.archive;
  subscribe=(fn:()=>void):(()=>void)=>{this.listeners.add(fn);return ()=>this.listeners.delete(fn);};
  room(id:string):Team {
    const room=this.archive.teams.find(item=>item.id===id);
    if (!room) throw new Error('This team is no longer available.');
    return room;
  }
  checkCurrent():void {
    if (this.warning) throw new Error(this.warning);
    if (this.disk.getItem(teamKey)!==this.raw) throw new Error('Teams changed in another window. Reopen Cue.');
  }
  get full():boolean {
    return (this.raw?.length??0)>=historyLimit;
  }
  private save(next:Archive,now=Date.now()):void {
    this.checkCurrent();
    check(next);
    let raw=JSON.stringify(next);
    if (this.full && raw.length<historyLimit) {
      // Making room for new messages should never trigger a paid catch-up.
      next={...next,teams:skipMissed(next.teams,now)};
      raw=JSON.stringify(next);
    }
    try {this.disk.setItem(teamKey,raw);}
    catch {throw new Error('Couldn’t save team history on this Mac. Free up space before continuing.');}
    this.raw=raw;
    this.archive=next;
    for (const fn of this.listeners) fn();
  }
  create(settings:TeamSettings):string {
    const room={id:crypto.randomUUID(),settings,rounds:[]};
    this.save({...this.archive,teams:[room,...this.archive.teams]});
    return room.id;
  }
  change(id:string,update:(room:Team)=>Team):void {
    const next=update(this.room(id));
    this.save({...this.archive,teams:this.archive.teams.map(room=>room.id===id ? next : room)});
  }
  edit(id:string,settings:TeamSettings):void {
    this.change(id,room=>({...room,settings,routine:undefined}));
  }
  clear(id:string,now=Date.now()):void {
    const empty={id,settings:this.room(id).settings,rounds:[]};
    this.save({...this.archive,teams:this.archive.teams.map(room=>room.id===id ? empty : room)},now);
  }
  remove(id:string):void {
    this.save({...this.archive,teams:this.archive.teams.filter(room=>room.id!==id)});
  }
  decide(id:string,roundId:string,index:number,bot?:Bot):void {
    this.change(id,room=>{
      const round=room.rounds.find(item=>item.id===roundId);
      const line=round?.lines[index];
      if (!round || !line?.invite || line.decision) throw new Error('This suggestion has already been handled.');
      const decision=bot ? 'joined' as const : 'declined' as const;
      const lines=round.lines.map(item=>item===line?{...item,decision}:item);
      const rounds=room.rounds.map(item=>item===round?{...item,lines}:item);
      if (!bot) return {...room,rounds};
      const settings={...room.settings,bots:[...room.settings.bots,bot]};
      return {...room,rounds,settings,routine:undefined};
    });
  }
  schedule(id:string,plan:Routine|undefined,now=Date.now()):void {
    this.change(id,room=>({...room,routine:plan && {plan,next:nextRun(plan,now)}}));
  }
  pause(paused:boolean,now=Date.now()):void {
    const teams=this.archive.teams;
    this.save({teams:!paused && this.archive.paused ? skipMissed(teams,now) : teams,paused},now);
  }
}
