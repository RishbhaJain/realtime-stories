import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldState } from '../shared/world-state.js';
import { createActionRuntime } from '../client/scene/action-runtime.js';
import { validateActionPlan, actionsFromWorkPlan } from '../shared/action-plan.js';
import { compileWorkPlan } from '../shared/work-plan.js';
import { workQuestions } from '../shared/questions.js';
import { byId } from '../shared/catalog/index.js';

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const worldFor = () => { const w = createWorldState(); for (const [id, assetId] of [['farmer-1', 'farmer'], ['farmer-2', 'farmer'], ['apple-1', 'apple'], ['apple-2', 'apple'], ['table-1', 'coffee_table']]) w.add({ id, assetId }); return w; };
const beat = (id, type = 'dance', actor = 'farmer-1', after = []) => ({ id, type, roles: { actor }, after });

test('ownership is canonical, one hand holds one item, and snapshots preserve distinct instances', () => {
  const world = worldFor(); world.hold({ actor: 'farmer-1', item: 'apple-1', grip: identity });
  assert.throws(() => world.hold({ actor: 'farmer-1', item: 'apple-2', grip: identity }), /occupied/);
  assert.throws(() => world.hold({ actor: 'farmer-2', item: 'apple-1', grip: identity }), /already held/);
  const restored = createWorldState(world.snapshot());
  assert.equal(restored.holding('apple-1').actor, 'farmer-1'); assert.equal(restored.holding('apple-2'), null);
  const copy = restored.get('apple-1'); copy.position[0] = 300; assert.equal(restored.get('apple-1').position[0], 0);
  assert.throws(() => restored.release({ actor: 'farmer-2', item: 'apple-1', support: 'table-1' }), /current holder/);
  restored.release({ actor: 'farmer-1', item: 'apple-1', support: 'table-1' });
  assert.equal(restored.holding('apple-1'), null); assert.equal(restored.support('apple-1'), 'table-1');
});

test('seat occupancy persists beyond action completion and invalid support cycles cannot lose ownership', () => {
  const w = worldFor(); w.sit('farmer-1', 'table-1');
  assert.throws(() => w.sit('farmer-2', 'table-1'), /occupied/);
  const restored = createWorldState(w.snapshot()); assert.equal(restored.seating('farmer-1'), 'table-1');
  restored.stand('farmer-1'); restored.sit('farmer-2', 'table-1');
  w.supportItem('table-1', 'apple-1'); w.hold({ actor: 'farmer-1', item: 'apple-1', grip: identity });
  assert.throws(() => w.release({ actor: 'farmer-1', item: 'apple-1', support: 'table-1' }), /cycle/);
  assert.equal(w.holding('apple-1').actor, 'farmer-1');
});

test('pace updates reach the running controller without a reload or replay', async () => {
  let prepared = 0, pace = 1;
  const runtime = createActionRuntime({ world: worldFor(), prepare: async () => { prepared++; return { tick() {}, update(parameters) { pace = parameters.pace; } }; } });
  runtime.submit([beat('a')]); await runtime.settle();
  runtime.submit([{ ...beat('a'), parameters: { pace: 2 } }]);
  assert.equal(prepared, 1); assert.equal(pace, 2); assert.equal(runtime.records[0].phase, 'running');
});

test('persistent Jev options add place/stand and actual scene surfaces while the legacy questions stay compatible', () => {
  const cast = ['farmer', 'apple', 'dining_table'];
  const old = workQuestions(byId.get('farmer'), cast), current = workQuestions(byId.get('farmer'), cast, { persistent: true });
  assert.equal(old['farmer.work'].criteria.place, undefined);
  assert.ok(current['farmer.work'].criteria.place && current['farmer.work'].criteria.stand);
  assert.equal(current['farmer.work_destination'].criteria.dining_table, byId.get('dining_table').label);
  assert.equal(current['farmer.work_destination'].criteria.crate, undefined);
});

