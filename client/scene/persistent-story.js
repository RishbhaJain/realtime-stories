import { createWorldState } from '../../shared/world-state.js';
import { ACTIONS } from '../../shared/action-registry.js';
import { byId } from '../../shared/catalog/index.js';
import { actionsFromWorkPlan } from '../../shared/action-plan.js';
import { createEntityRegistry } from './entity-registry.js';
import { createActionRuntime } from './action-runtime.js';
import { createActionControllers } from './action-controllers.js';

const hash = text => { let n = 2166136261; for (const ch of text) n = Math.imul(n ^ ch.charCodeAt(0), 16777619); return (n >>> 0).toString(36); };

// Opt-in bridge from the current Jev/page pipeline to the persistent executor.
// Historical page browsing starts a separate preview session; durable timeline
// checkpoints and arbitrary streamed expansion remain a later migration.
export function createPersistentStory({ stage, load, onState = () => {}, wait = () => new Promise(resolve => setTimeout(resolve, 30)) }) {
  let world, registry, runtime, generation = 0, request = 0, setting, hasSetting = false, state;
  const emit = next => { state = next; onState(next); };
  function clear() {
    generation++; request++; runtime?.dispose(); registry?.reset();
    world = createWorldState(); registry = createEntityRegistry({ world, groundAt: stage.actionGroundAt });
    runtime = createActionRuntime({ world, prepare: createActionControllers({ registry, load }), onEvent(event) { emit({ phase: event.phase, message: typeof event.detail === 'string' ? event.detail : `${event.type.replaceAll('_', ' ')} ${event.phase}.` }); } });
    state = { phase: 'idle', message: 'Waiting for an action.' };
    hasSetting = false;
  }
  clear(); stage.setPersistentActions(true);
  stage.setActionTick(dt => { runtime.tick(dt); registry.syncAttachments(); });
  return {
    clear,
    scene(nextSetting) { if (hasSetting && setting !== nextSetting) clear(); setting = nextSetting; hasSetting = true; },
    async apply(work, { scene, scope, isCurrent = () => true }) {
      const session = generation, token = ++request, start = Date.now();
      const wanted = new Set(scene.subjects.map(s => s.id));
      while (true) {
        if (session !== generation || token !== request || !isCurrent()) return;
        const rendered = stage.actionSubjects();
        if ([...wanted].every(id => rendered.some(s => s.def.id === id && s.instances.length >= s.plan.count && s.instances.every(i => i.actionOwned || i.grow > .98)))) break;
        if (Date.now() - start > 30000) { emit({ phase: 'failed', message: 'The action participants did not finish loading.' }); return; }
        await wait();
      }
      try {
        for (const subject of stage.actionSubjects()) for (let i = 0; i < subject.instances.length; i++) registry.bind(subject, i);
        registry.syncAttachments();
        let actions;
        if (work?.status === 'blocked') throw Error(work.reason);
        if (work?.status === 'ready') {
          actions = actionsFromWorkPlan(work, id => registry.resolve(id), work.intents ? scope : `${scope}:${hash(work.key + (work.worldState ?? ''))}`, world);
          for(const intent of work.intents??[work.intent])if (intent.pedestal && !world.holding(registry.resolve(intent.targetId))) {
            const item = registry.resolve(intent.targetId), support = registry.resolve(intent.pedestal), a = registry.bounds(item), b = registry.bounds(support);
            const pickup=actions.find(action=>action.type==='pick_up'&&action.roles.item===item);
            if(!pickup||runtime.records.some(record=>record.step.id===pickup.id&&record.phase==='completed'))continue;
            if (Math.abs(a.min.y - b.max.y) > .03 || a.min.x < b.min.x || a.max.x > b.max.x || a.min.z < b.min.z || a.max.z > b.max.z) throw Error('The actual item is not resting on the requested pickup surface.');
            world.supportItem(item, support);
          }
        } else actions = [];
          const actors=new Set(actions.map(action=>action.roles.actor).filter(Boolean));
          for (const subject of scene.subjects) {
            if(byId.get(subject.id)?.actions!=='humanoid'||subject.count!==1)continue;
            const actor = registry.resolve(subject.id);
            if (actors.has(actor) || registry.get(actor).subject.def.actions !== 'humanoid') continue;
            if (['approach','follow'].includes(subject.interaction?.kind)) {
              actions.push({ id: `${scope}:${subject.id}:${subject.interaction.kind}:${subject.interaction.target}`, type: subject.interaction.kind, roles: { actor, target: registry.resolve(subject.interaction.target) }, parameters: { pace: Math.max(.1, Math.min(4, subject.pace ?? 1)) } });
              continue;
            }
            const clip = Object.entries(subject.clips ?? {}).sort((a, b) => b[1] - a[1])[0];
            if (clip?.[1] > .5 && ACTIONS[clip[0]]?.family === 'clip' && clip[0] !== 'idle') actions.push({ id: `${scope}:${subject.id}:${clip[0]}`, type: clip[0], roles: { actor }, parameters: { pace: Math.max(.1, Math.min(4, subject.pace ?? 1)) } });
          }
        runtime.submit(actions);
      } catch (error) { emit({ phase: 'blocked', message: error.message }); }
    },
    get world() { return world; }, get runtime() { return runtime; },
    get state() { return state; },
  };
}
