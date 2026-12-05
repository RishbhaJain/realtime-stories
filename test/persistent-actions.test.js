import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { byId, HUMANOID_ACTIONS, HUMANOID_SOURCES } from '../shared/catalog/index.js';
import { createWorldState } from '../shared/world-state.js';
import { createActionRuntime } from '../client/scene/action-runtime.js';
import { createEntityRegistry } from '../client/scene/entity-registry.js';
import { createActionControllers } from '../client/scene/action-controllers.js';
import { createActionDemo } from '../client/scene/action-demo.js';
import { createPersistentStory } from '../client/scene/persistent-story.js';
import { compileWorkPlan } from '../shared/work-plan.js';
import { Subject } from '../client/scene/subject.js';
import { describeRig, retarget } from '../client/scene/retarget.js';
import { loadModel } from './helpers/load-model.js';

const cache = new Map(), load = file => { if (!cache.has(file)) cache.set(file, loadModel(file)); return cache.get(file); };
async function subject(id) {
  const def = byId.get(id), form = def.forms ? 'summer' : null, gltf = await load(def.forms ? def.forms[form].file : def.file), clips = [];
  if (def.actions === 'humanoid') for (const name of ['idle', 'walk', 'pick_up', 'carry', 'chop', 'sit', 'dance', 'celebrate']) {
    const spec = HUMANOID_ACTIONS[name], source = HUMANOID_SOURCES[spec.from], animations = await load(source.file);
    clips.push(Object.assign(retarget(animations.animations.find(c => c.name === spec.clip), describeRig(animations, source.rig, source.rest), describeRig(gltf, def.rig, def.rest)), { name }));
  }
  const result = new Subject(def, gltf, clips, form); result.addInstance(); result.instances[0].pivot.scale.setScalar(1); result.state.scale = 1; return result;
}
async function fixture() {
  const world = createWorldState(), registry = createEntityRegistry({ world }), root = new THREE.Group(), subjects = {};
  for (const [id, asset] of [['farmer-1', 'farmer'], ['apple-1', 'apple'], ['apple-2', 'apple'], ['source-1', 'coffee_table'], ['destination-1', 'dining_table']]) {
    subjects[id] = await subject(asset); root.add(subjects[id].root); registry.bind(subjects[id], 0, id);
  }
  registry.setPosition('source-1', new THREE.Vector3(0, 0, 0));
  registry.setPosition('destination-1', new THREE.Vector3(3, 0, 0));
  registry.setPosition('farmer-1', new THREE.Vector3(0, 0, -2));
  registry.setPosition('apple-1', new THREE.Vector3(0, registry.bounds('source-1').max.y, 0));
  registry.setPosition('apple-2', new THREE.Vector3(-3, 0, 2));
  const runtime = createActionRuntime({ world, prepare: createActionControllers({ registry, load }) });
  return { world, registry, root, subjects, runtime, dispose() { runtime.dispose(); registry.reset(); for (const s of Object.values(subjects)) s.dispose(); } };
}
async function run(runtime, registry, limit = 600) {
  for (let n = 0; n < limit && runtime.busy; n++) { await runtime.settle(); runtime.tick(.05); registry.syncAttachments(); }
  assert.equal(runtime.busy, false, 'action sequence terminates');
  assert.ok(runtime.records.every(r => r.phase === 'completed'), JSON.stringify(runtime.records));
}

test('real assets: pickup, celebrate, carry/place and withdrawal retain original instances and leave another apple untouched', async () => {
  const f = await fixture();
  try {
    const refs = f.registry.list().map(e => e.instance), untouched = f.registry.position('apple-2').clone();
    f.runtime.submit([
      { id: 'grasp', type: 'pick_up', roles: { actor: 'farmer-1', item: 'apple-1' } },
      { id: 'celebrate', type: 'celebrate', roles: { actor: 'farmer-1' }, after: ['grasp'], parameters: { duration: .3 } },
      { id: 'place', type: 'place', roles: { actor: 'farmer-1', item: 'apple-1', support: 'destination-1' }, after: ['celebrate'] },
    ]);
    await run(f.runtime, f.registry);
    f.registry.list().forEach((e, i) => assert.equal(e.instance, refs[i]));
    assert.equal(f.world.holding('apple-1'), null); assert.equal(f.world.support('apple-1'), 'destination-1');
    assert.ok(Math.abs(f.registry.bounds('apple-1').min.y - f.registry.bounds('destination-1').max.y) <= .03);
    assert.ok(f.registry.position('apple-2').distanceTo(untouched) < 1e-9);
  } finally { f.dispose(); }
});

