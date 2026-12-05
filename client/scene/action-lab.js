import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ACTIONS } from '../../shared/action-registry.js';
import { interpret } from '../../shared/interpret.js';
import { compileWorkPlan } from '../../shared/work-plan.js';
import { actionsFromWorkPlan } from '../../shared/action-plan.js';
import { setupLoader, loadFile } from './subject.js';
import { createActionRuntime } from './action-runtime.js';
import { createActionControllers } from './action-controllers.js';
import { createActionDemo } from './action-demo.js';

const $ = id => document.getElementById(id), canvas = $('scene');
const renderer = new THREE.WebGPURenderer({ canvas, antialias: true }); await renderer.init(); renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
setupLoader(renderer);
const scene = new THREE.Scene(); scene.background = new THREE.Color('#263e36');
const pmrem = new THREE.PMREMGenerator(renderer), environment = pmrem.fromScene(new RoomEnvironment(), .04).texture; scene.environment = environment;
const camera = new THREE.PerspectiveCamera(43, 1, .05, 100); camera.position.set(8, 5, 8);
const orbit = new OrbitControls(camera, canvas); orbit.target.set(.2, .8, -.3); orbit.enableDamping = true; orbit.update();
scene.add(new THREE.HemisphereLight(0xf5fff3, 0x4b6450, 2)); const sun = new THREE.DirectionalLight(0xffefcf, 3); sun.position.set(3, 7, 3); scene.add(sun);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color: '#69806a', roughness: 1 })); ground.rotation.x = -Math.PI / 2; ground.position.y = -.01; scene.add(ground);
let demo, runtime, generation = 0, occurrence = 0, loading = false, lastDebug = 0, ended = false;
const loadCache = new Map(), load = file => { if (!loadCache.has(file)) loadCache.set(file, loadFile(file)); return loadCache.get(file); };
for (const [type, action] of Object.entries(ACTIONS)) if (action.family === 'clip') $('action').add(new Option(action.description, type));
for (const [type, action] of Object.entries(ACTIONS)) if (action.family === 'move') $('movement').add(new Option(action.description, type));
function status(message) { $('status').textContent = message; }
function available(value) { for (const button of document.querySelectorAll('button')) button.disabled = !value; }
function event(info) {
  if (info.phase === 'running') status(`Playing ${info.type.replaceAll('_', ' ')}…`);
  if (['completed', 'failed', 'blocked', 'cancelled'].includes(info.phase)) {
    const item = document.createElement('li'); item.textContent = `${info.type.replaceAll('_', ' ')} · ${info.phase}${typeof info.detail === 'string' ? ': ' + info.detail : ''}`; $('events').append(item);
    while ($('events').children.length > 16) $('events').firstElementChild.remove();
    status(info.phase === 'completed' ? 'Action completed. Choose what happens next.' : item.textContent);
  }
}
async function reset() {
  if (loading) return;
  loading = true; generation++; available(false); runtime?.dispose(); demo?.dispose(); demo = runtime = null; $('events').replaceChildren(); status('Loading the scene…');
  try {
    const next = await createActionDemo({ load, root: scene });
    if (ended) { next.dispose(); return; }
    demo = next;
    runtime = createActionRuntime({ world: demo.world, prepare: createActionControllers({ registry: demo.registry, load }), onEvent: event });
    status(`${Object.keys(ACTIONS).length} registered actions. Ready to play.`); available(true);
  } catch (error) { status('Could not load the preview: ' + error.message); $('reset').disabled = false; }
  finally { loading = false; }
}
function submit(steps) {
  if (!runtime) return;
  try { runtime.submit(steps); }
  catch (error) { status(error.message); }
}
const beat = (id, type, roles, after = [], parameters = {}) => ({ id, type, roles, after, parameters });
const actor = 'farmer-1', item = 'apple-1';
$('sequence').onclick = () => {
  const prefix = `sequence-${++occurrence}`, grasp = `${prefix}:grasp`, celebrate = `${prefix}:celebrate`;
  const holding = demo.world.holding(item);
  const steps = holding ? [] : [beat(grasp, 'pick_up', { actor, item })];
  steps.push(beat(celebrate, 'celebrate', { actor }, holding ? [] : [grasp]));
  steps.push(beat(`${prefix}:place`, 'place', { actor, item, support: 'dining-table-1' }, [celebrate])); submit(steps);
};
$('pickup').onclick = () => submit([beat(`pickup-${++occurrence}`, 'pick_up', { actor, item })]);
$('place').onclick = () => submit([beat(`place-${++occurrence}`, 'place', { actor, item, support: 'dining-table-1' })]);
$('play').onclick = () => submit([beat(`motion-${++occurrence}`, $('action').value, { actor })]);
$('sit').onclick = () => submit([beat(`sit-${++occurrence}`, 'sit', { actor, target: 'chair-1' })]);
$('stand').onclick = () => submit([beat(`stand-${++occurrence}`, 'stand', { actor })]);
$('chop').onclick = () => submit([beat(`chop-${++occurrence}`, 'chop', { actor, target: 'oak-1', tool: 'axe-1' })]);
$('move').onclick = () => submit([beat(`move-${++occurrence}`, $('movement').value, { actor, target: $('destination').value })]);
$('fall').onclick = () => submit([beat(`fall-${++occurrence}`, 'tree_posture', { target: 'oak-1' }, [], { posture: 'fallen' })]);
$('restore').onclick = () => submit([beat(`restore-${++occurrence}`, 'tree_posture', { target: 'oak-1' }, [], { posture: 'standing' })]);
$('cancel').onclick = () => runtime.cancel(); $('reset').onclick = reset;
$('interpret').onclick = async () => {
  const session = generation, id = ++occurrence; $('interpret').disabled = true; status('Interpreting the instruction…');
  try {
    const response = await fetch('/api/scene', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page: $('story').value, active: [...new Set(demo.world.list().map(e => e.assetId))], work: true,persistent:true }) });
    const body = await response.json(); if (session !== generation) return; if (!response.ok) throw Error(body.error ?? 'Interpretation failed.');
    const work = compileWorkPlan(interpret(body.answers), body.answers,{persistent:true});
    submit(actionsFromWorkPlan(work, asset => demo.registry.resolve(asset), `jev-${id}`, demo.world));
  } catch (error) { if (session === generation) status(error.message); }
  finally { if (session === generation) $('interpret').disabled = false; }
};
const timer = new THREE.Timer(); renderer.setAnimationLoop(() => {
  timer.update(); const dt = Math.min(timer.getDelta(), .1), time = timer.getElapsed();
  const width = canvas.clientWidth, height = canvas.clientHeight, size = renderer.getSize(new THREE.Vector2());
  if (width && height && (size.x !== width || size.y !== height)) { renderer.setSize(width, height, false); camera.aspect = width / height; camera.updateProjectionMatrix(); }
  if (demo) {
    for (const subject of demo.subjects) subject.update(dt, time, { pathLength: 6, circleRadius: 4 });
    runtime.tick(dt); demo.registry.syncAttachments();
    if (time - lastDebug > .5) { $('debug').textContent = JSON.stringify({ world: demo.world.snapshot(), actions: runtime.records }, null, 2); lastDebug = time; }
  }
  orbit.update(); renderer.render(scene, camera);
});
addEventListener('pagehide', () => { ended = true; generation++; renderer.setAnimationLoop(null); runtime?.dispose(); demo?.dispose(); orbit.dispose(); ground.geometry.dispose(); ground.material.dispose(); environment.dispose(); pmrem.dispose(); renderer.dispose(); });
reset();
