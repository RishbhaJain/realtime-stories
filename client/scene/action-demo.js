import * as THREE from 'three';
import { byId, HUMANOID_ACTIONS, HUMANOID_SOURCES } from '../../shared/catalog/index.js';
import { createWorldState } from '../../shared/world-state.js';
import { createEntityRegistry } from './entity-registry.js';
import { Subject } from './subject.js';
import { describeRig, retarget } from './retarget.js';

// An explicit offline fixture, not rules translating story words into scenes.
export async function createActionDemo({ load, root }) {
  const world = createWorldState(), registry = createEntityRegistry({ world }), subjects = [];
  const items = [
    ['farmer-1', 'farmer', [0, 0, -2]], ['apple-1', 'apple', [0, 0, 0]],
    ['coffee-table-1', 'coffee_table', [0, 0, 0]], ['dining-table-1', 'dining_table', [3, 0, 0]],
    ['crate-1', 'crate', [3, 0, 2]], ['chair-1', 'wooden_chair', [-3, 0, 1]],
    ['oak-1', 'oak_tree', [4, 0, -3]], ['axe-1', 'axe', [4, 0, -2]], ['lemon-1', 'lemon', [-3, 0, 3]],
  ];
  try {
    for (const [id, assetId, position] of items) {
      const def = byId.get(assetId), form = def.forms ? 'summer' : null;
      const gltf = await load(def.forms ? def.forms[form].file : def.file), clips = [];
      if (def.actions === 'humanoid') {
        const target = describeRig(gltf, def.rig, def.rest);
        for (const [name, spec] of Object.entries(HUMANOID_ACTIONS)) {
          const source = HUMANOID_SOURCES[spec.from], animations = await load(source.file ?? byId.get(source.subject).file);
          clips.push(Object.assign(retarget(animations.animations.find(c => c.name === spec.clip), describeRig(animations, source.rig, source.rest), target), { name }));
        }
      }
      const subject = new Subject(def, gltf, clips, form); subject.addInstance(); subjects.push(subject); root.add(subject.root);
      subject.instances[0].grow = 1; subject.state.scale = 1; subject.home.fromArray(position);
      Object.assign(subject.state, { x: position[0], y: position[1], z: position[2] });
      subject.instances[0].pivot.position.fromArray(position); subject.instances[0].pivot.scale.setScalar(1);
      subject.plan.clips = def.actions === 'humanoid' ? { idle: 1 } : {}; subject.state.clips = { ...subject.plan.clips };
      registry.bind(subject, 0, id);
    }
    const y = registry.bounds('coffee-table-1').max.y;
    registry.setPosition('apple-1', new THREE.Vector3(0, y, 0));
    registry.get('apple-1').subject.home.y = y; registry.get('apple-1').subject.state.y = y;
    world.supportItem('apple-1', 'coffee-table-1');
    return { world, registry, subjects, dispose() { registry.reset(); for (const subject of subjects) { subject.root.removeFromParent(); subject.dispose(); } } };
  } catch (error) { registry.reset(); for (const subject of subjects) { subject.root.removeFromParent(); subject.dispose(); } throw error; }
}
