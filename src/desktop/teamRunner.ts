import {MODELS} from '../../shared/assistant.ts';
import type {ProviderAvailability} from '../../shared/providers.ts';
import {validAnswer, type Story, type TeamReply, type TeamRequest} from '../../shared/team.ts';
import {nextRun, speakers, validAssignment, type Assignment} from './teamPlan.ts';
import {TeamStore, type Round, type Team} from './teamStore.ts';

type Services = {
  accounts:(signal:AbortSignal)=>Promise<ProviderAvailability>;
  ask:(request:TeamRequest,signal:AbortSignal)=>Promise<TeamReply>;
  create:(id:string,draft:Story)=>Promise<void>;
};
type Activity = {id:string; round:string; speaker?:string; checking?:true};

export class TeamRunner {
  private readonly book:TeamStore;
  private readonly services:Services;
  private active?:Activity;
  private controller?:AbortController;
  private listeners=new Set<()=>void>();

  constructor(book:TeamStore,services:Services) {
    this.book=book;
    this.services=services;
  }
  snapshot=():Activity|undefined=>this.active;
  subscribe=(fn:()=>void):(()=>void)=>{this.listeners.add(fn);return ()=>this.listeners.delete(fn);};
  private status(active?:Activity):void {
    this.active=active;
    for (const fn of this.listeners) fn();
  }
  stop():void {
    this.controller?.abort();
  }
  async tick(now:number):Promise<void> {
    const {paused,teams}=this.book.snapshot();
    if (paused || this.active || this.book.full) return;
    const room=teams.find(item=>item.routine && item.routine.next<=now);
    if (!room?.routine) return;
    const {brief,output}=room.routine.plan;
    await this.run(room,{brief,output},now,true);
  }
  async send(id:string,task:Assignment):Promise<void> {
    await this.run(this.book.room(id),task,Date.now(),false);
  }
  private ready():void {
    if (this.active) throw new Error('Wait for the current team to finish.');
    if (this.book.snapshot().paused) throw new Error('Resume teams to continue.');
    this.book.checkCurrent();
  }
  async save(id:string,roundId:string):Promise<void> {
    this.ready();
    const round=this.book.room(id).rounds.find(item=>item.id===roundId);
    const draft=round?.lines.at(-1)?.draft;
    if (!draft || round?.assignment.output==='chat') throw new Error('This storyboard is no longer available.');
    this.status({id,round:roundId});
    try {await this.services.create(roundId,draft);}
    finally {this.status();}
  }

  private async run(room:Team,assignment:Assignment,now:number,scheduled:boolean):Promise<void> {
    this.ready();
    if (this.book.full) throw new Error('Team history is full. Clear a chat in Edit team before starting a round.');
    if (!validAssignment(assignment)) throw new Error('Check the brief and output.');
    const {id,settings}=room;
    const bots=speakers(settings,assignment.brief);
    const participants=bots.map(bot=>bot.name);
    let round:Round={id:crypto.randomUUID(),started:now,assignment,lines:[],...(scheduled && {scheduled:true})};

    // Reserve the occurrence before spending. A crash leaves the incomplete
    // round visible. There is no automatic retry of a potentially paid call.
    this.book.change(id,current=>{
      const plan=scheduled && current.routine?.plan;
      return {...current,rounds:[...current.rounds,round],
        routine:plan?{plan,next:nextRun(plan,now)}:current.routine};
    });

    const controller=this.controller=new AbortController();
    const {signal}=controller;
    const check=()=>{
      signal.throwIfAborted();
      this.book.checkCurrent();
      const live=this.book.room(id);
      if (this.book.snapshot().paused || live.settings!==settings || live.rounds.at(-1)!==round ||
        (scheduled && live.routine?.plan!==room.routine?.plan)) {
        throw new Error('Team settings changed. Review the brief again.');
      }
    };
    const update=(next:Round)=>{
      this.book.change(id,current=>({...current,rounds:current.rounds.map(item=>item===round?next:item)}));
      round=next;
    };
    let spent=0;
    try {
      // The CLI checks its own login again on every call. Check across
      // providers only when the handoff risks paying for an unusable round.
      const providers=bots.map(bot=>MODELS.find(model=>model.id===bot.model)!.provider);
      if (new Set(providers).size>1) {
        this.status({id,round:round.id,checking:true});
        check();
        const available=await this.services.accounts(signal);
        check();
        const missing=providers.findIndex(name=>available[name]!=='ready');
        if (missing>=0) throw new Error('@'+bots[missing].name+' needs '+providers[missing]+
          ' to be signed in. No brief was sent. Check Settings or choose another model.');
      }
      for(const bot of bots) {
        this.status({id,round:round.id,speaker:bot.name});
        check();
        const last=bot===bots.at(-1);
        const makeVideo=last && assignment.output!=='chat';
        const {tokens,...reply}=await this.services.ask({
          bot,notes:settings.notes,brief:assignment.brief,participants,makeVideo,
          replies:round.lines.map(({name,text})=>({name,text})),
        },signal);
        check();
        if (!validAnswer(reply) || !!reply.draft!==makeVideo) throw new Error('Invalid team reply.');
        const line={...reply,name:bot.name,model:bot.model,tokens};
        update({...round,lines:[...round.lines,line]});
        spent+=tokens??0;
        if (!last && settings.budget) {
          if (tokens===undefined) throw new Error('No usage report. Stopped before the next call.');
          if (spent>=settings.budget) throw new Error('Reached '+spent+' reported tokens. Stopped before the next call.');
        }
        if (reply.draft && assignment.output==='create') {
          check();
          this.status({id,round:round.id});
          await this.services.create(round.id,reply.draft);
        }
      }
      update({...round,done:true});
    } catch(error) {
      const issue=signal.aborted ? 'Stopped. Earlier requests may count toward usage.' :
        error instanceof Error && error.message ? error.message.slice(0,600) : 'The team couldn’t finish this brief.';
      update({...round,issue});
    } finally {
      this.controller=undefined;
      this.status();
    }
  }
}