test('an unrelated tree state cannot change a running pickup identity or make chopping imply falling', () => {
  const world = worldFor(); world.add({ id: 'tree-1', assetId: 'oak_tree' });
  const scene = { subjects: ['farmer', 'apple', 'coffee_table', 'oak_tree'].map(id => ({ id, count: 1, scale: 1, pace: 1 })) };
  const answers = { 'farmer.work': { choice: 'pick_up' }, 'farmer.work_target': { choice: 'apple' }, 'farmer.work_support': { choice: 'coffee_table' } };
  const resolve = id => ({ farmer: 'farmer-1', apple: 'apple-1', coffee_table: 'table-1', oak_tree: 'tree-1' })[id];
  const first = compileWorkPlan(scene, answers, { persistent: true });
  const second = compileWorkPlan(scene, { ...answers, 'oak_tree.state.posture': { choice: 'standing' } }, { persistent: true });
  assert.equal(actionsFromWorkPlan(first, resolve, 'page-0', world)[0].id, actionsFromWorkPlan(second, resolve, 'page-0', world)[0].id);
  const chop = compileWorkPlan(scene, { 'farmer.work': { choice: 'chop' }, 'farmer.work_target': { choice: 'oak_tree' }, 'oak_tree.state.posture': { choice: 'standing' } }, { persistent: true });
  assert.deepEqual(chop.requiredAssets, ['axe']); assert.equal(chop.intents[0].action, 'chop');
  const fall = compileWorkPlan(scene, { 'farmer.work': { choice: 'chop' }, 'farmer.work_target': { choice: 'oak_tree' }, 'oak_tree.state.posture': { choice: 'fallen' } }, { persistent: true });
  assert.equal(fall.intents.length, 0); assert.equal(fall.worldGoals[0].posture, 'fallen');
});

test('plans reject missing bindings, cycles, injected action names and invalid parameters before execution', () => {
  const w = worldFor();
  for (const steps of [[beat('a', '__proto__')], [beat('a', 'dance', 'absent')], [beat('a', 'dance', 'farmer-1', ['a'])], [beat('a', 'dance', 'farmer-1', ['missing'])], [{ ...beat('a'), parameters: { pace: NaN } }], [{ ...beat('a'), parameters: { file: '/arbitrary' } }]]) assert.throws(() => validateActionPlan(steps, w));
});

test('dependencies execute in order while independent actors run concurrently and same-body actions wait', async () => {
  const events = [], world = worldFor();
  const runtime = createActionRuntime({ world, prepare: async step => ({ tick: () => ({ done: true }), start() { events.push(step.id); } }) });
  runtime.submit([beat('a'), beat('b', 'nod', 'farmer-1', ['a']), beat('c', 'cry', 'farmer-2'), beat('d')]); await runtime.settle();
  assert.deepEqual(events, ['a', 'c']); runtime.tick(.1); await runtime.settle();
  assert.deepEqual(events, ['a', 'c', 'b']); runtime.tick(.1); await runtime.settle(); assert.deepEqual(events, ['a', 'c', 'b', 'd']);
  runtime.tick(.1); assert.equal(runtime.busy, false);
});

test('a repeated completed beat cannot replay and a stale revision cannot replace the queue', async () => {
  let starts = 0; const w = worldFor(), runtime = createActionRuntime({ world: w, prepare: async () => ({ start() { starts++; }, tick: () => ({ done: true }) }) });
  runtime.submit([beat('a')], 3); await runtime.settle(); runtime.tick(.1);
  runtime.submit([beat('a')], 4); await runtime.settle(); assert.equal(starts, 1);
  assert.equal(runtime.submit([beat('b')], 2), false); assert.equal(runtime.records.length, 1);
  assert.throws(() => runtime.submit([beat('a', 'cry')], 5), /different semantics/);
});

test('failed preparation releases resources and blocks dependents without blocking another actor', async () => {
  const runtime = createActionRuntime({ world: worldFor(), prepare: async step => { if (step.id === 'a') throw Error('unreachable'); return { tick: () => ({ done: true }) }; } });
  runtime.submit([beat('a'), beat('b', 'nod', 'farmer-1', ['a']), beat('c'), beat('d', 'cry', 'farmer-2')]);
  await runtime.settle(); runtime.tick(.1); await runtime.settle(); runtime.tick(.1);
  assert.deepEqual(runtime.records.map(r => r.phase), ['failed', 'blocked', 'completed', 'completed']);
});

test('cancelled async preparation cannot start and cancellation preserves achieved ownership', async () => {
  const w = worldFor(); w.hold({ actor: 'farmer-1', item: 'apple-1', grip: identity });
  let resolve, disposed = 0, started = 0;
  const runtime = createActionRuntime({ world: w, prepare: () => new Promise(r => { resolve = r; }) });
  runtime.submit([beat('a')]); await Promise.resolve(); runtime.cancel();
  resolve({ tick() {}, start() { started++; }, dispose() { disposed++; } }); await runtime.settle();
  assert.equal(disposed, 1); assert.equal(started, 0); assert.equal(w.holding('apple-1').actor, 'farmer-1');
});
