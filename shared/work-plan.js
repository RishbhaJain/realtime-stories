import {byId} from './catalog/index.js';
import {readAssetStates} from './asset-state.js';
import {compilePersistentWorkPlan} from './persistent-work-plan.js';

const profiles={chop:'strike',pick_up:'grasp',sit:'support',carry:'carry'};
const bad=reason=>({status:'blocked',reason});
// Size is a score: 2 is "normal" and becomes scale 1. A live answer near 2 (a table scored 1.8 is about 0.9×) is still that size.
const normalSize=subject=>subject?.count===1&&Number.isFinite(subject.scale)&&subject.scale>0&&Math.abs(Math.log2(subject.scale))<.375;
export function compileWorkPlan(scene,answers,{persistent=false}={}) {
  if(persistent)return compilePersistentWorkPlan(scene,answers);
  const people=scene.subjects.filter(p=>byId.get(p.id)?.actions==='humanoid'&&['quaternius','mixamo'].includes(byId.get(p.id)?.rig));
  const trees=scene.subjects.filter(p=>byId.get(p.id)?.category==='plants/trees');
  const fallen=trees.filter(p=>readAssetStates(byId.get(p.id),answers).posture==='fallen');
  function treePlan(tree,posture){
    if(tree.count!==1)return bad('This prototype changes the posture of one tree instance at a time.');
    const def=byId.get(tree.id),actor=people.length===1&&people[0].count===1?people[0]:null;
    if(!Number.isFinite(tree.scale)||tree.scale<=0||def.forms&&!Object.hasOwn(def.forms,tree.form))return bad('The tree size or form is invalid.');
    if(actor&&(!Number.isFinite(actor.scale)||actor.scale<=0))return bad('The actor size is invalid.');
    const intent={action:'tree_state',profile:'world',targetId:tree.id,targetScale:tree.scale,
      ...(def.forms?{form:tree.form}:{}),...(actor?{actorId:actor.id,actorScale:actor.scale}:{})};
    return {status:'ready',key:JSON.stringify(intent),intent,pace:1,worldState:posture};
  }
  if(fallen.length>1)return bad('This prototype changes the posture of one tree instance at a time.');
  if(fallen.length)return treePlan(fallen[0],'fallen');
  if(people.length&&!people.some(p=>answers[p.id+'.work']))return bad('The server has not loaded the planner questions. Restart npm start, then retry.');
  const requests=people.filter(p=>answers[p.id+'.work']?.choice&&answers[p.id+'.work'].choice!=='none');
  if(!requests.length){
    const standing=trees.filter(p=>answers[p.id+'.state.posture']?.choice==='standing');
    return standing.length===1?treePlan(standing[0],'standing'):{status:'none',reason:'No supported current object interaction was requested.'};
  }
  // Several sitting on the same seat share it, whether they are different people or
  // copies of one (two men); any other mix is still one at a time.
  const shared=requests.every(p=>answers[p.id+'.work'].choice==='sit'&&answers[p.id+'.work_target']?.choice===answers[requests[0].id+'.work_target']?.choice);
  const seated=shared?requests.flatMap(p=>Array.from({length:Number.isInteger(p.count)&&p.count>0?p.count:0},()=>p)):[];
  if(seated.length>1&&seated.some(p=>!(Number.isFinite(p.scale)&&p.scale>0)))return bad('Each person sitting must have a valid size.');
  const sitters=seated.length>1?seated.slice(1):[];
  if(requests.length>1&&!sitters.length)return bad('This prototype executes one object interaction at a time, or several people sitting on one seat.');
  const actor=requests[0],action=answers[actor.id+'.work'].choice,profile=Object.hasOwn(profiles,action)?profiles[action]:null;
  if(!profile)return bad('That interaction has no validated profile yet. Supported actions: chop, pick up, sit, carry.');
  const targetId=answers[actor.id+'.work_target']?.choice,target=scene.subjects.find(p=>p.id===targetId),def=byId.get(targetId);
  if(!target||!def||target.id===actor.id)return bad('The requested target is missing or ambiguous.');
  // Sitters spread over several copies of the seat (two men on two chairs), never fewer sitters than seats.
  const seats=sitters.length&&Number.isInteger(target.count)&&target.count>1&&target.count<=seated.length?target.count:1;
  if(actor.count!==1&&!sitters.length||target.count!==seats)return bad('Actor and target must each resolve to one instance.');
  if(![actor.scale,target.scale,actor.pace].every(v=>Number.isFinite(v)&&v>0))return bad('The planned sizes or pace are invalid.');
  if(profile==='strike'&&def.category!=='plants/trees')return bad('The chopping profile requires a tree target.');
  if((profile==='grasp'||profile==='carry')&&!['apple','lemon'].includes(targetId))return bad('The pickup profile currently supports apple or lemon.');
  if(profile==='support'&&def.category!=='objects/furniture/seating')return bad('The sitting profile requires seating furniture.');
  if(def.forms&&!Object.hasOwn(def.forms,target.form))return bad('The requested target form is not in the catalog.');
  const support=answers[actor.id+'.work_support']?.choice??'ground';
  if((profile==='grasp'||profile==='carry')&&!['ground','crate','coffee_table'].includes(support))return bad('This pickup support surface has no validated adapter yet.');
  if((profile==='grasp'||profile==='carry')&&support!=='ground'&&!scene.subjects.some(p=>p.id===support&&normalSize(p)))return bad('The pickup needs one normal-size selected support in the scene.');
  const destination=answers[actor.id+'.work_destination']?.choice??'none';
  if(profile==='carry'&&!['crate','coffee_table'].includes(destination))return bad('The carry needs a crate or a coffee table to set the object on.');
  if(profile==='carry'&&destination===support)return bad('The carry needs a different place from where the object starts.');
  if(profile==='carry'&&!scene.subjects.some(p=>p.id===destination&&normalSize(p)))return bad('The carry needs one normal-size destination in the scene.');
  const intent={action,profile,actorId:actor.id,targetId,actorScale:actor.scale,targetScale:target.scale,
    ...(def.forms?{form:target.form}:{}),
    ...((profile==='grasp'||profile==='carry')&&support!=='ground'?{pedestal:support}:{}),
    ...(profile==='carry'?{destination}:{}),
    ...(sitters.length?{companions:sitters.map(p=>({actorId:p.id,actorScale:p.scale}))}:{}),
    ...(seats>1?{seats}:{})};
  // Stable semantic identity: appending descriptive words or changing pace does
  // not restart the current clip. Size/target/profile changes require a new fit.
  return {status:'ready',key:JSON.stringify(intent),intent,pace:actor.pace};
}