test('browser fixture: the shared scene executes pickup/place and existing sitting and strike profiles on persistent meshes', async () => {
  for (const type of ['sequence', 'sit', 'chop']) {
    const demo = await createActionDemo({ load, root: new THREE.Group() });
    const runtime = createActionRuntime({ world: demo.world, prepare: createActionControllers({ registry: demo.registry, load }) });
    try {
      const steps = type === 'sequence' ? [
        { id: 'a', type: 'pick_up', roles: { actor: 'farmer-1', item: 'apple-1' } },
        { id: 'b', type: 'place', roles: { actor: 'farmer-1', item: 'apple-1', support: 'dining-table-1' }, after: ['a'] },
      ] : [{ id: 'a', type, roles: type === 'sit' ? { actor: 'farmer-1', target: 'chair-1' } : { actor: 'farmer-1', target: 'oak-1', tool: 'axe-1' } }];
      runtime.submit(steps); await run(runtime, demo.registry);
      if (type === 'chop') assert.equal(demo.world.holding('axe-1').actor, 'farmer-1');
      if (type === 'sit') {
        assert.equal(demo.world.seating('farmer-1'), 'chair-1');
        runtime.submit([{ id: 'stand', type: 'stand', roles: { actor: 'farmer-1' } }]); await run(runtime, demo.registry);
        assert.equal(demo.world.seating('farmer-1'), null);
        assert.ok(Math.abs(demo.registry.position('farmer-1').y) < 1e-9);
      }
    } finally { runtime.dispose(); demo.dispose(); }
  }
});

test('real assets: occupied hands decline a second pickup without losing the first prop', async () => {
  const f = await fixture();
  try {
    f.runtime.submit([{ id: 'a', type: 'pick_up', roles: { actor: 'farmer-1', item: 'apple-1' } }]); await run(f.runtime, f.registry);
    const grip = f.world.holding('apple-1');
    f.runtime.submit([{ id: 'b', type: 'pick_up', roles: { actor: 'farmer-1', item: 'apple-2' } }]); await f.runtime.settle();
    assert.equal(f.runtime.records.at(-1).phase, 'failed'); assert.deepEqual(f.world.holding('apple-1'), grip);
  } finally { f.dispose(); }
});

test('real assets: unreachable ground pickup reports failure without attaching or moving the item', async () => {
  const f = await fixture();
  try {
    const before = f.registry.position('apple-2');
    f.runtime.submit([{ id: 'a', type: 'pick_up', roles: { actor: 'farmer-1', item: 'apple-2' } }]); await f.runtime.settle();
    assert.equal(f.runtime.records[0].phase, 'failed'); assert.equal(f.world.holding('apple-2'), null);
    assert.ok(f.registry.position('apple-2').distanceTo(before) < 1e-9);
  } finally { f.dispose(); }
});

test('the normal Subject update cannot overwrite a controlled pose, and cancellation freezes a held item', async () => {
  const f = await fixture();
  try {
    f.runtime.submit([{ id: 'pickup', type: 'pick_up', roles: { actor: 'farmer-1', item: 'apple-1' } }]); await run(f.runtime, f.registry);
    f.runtime.submit([{ id: 'dance', type: 'dance', roles: { actor: 'farmer-1' } }]); await f.runtime.settle(); f.runtime.tick(.1);
    const actor = f.registry.position('farmer-1'), apple = f.registry.position('apple-1'); f.runtime.cancel();
    for (let n = 0; n < 30; n++) { for (const subject of Object.values(f.subjects)) subject.update(.05, n * .05, { pathLength: 6, circleRadius: 4 }); f.registry.syncAttachments(); }
    assert.ok(f.registry.position('farmer-1').distanceTo(actor) < 1e-9); assert.ok(f.registry.position('apple-1').distanceTo(apple) < 1e-9);
    const hand = f.registry.bone('farmer-1', 'rightHand'), actual = hand.matrixWorld.clone().invert().multiply(f.registry.get('apple-1').instance.pivot.matrixWorld), grip = new THREE.Matrix4().fromArray(f.world.holding('apple-1').grip);
    actual.elements.forEach((value, i) => assert.ok(Math.abs(value - grip.elements[i]) < 1e-9));
  } finally { f.dispose(); }
});

