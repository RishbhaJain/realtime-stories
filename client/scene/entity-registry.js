import * as THREE from 'three';
import { RIGS } from './retarget.js';

// The same live pivot/model/mixer is retained through every action. Solver rigs
// may be temporary, but are never mounted as replacement scene instances.
export function createEntityRegistry({ world, groundAt = () => 0 }) {
  const entries = new Map();
  const requireEntry = id => { const entry = entries.get(id); if (!entry) throw Error(`Instance is not loaded: ${id}`); return entry; };
  const position = id => requireEntry(id).instance.pivot.getWorldPosition(new THREE.Vector3());
  function capture(id) {
    const { subject, instance } = requireEntry(id);
    world.setPosition(id, position(id).toArray());
    if (instance.actionOwned && subject.instances.length === 1) {
      subject.home.copy(instance.pivot.position); subject.home.y -= subject.elevation;
      Object.assign(subject.state, { x: subject.home.x, y: subject.home.y, z: subject.home.z });
      subject.heading = instance.pivot.rotation.y;
    }
  }
  function setMatrix(id, matrix) {
    if(!matrix.elements.every(Number.isFinite))throw Error('A controller proposed an invalid transform.');
    const pivot = requireEntry(id).instance.pivot;
    pivot.parent?.updateWorldMatrix(true, false);
    const local = pivot.parent ? pivot.parent.matrixWorld.clone().invert().multiply(matrix) : matrix;
    local.decompose(pivot.position, pivot.quaternion, pivot.scale); pivot.updateWorldMatrix(false, true); capture(id);
  }
  const registry = {
    world, groundAt,
    bind(subject, index = 0, id = `${subject.def.id}:${index + 1}`) {
      const instance = subject.instances[index];
      if (!instance) throw Error('Cannot bind a missing rendered instance.');
      const existing = entries.get(id);
      if (existing && existing.instance !== instance) throw Error(`Replacing a persistent instance requires a session reset: ${id}`);
      if (!existing) {
        entries.set(id, { id, subject, instance });
        if (!world.get(id)) world.add({ id, assetId: subject.def.id, position: instance.pivot.getWorldPosition(new THREE.Vector3()).toArray() });
      }
      return id;
    },
    get: requireEntry,
    list: () => [...entries.values()],
    resolve(assetId) { const matches = [...entries.values()].filter(e => e.subject.def.id === assetId); if (matches.length !== 1) throw Error(`Expected one ${assetId}; found ${matches.length}.`); return matches[0].id; },
    own(id) { requireEntry(id).instance.actionOwned = true; },
    position, capture, setMatrix,
    setPosition(id, next, yaw) {
      const pivot = requireEntry(id).instance.pivot;
      pivot.updateWorldMatrix(true, false);
      const matrix = pivot.matrixWorld.clone(), scale = new THREE.Vector3(), rotation = new THREE.Quaternion(), current = new THREE.Vector3();
      matrix.decompose(current, rotation, scale);
      if (yaw != null) rotation.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      setMatrix(id, new THREE.Matrix4().compose(next, rotation, scale));
    },
    bounds: id => { const pivot = requireEntry(id).instance.pivot; pivot.updateWorldMatrix(true, true); return new THREE.Box3().setFromObject(pivot, true); },
    bone(id, canonical) {
      const { subject, instance } = requireEntry(id), name = RIGS[subject.def.rig]?.[canonical];
      const bone = name && instance.model.getObjectByName(name);
      if (!bone) throw Error(`Unsupported bone: ${canonical}`);
      return bone;
    },
    sample(id, clipName, time) {
      const { instance } = requireEntry(id), action = instance.actions[clipName];
      if (!action) throw Error(`Missing motion: ${clipName}`);
      this.own(id);
      for (const candidate of Object.values(instance.actions)) candidate.setEffectiveWeight(candidate === action ? 1 : 0);
      for (const gesture of Object.values(instance.gestures)) gesture.setEffectiveWeight(0);
      action.enabled = true; action.paused = true; action.setLoop(THREE.LoopOnce, 1); action.clampWhenFinished = true;
      action.time = Math.max(0, Math.min(action.getClip().duration - 1e-6, time));
      instance.mixer.timeScale = 1; instance.mixer.update(0); instance.pivot.updateWorldMatrix(true, true);
      return action.getClip().duration;
    },
    copyPose(id, source) {
      const { subject, instance } = requireEntry(id);
      this.own(id);
      for (const name of Object.values(RIGS[subject.def.rig] ?? {})) {
        const from = source.model.getObjectByName(name), to = instance.model.getObjectByName(name);
        if (from && to) { to.position.copy(from.position); to.quaternion.copy(from.quaternion); to.scale.copy(from.scale); }
      }
      instance.pivot.updateWorldMatrix(true, true);
    },
    grasp(actor, item, grip, hand = 'right') { world.hold({ actor, item, hand, grip: grip.toArray() }); this.own(item); this.syncAttachments(); },
    syncAttachments() {
      for (const entry of entries.values()) {
        const relation = world.holding(entry.id);
        if (relation) {
          const hand = this.bone(relation.actor, relation.hand + 'Hand'); hand.updateWorldMatrix(true, false);
          setMatrix(entry.id, hand.matrixWorld.clone().multiply(new THREE.Matrix4().fromArray(relation.grip)));
        } else capture(entry.id);
      }
    },
    reset() {
      for (const { subject, instance } of entries.values()) {
        const p = instance.pivot.position;
        // Preserve the final pose if normal rendering resumes after an explicit reset.
        subject.home.set(p.x, p.y - subject.elevation, p.z);
        Object.assign(subject.state, { x: p.x, y: p.y - subject.elevation, z: p.z, travel: 0, yaw: instance.pivot.rotation.y });
        instance.actionOwned = false;
        for (const [name,action] of Object.entries(instance.actions)) {
          const once=Boolean(subject.def.clips?.[name]?.once);
          action.paused=false;action.setLoop(once?THREE.LoopOnce:THREE.LoopRepeat,once?1:Infinity);action.clampWhenFinished=once;
        }
      }
      entries.clear();
    },
  };
  return registry;
}
