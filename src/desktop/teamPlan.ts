import {maxBots, maxBrief, maxInstructions, onlyKeys, teamText, validBot, type Bot} from '../../shared/team.ts';

export type TeamSettings = {name:string; bots:Bot[]; notes:string; budget?:number};
export type Assignment = {brief:string; output:'chat'|'review'|'create'};
export type Recurrence = {day:'daily'|number; time:string};
export type Routine = Recurrence & Assignment;

export function validBudget(value:unknown):boolean {
  return value===undefined || typeof value==='number' && Number.isSafeInteger(value) && value>0 && value<=1_000_000;
}

export function validTeam(value:unknown):value is TeamSettings {
  if (!onlyKeys(value,['name','bots','notes','budget'])) return false;
  const {name,bots,notes,budget}=value;
  return teamText(name,48) && !/\p{Cc}/u.test(name) && (notes==='' || teamText(notes,maxInstructions)) &&
    Array.isArray(bots) && bots.length>0 && bots.length<=maxBots && bots.every(validBot) &&
    new Set(bots.map(bot=>bot.name.toLowerCase())).size===bots.length &&
    validBudget(budget);
}

// Route only the creator's brief. No mention in an instruction or model reply
// can summon another bot, change the order, or repeat a call.
export function speakers({bots}:TeamSettings,brief:string):Bot[] {
  if (!teamText(brief,maxBrief)) throw new Error('Write a short brief for your team.');
  // Punctuation around a handle must never turn a direct request into a
  // broadcast. Ignore email addresses and reject non-Latin lookalikes.
  const names=new Set(Array.from(brief.matchAll(/(?<![\p{L}\p{N}\p{M}_])@([\p{L}\p{N}\p{M}_-]*)/gu),m=>m[1].toLowerCase()));
  if (!names.size || names.size===1 && names.has('everyone')) return bots;
  return [...names].map(name=>{
    const bot=bots.find(item=>item.name.toLowerCase()===name);
    if (!bot) throw new Error(name==='everyone' ? 'Use @everyone on its own.' : 'Choose a teammate for @'+name+'.');
    return bot;
  });
}

export function validAssignment(value:unknown):value is Assignment {
  return onlyKeys(value,['brief','output']) && teamText(value.brief,maxBrief) &&
    (value.output==='chat' || value.output==='review' || value.output==='create');
}

function validTime(day:unknown,time:unknown):boolean {
  return (day==='daily' || typeof day==='number' && Number.isInteger(day) && day>=0 && day<=6) &&
    typeof time==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
}

export function validRoutine(value:unknown):value is Routine {
  return onlyKeys(value,['brief','output','day','time']) && validTime(value.day,value.time) &&
    validAssignment({brief:value.brief,output:value.output});
}

// Advance by calendar dates so a routine stays on local wall time through
// daylight saving changes. A late wake only claims one missed occurrence.
export function nextRun({day,time}:Recurrence,now:number):number {
  if (!validTime(day,time)) throw new Error('Choose a day and local time.');
  const [hour,minute]=time.split(':').map(Number);
  const next=new Date(now);
  if (day!=='daily') next.setDate(next.getDate()+(day+7-next.getDay())%7);
  next.setHours(hour,minute,0,0);
  if (next.getTime()<=now) {
    next.setDate(next.getDate()+(day==='daily'?1:7));
    next.setHours(hour,minute,0,0);
  }
  return next.getTime();
}