test('the storybook bridge reuses live subjects across typed pickup and place updates', async () => {
  const demo = await createActionDemo({ load, root: new THREE.Group() }); let tick;
  const stage = { setPersistentActions() {}, setActionTick(fn) { tick = fn; }, actionSubjects: () => demo.subjects, actionGroundAt: () => 0 };
  const bridge = createPersistentStory({ stage, load });
  const scene = { subjects: demo.subjects.map(s => ({ id: s.def.id, clips: {}, count: 1, scale: 1, pace: 1 })) };
  const choice = value => ({ choice: value });
  const pickup = compileWorkPlan(scene, { 'farmer.work': choice('pick_up'), 'farmer.work_target': choice('apple'), 'farmer.work_support': choice('coffee_table') }, { persistent: true });
  try {
    bridge.scene('indoors'); await bridge.apply(pickup, { scene, scope: 'page-0' });
    for (let n = 0; n < 400 && bridge.runtime.busy; n++) { await bridge.runtime.settle(); tick(.05); }
    assert.ok(bridge.world.holding('apple:1'), JSON.stringify({state:bridge.state,records:bridge.runtime.records}));
    assert.equal(bridge.world.holding('apple:1').actor, 'farmer:1');
    const actor = demo.subjects[0].instances[0];
    const place = compileWorkPlan(scene, { 'farmer.work': choice('place'), 'farmer.work_target': choice('apple'), 'farmer.work_destination': choice('dining_table') }, { persistent: true });
    await bridge.apply(place, { scene, scope: 'page-1' });
    for (let n = 0; n < 400 && bridge.runtime.busy; n++) { await bridge.runtime.settle(); tick(.05); }
    assert.ok(bridge.runtime.records.every(r => r.phase === 'completed'), JSON.stringify(bridge.runtime.records));
    assert.equal(demo.subjects[0].instances[0], actor); assert.equal(bridge.world.support('apple:1'), 'dining_table:1');
  } finally { bridge.clear(); demo.dispose(); }
});

test('explicit tree posture goals change the original tree and repeat without accumulating rotation', async () => {
  const demo = await createActionDemo({ load, root: new THREE.Group() }), r = demo.registry;
  const runtime = createActionRuntime({ world: demo.world, prepare: createActionControllers({ registry: r, load }) });
  try {
    const tree = r.get('oak-1').instance.pivot, standing = tree.quaternion.clone();
    for (const [id, posture] of [['a', 'fallen'], ['b', 'fallen'], ['c', 'standing']]) {
      runtime.submit([{ id, type: 'tree_posture', roles: { target: 'oak-1' }, parameters: { posture } }]); await run(runtime, r);
      assert.equal(demo.world.get('oak-1').state.posture, posture); assert.equal(r.get('oak-1').instance.pivot, tree);
      if (posture === 'fallen') assert.ok(Math.abs(tree.quaternion.angleTo(standing) - Math.PI / 2) < .01);
    }
    assert.ok(tree.quaternion.angleTo(standing) < 1e-8);
  } finally { runtime.dispose(); demo.dispose(); }
});

test('following tracks a moving target while retaining a measured hand grip', async () => {
  const f = await fixture();
  try {
    f.runtime.submit([{ id: 'pickup', type: 'pick_up', roles: { actor: 'farmer-1', item: 'apple-1' } }]); await run(f.runtime, f.registry);
    const start = f.registry.position('farmer-1');
    f.registry.setPosition('apple-2', new THREE.Vector3(0, 0, -4), Math.PI);
    f.runtime.submit([{ id: 'follow', type: 'follow', roles: { actor: 'farmer-1', target: 'apple-2' }, parameters: { duration: 1 } }]); await f.runtime.settle();
    for (let n = 0; n < 25; n++) { const target = f.registry.position('apple-2'); target.z -= .03; f.registry.setPosition('apple-2', target); f.runtime.tick(.05); f.registry.syncAttachments(); }
    assert.equal(f.runtime.records.at(-1).phase, 'completed', JSON.stringify(f.runtime.records));
    assert.ok(f.registry.position('farmer-1').distanceTo(start) > .7); assert.equal(f.world.holding('apple-1').actor, 'farmer-1');
  } finally { f.dispose(); }
});
