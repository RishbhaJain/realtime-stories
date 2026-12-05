import { ACTIONS } from './action-registry.js';
import { validId } from './world-state.js';
const semanticKey = value => { let n = 2166136261; for (const ch of JSON.stringify(value)) n = Math.imul(n ^ ch.charCodeAt(0), 16777619); return (n >>> 0).toString(36); };

export function validateActionPlan(steps, world) {
  if (!Array.isArray(steps) || steps.length > 128) throw Error('Expected at most 128 actions.');
  const ids = new Set();
  const clean = steps.map(step => {
    if (!validId(step?.id) || ids.has(step.id)) throw Error('Action IDs must be unique.');
    ids.add(step.id);
    if (!Object.hasOwn(ACTIONS, step.type)) throw Error(`Unsupported action: ${step.type}`);
    const spec = ACTIONS[step.type], roles = step.roles;
    if (!roles || Object.keys(roles).some(key => !spec.roles.includes(key))) throw Error('Invalid action roles.');
    for (const key of spec.roles) if (!validId(roles[key]) || !world.get(roles[key])) throw Error(`Missing role: ${key}`);
    if (new Set(Object.values(roles)).size !== spec.roles.length) throw Error('Action roles must name distinct instances.');
    const parameters = step.parameters ?? {};
    if (Object.keys(parameters).some(k => !['pace', 'duration', 'hand', 'cycles', ...(step.type === 'tree_posture' ? ['posture'] : [])].includes(k))) throw Error('Unknown action parameter.');
    if (step.type === 'tree_posture' && !['standing', 'fallen'].includes(parameters.posture)) throw Error('Invalid tree posture.');
    if (parameters.pace != null && !(Number.isFinite(parameters.pace) && parameters.pace >= .1 && parameters.pace <= 4)) throw Error('Pace must be between 0.1 and 4.');
    if (parameters.duration != null && !(Number.isFinite(parameters.duration) && parameters.duration >= .05 && parameters.duration <= 60)) throw Error('Duration must be between 0.05 and 60 seconds.');
    if (parameters.cycles != null && !(Number.isInteger(parameters.cycles) && parameters.cycles >= 1 && parameters.cycles <= 10)) throw Error('Cycles must be between 1 and 10.');
    if (parameters.hand != null && parameters.hand !== 'right') throw Error('Only the right-hand contact adapter is implemented.');
    if (!Array.isArray(step.after ?? []) || (step.after ?? []).some(id => !validId(id))) throw Error('Invalid action dependencies.');
    return { id: step.id, type: step.type, roles: { ...roles }, after: [...(step.after ?? [])], parameters: { ...parameters } };
  });
  const byId = new Map(clean.map(step => [step.id, step])), visiting = new Set(), visited = new Set();
  function visit(id) {
    if (visiting.has(id)) throw Error('Action dependency cycle.');
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id).after) { if (!byId.has(dependency)) throw Error(`Missing dependency: ${dependency}`); visit(dependency); }
    visiting.delete(id); visited.add(id);
  }
  clean.forEach(step => visit(step.id));
  return clean;
}

// Pace can change without changing semantic identity; explicit occurrence IDs
// distinguish two intentional executions of the same action.
export const actionIdentity = step => JSON.stringify([step.type, Object.entries(step.roles).sort(), step.after, Object.entries(step.parameters ?? {}).filter(([key]) => key !== 'pace').sort()]);

// Adapter for today's typed Jev work output. A future streamed beat list uses
// the same validated actions directly, without reinterpreting the whole scene.
export function actionsFromWorkPlan(work, resolve, occurrence, world) {
  if (work?.status !== 'ready') throw Error(work?.reason ?? 'No supported object interaction was selected.');
  if (work.intents) {
    const actions = work.intents.flatMap(intent => {
      const { pace, ...identity } = intent;
      return actionsFromWorkPlan({ status: 'ready', intent, pace }, resolve, `${occurrence}:${intent.actorId}:${semanticKey(identity)}`, world);
    });
    for (const goal of work.worldGoals ?? []) {
      const target = resolve(goal.targetId), actual = world.get(target).state.posture ?? 'standing';
      if (actual !== goal.posture) actions.push({ id: `${occurrence}:${goal.targetId}:${goal.posture}`, type: 'tree_posture', roles: { target }, parameters: { posture: goal.posture } });
    }
    return actions;
  }
  if (work.intent.action === 'stand') return [{ id: `${occurrence}:stand`, type: 'stand', roles: { actor: resolve(work.intent.actorId) } }];
  const intent = work.intent, target = resolve(intent.targetId);
  if (intent.profile === 'world') return [{ id: `${occurrence}:posture`, type: 'tree_posture', roles: { target }, parameters: { posture: work.worldState } }];
  const actor = resolve(intent.actorId);
  if (intent.companions?.length) throw Error('Shared seating remains in the existing profile renderer; it is not yet ported to this preview.');
  const step = (name, type, roles, after = []) => ({ id: `${occurrence}:${name}`, type, roles, after, parameters: { pace: Math.max(.1, Math.min(4, work.pace ?? 1)) } });
  if (intent.action === 'place') return [step('place', 'place', { actor, item: target, support: resolve(intent.destination) })];
  if (intent.action === 'pick_up' || intent.action === 'carry') {
    const held = world.holding(target), source = world.support(target);
    if (held && held.actor !== actor) throw Error('Another actor holds the requested item.');
    if (!held && intent.pedestal && source != null && source !== resolve(intent.pedestal)) throw Error('The item is not on the requested initial support.');
    const pickup = step('grasp', 'pick_up', { actor, item: target });
    if (intent.action === 'pick_up') return held ? [] : [pickup];
    const place = step('place', 'place', { actor, item: target, support: resolve(intent.destination) }, held ? [] : [pickup.id]);
    return held ? [place] : [pickup, place];
  }
  if (intent.action === 'chop') return [step('chop', 'chop', { actor, target, tool: resolve('axe') })];
  if (intent.action === 'sit') return [step('sit', 'sit', { actor, target })];
  throw Error('This work profile has no persistent action adapter yet.');
}
