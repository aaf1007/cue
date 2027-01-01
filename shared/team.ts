import {EFFORTS, MODELS, type Effort, type ModelId} from './assistant.ts';

export type Invitation = {name:string; instructions:string};
export type Bot = Invitation & {model:ModelId; effort?:Effort};
export type Story = {title:string; shots:{text:string; seconds:number}[]};
export type TeamReply = {text:string; invite?:Invitation; draft?:Story; tokens?:number};
export type TeamRequest = {
  bot:Bot; notes:string; brief:string; participants:string[];
  replies:{name:string; text:string}[];
  makeVideo:boolean;
};

export const maxBots = 6;
export const maxBrief = 2000;
export const maxInstructions = 600;

export function onlyKeys(value:unknown,names:string[]):value is Record<string,unknown> {
  return !!value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).every(key=>names.includes(key));
}

export function teamText(value:unknown,max:number):value is string {
  return typeof value==='string' && value.length<=max && !!value.trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value);
}

export function botName(value:unknown):value is string {
  return typeof value==='string' && /^[a-z][a-z0-9_-]{0,23}$/i.test(value) && !/^(everyone|all|you|cue)$/i.test(value);
}

export function validInvite(value:unknown):value is Invitation {
  return onlyKeys(value,['name','instructions']) && botName(value.name) && teamText(value.instructions,maxInstructions);
}

export function validBot(value:unknown):value is Bot {
  return onlyKeys(value,['name','instructions','model','effort']) && botName(value.name) &&
    teamText(value.instructions,maxInstructions) && MODELS.some(item=>item.id===value.model) &&
    (value.effort===undefined || EFFORTS.some(option=>option.id===value.effort));
}

export function validStory(value:unknown):value is Story {
  return onlyKeys(value,['title','shots']) && teamText(value.title,80) && !/\p{Cc}/u.test(value.title) &&
    /[\p{L}\p{N}\p{P}\p{S}]/u.test(value.title) &&
    Array.isArray(value.shots) && value.shots.length>=2 && value.shots.length<=8 &&
    value.shots.every(shot=>onlyKeys(shot,['text','seconds']) && teamText(shot.text,64) &&
      !/\p{Cc}/u.test(shot.text) && typeof shot.seconds==='number' &&
      Number.isInteger(shot.seconds) && shot.seconds>=1 && shot.seconds<=10);
}

export function validRequest(value:unknown):value is TeamRequest {
  if(!onlyKeys(value,['bot','notes','brief','participants','replies','makeVideo'])) return false;
  const {bot,notes,brief,participants,replies,makeVideo}=value;
  return validBot(bot) && (notes==='' || teamText(notes,maxInstructions)) && teamText(brief,maxBrief) &&
    Array.isArray(participants) && participants.length<=maxBots && participants.every(botName) &&
    new Set(participants.map(name=>name.toLowerCase())).size===participants.length &&
    Array.isArray(replies) && participants[replies.length]===bot.name &&
    replies.every((reply,i)=>onlyKeys(reply,['name','text']) && reply.name===participants[i] && teamText(reply.text,2400)) &&
    typeof makeVideo==='boolean' && (!makeVideo || replies.length===participants.length-1);
}

export function validAnswer(value:unknown):value is Omit<TeamReply,'tokens'> {
  return onlyKeys(value,['text','invite','draft']) && teamText(value.text,2400) &&
    (value.invite===undefined || validInvite(value.invite)) &&
    (value.draft===undefined || validStory(value.draft));
}
