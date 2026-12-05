import { byId } from './catalog/index.js';
import { readAssetStates } from './asset-state.js';
import { ACTIONS } from './action-registry.js';

// Model intent only. Current ownership, reach and instance binding are checked
// by the live compiler/controllers, not fabricated from the requested outcome.
export function compilePersistentWorkPlan(scene, answers) {
  const bad = reason => ({ status: 'blocked', reason });
  const present = new Map(scene.subjects.map(s => [s.id, s])), intents = [], worldGoals = [];
  for (const subject of scene.subjects) {
    const def = byId.get(subject.id);
    if (def?.category === 'plants/trees' && answers[subject.id + '.state.posture']?.choice) worldGoals.push({ targetId: subject.id, posture: readAssetStates(def, answers).posture });
    const action = answers[subject.id + '.work']?.choice;
    if (!action || action === 'none') continue;
    if (!['chop', 'pick_up', 'carry', 'sit', 'place', 'stand'].includes(action)) return bad('This object interaction has no persistent controller.');
    if (def?.actions !== 'humanoid' || !['quaternius', 'mixamo'].includes(def.rig) || subject.count !== 1) return bad('A work actor must resolve to one supported humanoid.');
    if (![subject.scale, subject.pace].every(v => Number.isFinite(v) && v > 0)) return bad('Invalid actor size or pace.');
    const profile = { chop: 'strike', pick_up: 'grasp', carry: 'carry', sit: 'support', place: 'place', stand: 'stand' }[action];
    const intent = { action, profile, actorId: subject.id, actorScale: subject.scale, pace: subject.pace };
    if (action !== 'stand') {
      const targetId = answers[subject.id + '.work_target']?.choice, target = present.get(targetId), targetDef = byId.get(targetId);
      if (!target || !targetDef || targetId === subject.id || target.count !== 1 || !Number.isFinite(target.scale) || target.scale <= 0) return bad('The target must resolve to one valid scene instance.');
      if (action === 'chop' && targetDef.category !== 'plants/trees') return bad('Chopping requires a tree.');
      if (action === 'sit' && targetDef.category !== 'objects/furniture/seating') return bad('Sitting requires a seat.');
      Object.assign(intent, { targetId, targetScale: target.scale });
      if (targetDef.forms) intent.form = target.form;
      const support = answers[subject.id + '.work_support']?.choice ?? 'ground';
      if (['pick_up', 'carry'].includes(action) && support !== 'ground') {
        if (!present.has(support)) return bad('The initial support is not in this scene.');
        intent.pedestal = support;
      }
      if (['place', 'carry'].includes(action)) {
        const destination = answers[subject.id + '.work_destination']?.choice;
        if (!present.has(destination)) return bad('Select a destination surface in this scene.');
        intent.destination = destination;
      }
    }
    intents.push(intent);
  }
  // A fallen-state goal ends work that requires this tree to remain upright.
  const active = intents.filter(intent => !(intent.action === 'chop' && worldGoals.some(goal => goal.targetId === intent.targetId && goal.posture === 'fallen')));
  if (!active.length && !worldGoals.length) return { status: 'none', reason: 'No current object interaction.' };
  const requiredAssets = [...new Set(active.flatMap(intent => ACTIONS[intent.action]?.requiredAssets ?? []))];
  return { status: 'ready', key: JSON.stringify({ intents: active.map(({ pace, ...intent }) => intent), worldGoals }), intents: active, worldGoals, requiredAssets };
}
