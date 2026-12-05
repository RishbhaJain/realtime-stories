import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { byId } from '/shared/catalog/index.js';
import { sure } from '/shared/interpret.js';
import { Subject, setupLoader, prefetch } from './subject.js';
import {updateInteractions} from './interaction.js';
import {continuingParticipants, layoutSubjects} from './layout.js';
import { LIGHT_PRESETS, SUN_LUX, moonPhase, SHOT_PRESETS, SHOT_FLOOR, SHOT_REACH, LENS_FOV, GRADE_TINTS, blendPresets, blendColors, motionUniforms } from './effects.js';
import { createPost } from './post.js';
import { Sky, generateStarCatalog } from '@pmndrs/sky';
import { createParticles } from './particles.js';
import { createRain } from './rain.js';
import { DEFAULT_WIND } from 'threejs-water';
import { createPlace } from './place.js';
import { createIntro, INTRO_VIEW, CLOSE_VIEW } from './intro.js';

const damp = THREE.MathUtils.damp;
const STUDIO_BACKDROP = new THREE.Color(0x3b424b);
const PROP_LIGHTS = 4;
const SPOT_LUX = 3;
// Camera azimuth for each side (0 looks from +Z, the front); key-light azimuth relative to the camera.
const CAMERA_AZIMUTH = { front: .18, left: -Math.PI / 2, right: Math.PI / 2, behind: Math.PI, over_shoulder: Math.PI };
const LIGHT_AZIMUTH = { front: .45, side: Math.PI / 2, back: Math.PI, top: .64, unspecified: .64 };
// Camera steadiness: another subject becomes the main one only when it outranks the
// current one by MAIN_MARGIN; a framing change larger than CUT (share of the viewing
// distance, in one frame) is a cut, taken once the framing has held for SETTLE seconds;
// a new page's framing waits up to CAST_WAIT seconds for its cast to load.
const SKY_EXPOSURE = 24;
// The sky's blue: @pmndrs/sky's Rayleigh scattering per km (red, green, blue). Earth's is
// (5.802e-3, 13.558e-3, 33.1e-3). Far less red and green (and less in all, so the horizon doesn't
// wash out white) is a deep storybook blue; sunsets stay golden.
const SKY_RAYLEIGH = [.8e-3, 5e-3, 35e-3];
const MAIN_MARGIN = .15, CUT = .12, SETTLE = .35, CAST_WAIT = 6;
// The camera eases toward a new framing at this rate (per second); on a follow it also
// moves with the subject at the subject's own speed, so it keeps pace however fast.
const CAMERA_EASE = 2;
const DRAFT = [.1, .3, 2];  // how deep water a floating model needs: this share of its height, within these metres
const draft = height => THREE.MathUtils.clamp(DRAFT[0] * height, DRAFT[1], DRAFT[2]);
// An orbit turns this far round the scene (radians, about 70°), easing in and out like the push-in.
const ORBIT_ARC = 1.2;
// The sun's shadows reach at least this far (metres) each way round the stage, so the trees and
// buildings round it cast them too; SHADOW_MAP pixels across keep them sharp at that size.
const SHADOW_REACH = 50, SHADOW_MAP = 4096;
const EXPOSURE = .87;  // all light presets' exposure scaled by this
// Rain, snow and hail are sized for a camera this far (metres) from what it looks at; from
// farther away they grow with the distance (area, drops and fall speed), so a wide shot
// still shows them as it would a close one (rain.js, particles.js).
const WEATHER_NEAR = 10;
// Fog (the sky's own, sky-coloured): metres seen through clear air and through the densest fog;
// the height the air thins over (metres: high haze, and low mist lying on the ground); ground
// mist's density at full mist (per km: half-hides the ground 20 m off).
const FAR_SIGHT = 10000, NEAR_SIGHT = 12, HAZE_HEIGHT = 300, MIST_HEIGHT = 1.2, MIST = 35;
// Stars (the sky's own) for a storybook sky: brightness at a sure stars answer, blur (pixels: small,
// soft stars are a wide blur, dim, as the package grows bright stars' blur up to 4×), how much darker
// than them the sky must be before they show, how much fainter the faint ones are (1 true to life,
// lower evens them out), how much they twinkle (0–1; most near the horizon) and the Milky Way's glow.
// Package defaults 1, .7, 40, .75, .25, .25.
const STARS = { intensity: 4, size: 1.5, contrast: 2, magnitudeContrast: .5, twinkle: .6, milkyWay: 0 };
// The Milky Way is off (milkyWay 0), so the sky gets a blank map (its `milkyWayTexture` option)
// rather than drawing its own procedural one (~0.1 s) the first time stars show.
const NO_MILKY_WAY = Object.assign(new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType), { needsUpdate: true });
// STAR_COUNT white stars spread evenly over the sky: the package's catalog (brightnesses and the
// bright named stars) with its faint stars, which it crowds along the Milky Way, moved to even places,
// and every star's tone (0 warm, 1 cool; past 1 bluer still) at STAR_TONE: white once the air has
// dimmed their blue (the sky's strong blue scattering yellows starlight).
const STAR_COUNT = 28000, STAR_TONE = 1.8;
function evenStars() {
  const catalog = generateStarCatalog({ count: STAR_COUNT }), direction = new THREE.Vector3();
  for (let i = 0; i < STAR_COUNT; i++) catalog.directions.set(direction.randomDirection().toArray(), i * 3);
  catalog.tones.fill(STAR_TONE);
  return catalog;
}
// The night sky's colour (the moonlight's sky grade, @pmndrs/sky): near black overhead, deep blue
// at the horizon (the package's #0b1836 and #243e67 are a bright navy).
const NIGHT_SKY = { zenith: '#020308', horizon: '#0a1428' };
// The reader can fly the camera: arrows or WASD move along the ground, Space or E rises,
// Shift or Q sinks (FLY_SPEED m/s, faster the higher it flies).
const FLY_KEYS = { forward: ['ArrowUp', 'KeyW'], back: ['ArrowDown', 'KeyS'], left: ['ArrowLeft', 'KeyA'], right: ['ArrowRight', 'KeyD'], up: ['Space', 'KeyE'], down: ['ShiftLeft', 'ShiftRight', 'KeyQ'] };
const FLY_SPEED = 4;
// However it moves (flying, dragging, zooming, or the automatic framing easing between shots),
// the camera stays CLEARANCE metres above the ground or water within CLEARANCE_REACH of it,
// so the near plane never cuts into a slope; what it looks at stays TARGET_CLEARANCE above it.
const CLEARANCE = .3, CLEARANCE_REACH = .5, TARGET_CLEARANCE = .05;
// Resolution follows the frame rate: while frames take longer than SLOW_FRAME seconds it
// steps down toward one pixel per screen point, and back up (to at most 2) once they are
// quicker than FAST_FRAME. A step up waits RAISE_WAIT seconds after a step down.
const SLOW_FRAME = 1 / 45, FAST_FRAME = 1 / 58, RESOLUTION_STEP = .25, RESOLUTION_WAIT = 1.5, RAISE_WAIT = 10;
// The circular mean of the camera side answers (0 looks from +Z, the front).
function sideAzimuth(sides) {
  let x = 0, z = 0;
  for (const [side, w] of Object.entries(sides)) { x += w * Math.sin(CAMERA_AZIMUTH[side]); z += w * Math.cos(CAMERA_AZIMUTH[side]); }
  return Math.atan2(x, z);
}

/*
 * The live scene. apply(plan) sets targets from interpret(); every frame the
 * lights, fog, weather, sky, ground, particles, subjects and camera ease toward
 * those targets, and the finishing effects draw the frame.
 */
export async function createStage(canvas) {
  // three.js's WebGPU renderer (WebGL 2 where the browser has no WebGPU).
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true });
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  setupLoader(renderer);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, .05, 3000);
  camera.position.set(0, 1.6, 7);
  const orbit = new OrbitControls(camera, canvas);
  orbit.enableDamping = true;
  // Dragging grabs the world: the view under the cursor follows it (drag down to look up).
  orbit.rotateSpeed = -1;
  orbit.maxPolarAngle = Math.PI * .52;
  orbit.target.set(0, .9, 0);
  // A view the reader moves with the mouse (position, aim and lens) stays until a different page is shown.
  // Until the reader asks for the automatic camera back (`followCamera`).
  let shown = null, held = null, onHold = () => {};
  const hold = next => { if (!held !== !next) onHold(!!next); held = next; };
  orbit.addEventListener('start', () => hold(shown ?? {}));
  // Keys fly the camera while no text box has focus (click the scene to leave the page's text).
  const keys = new Set(), flying = Object.values(FLY_KEYS).flat();
  const typing = event => event.target.closest?.('input, textarea, select, [contenteditable]') || event.metaKey || event.ctrlKey || event.altKey;
  addEventListener('keydown', event => {
    if (!flying.includes(event.code) || typing(event)) return;
    keys.add(event.code);
    event.preventDefault();
  });
  addEventListener('keyup', event => keys.delete(event.code));
  addEventListener('blur', () => keys.clear());
  const ahead = new THREE.Vector3(), across = new THREE.Vector3(), step = new THREE.Vector3();
  function fly(dt) {
    const pressed = name => FLY_KEYS[name].some(code => keys.has(code)) ? 1 : 0;
    camera.getWorldDirection(ahead).setY(0).normalize();
    across.crossVectors(ahead, camera.up).normalize();
    step.copy(ahead).multiplyScalar(pressed('forward') - pressed('back')).addScaledVector(across, pressed('right') - pressed('left'));
    step.y = pressed('up') - pressed('down');
    if (!step.lengthSq()) return;
    hold(shown ?? {});
    const above = camera.position.y - place.heightAt(camera.position.x, camera.position.z);
    step.normalize().multiplyScalar(FLY_SPEED * Math.max(1, above / 5) * dt);
    camera.position.add(step);
    orbit.target.add(step);
    const floor = cameraFloor(camera.position);
    if (camera.position.y < floor) { orbit.target.y += floor - camera.position.y; camera.position.y = floor; }
  }
  // The lowest height the camera may have at a point: the highest ground or water near it, plus CLEARANCE.
  const cameraFloor = ({ x, z }) => {
    let top = place.heightAt(x, z);
    for (let i = 0; i < 4; i++) top = Math.max(top, place.heightAt(x + CLEARANCE_REACH * Math.cos(i * Math.PI / 2), z + CLEARANCE_REACH * Math.sin(i * Math.PI / 2)));
    return top + CLEARANCE;
  };
  // Lifts the aim and then the camera above the ground, keeping the aim (the orbit reads both next frame).
  function keepAboveGround() {
    const aim = place.heightAt(orbit.target.x, orbit.target.z) + TARGET_CLEARANCE;
    if (orbit.target.y < aim) orbit.target.y = aim;
    const floor = cameraFloor(camera.position);
    if (camera.position.y >= floor) return;
    camera.position.y = floor;
    camera.lookAt(orbit.target);
  }
  const pmrem = new THREE.PMREMGenerator(renderer);
  const studio = pmrem.fromScene(new RoomEnvironment(), .04).texture;
  scene.environment = studio;
  scene.background = STUDIO_BACKDROP.clone();
  // The sky outdoors (@pmndrs/sky): the background, and soft light from it on the models
  // (its environment map, at the light preset's `environment` strength).
  // Its exposure (the package's default is 40) sets how bright the sky, its sunlight and its light
  // on the models are: lower is a deeper blue and a softer sun.
  const sky = new Sky(renderer, { exposure: SKY_EXPOSURE, atmosphere: { rayleighScattering: SKY_RAYLEIGH }, sunDirection: { elevation: 50, azimuth: 0, raw: true } });
  sky.attach(scene, { background: false, environment: false });
  sky.compileAsync().catch(error => console.error('Could not prepare the sky', error));
  const skyShown = { sun: NaN, azimuth: NaN, haze: NaN, disc: null, outdoors: false, stars: 0, fog: '' };
  // The finishing effects, and over the picture the sky's fog (outdoors only).
  const post = createPost(renderer, scene, camera, sky);

  // Lights: the sun (key), sky fill, a spotlight for the
  // main subject, and a fixed pool of point lights for switched-on props (a fixed
  // count, because adding lights recompiles every material); the first, the
  // brightest prop's, casts shadows too.
  // The key is the sky's sunlight (@pmndrs/sky): it follows the sky's sun and takes its colour
  // and strength from the sky, dimmer and redder as the sun sets, out once it has set; the light
  // preset scales and tints it. At night outdoors the sky's moonlight (a moon in the sky, its
  // light and a night fill) takes over, its phase from the moon answer. It stays in the scene,
  // dark indoors: adding or removing a light changes every material's shader, so all would recompile.
  const sunlight = sky.createSun({ physical: true, castShadow: true, shadowMapSize: SHADOW_MAP, shadowNormalBias: .02, target: new THREE.Object3D() });
  const key = sunlight.light;
  // A storybook night: a dark sky (its glow, `skyBrightness`, below the package's default 1) over a
  // moonlit scene (overall `intensity`, default 1, and the moon's directional light, `moonIntensity`,
  // default 1.2, light it like a dim sun); the night fill stays whole without a moon (`moonlessFloor`).
  const moonlight = sky.createMoonlight({ castShadow: true, intensity: 2.2, moonIntensity: 4, skyBrightness: .8, moonlessFloor: 1 });
  moonlight.grade.updateKey(0, { fill: NIGHT_SKY });
  const MOONLIGHT = moonlight.intensity;
  const fill = new THREE.HemisphereLight(0xdde8ff, 0x3a3328, .4);
  const spot = new THREE.SpotLight(0xfff4e0, 0, 14, .32, .6, 1.5);
  const propLights = Array.from({ length: PROP_LIGHTS }, () => new THREE.PointLight(0xffffff, 0, 7, 2));
  // The first always casts shadows (switching that rebuilds every material's shader); its shadow
  // map is drawn only while a prop lights it (three.js's `shadow.autoUpdate`).
  propLights[0].castShadow = true;
  propLights[0].shadow.autoUpdate = false;
  propLights[0].shadow.mapSize.set(1024, 1024);
  propLights[0].shadow.normalBias = .02;
  sunlight.attach(scene);
  moonlight.attach(scene);
  moonlight.setIntensity(0);
  scene.add(key.target, fill, spot, spot.target, ...propLights);
  // Shadow catcher for when there is no built ground: draws only shadows and writes no depth.
  const shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.ShadowMaterial({ opacity: .32, depthWrite: false }));
  shadowCatcher.rotation.x = -Math.PI / 2;
  shadowCatcher.position.y = .001;
  shadowCatcher.receiveShadow = true;
  scene.add(shadowCatcher);
  const intro = createIntro(scene);
  const particles = createParticles(scene);
  const rain = createRain(scene, renderer);
  const place = createPlace(scene, { camera, sun: key, environment: sky.environmentTexture, renderer, compile: post.compile, inTurn: post.inTurn });

  // Targets set by apply(); `now` eases toward them.
  const light = blendPresets(LIGHT_PRESETS, { day: 1 });
  const target = { light, grade: new THREE.Color(1, 1, 1), fov: 38 };
  const now = { ...blendPresets(LIGHT_PRESETS, { day: 1 }), grade: new THREE.Color(1, 1, 1), fov: 38, tilt: 0, spot: 0, glow: 0, vignette: 0, flash: 0, wind: .1, rain: 0, snow: 0, hail: 0, fog: 0, mist: 0, stars: 0 };
  const subjects = new Map();
  let persistentActions = false;
  // waveAt(x, z): the sea's wave height there (see place.js), which subjects afloat on the sea ride.
  const stage = { pathLength: 6, circleRadius: 4, extent: 4, waveAt: (x, z) => place.waveAt(x, z) };
  let plan = null, order = [], anchors = new Set();
  // A fitted interaction rig replaces the catalog copies of its participants.
  let workRoot = null, workAnchor = null, workTick = () => {}, actionTick = () => {};
  const workHidden = new Set();
  function syncWork() {
    for (const [id, subject] of subjects) if (subject?.root) subject.root.visible = !workHidden.has(id);
    const anchor = workAnchor && subjects.get(workAnchor);
    // The rig stands in for its anchor (the seat sat on), so it goes and turns where that would.
    if (workRoot && anchor?.home) { workRoot.position.set(anchor.state.x, anchor.state.y, anchor.state.z); workRoot.rotation.y = anchor.state.yaw; }
  }

  // Loads a subject (or a new form of one on stage, which then replaces the old
  // form as it shrinks away). `loading` stops a second load of the same thing.
  // Who stands aside rather than doing an interaction that failed (see standAside), and beside what.
  let aside = null;
  function asideOf(subjectPlan) {
    if (!aside?.ids.includes(subjectPlan.id) || subjectPlan.id === aside.target || !plan?.subjects.some(s => s.id === aside.target)) return subjectPlan;
    const clips = Object.fromEntries(Object.keys(subjectPlan.clips ?? {}).map(name => [name, name === 'idle' ? 1 : 0]));
    const { on, ...rest } = subjectPlan;
    return { ...rest, clips, by: { target: aside.target, side: 'right', toward: false }, faces: undefined, travel: 0 };
  }
  const retiring = [], loading = new Set();
  async function addSubject(subjectPlan) {
    const def = byId.get(subjectPlan.id), key = def.id + ':' + (subjectPlan.form ?? '');
    if (loading.has(key)) return;
    loading.add(key);
    const previous = subjects.get(def.id);
    if (!previous) subjects.set(def.id, null);
    try {
      const subject = await Subject.create(def, subjectPlan.form);
      const wanted = () => {
        const current = plan?.subjects.find(s => s.id === def.id);
        return current && (current.form ?? null) === (subjectPlan.form ?? null) ? current : null;
      };
      // It joins the scene once its shaders are compiled (one copy shows what they all need),
      // so its first frame doesn't stall.
      if (wanted()) {
        if (!subject.instances.length) subject.addInstance();
        await post.compile(subject.root);
      }
      const current = wanted();
      if (!current) { subject.dispose(); if (!subjects.get(def.id)) subjects.delete(def.id); return; }
      const old = subjects.get(def.id);
      if (old) { old.leaving = true; retiring.push(old); subject.state.scale = old.state.scale; subject.home.copy(old.home); }
      subject.setPlan(asideOf(current));
      subjects.set(def.id, subject);
      subject.root.visible = !workHidden.has(def.id);
      scene.add(subject.root);
      layout();
    } catch (error) {
      if (!subjects.get(def.id)) subjects.delete(def.id);
      console.error('Could not load', def.id, error);
    } finally { loading.delete(key); }
  }

  // `page` identifies what is shown ({ story, index }); the reader's view holds while it stays the same.
  function apply(next, page = null) {
    // A saved page may name models the catalog no longer has; they are left out.
    next = { ...next, subjects: next.subjects.filter(s => byId.has(s.id)) };
    const samePage = shown?.story === page?.story && shown?.index === page?.index;
    const continuingScene = persistentActions && shown?.story === page?.story && plan?.setting === next.setting;
    if (continuingScene) {
      const incoming = new Set(next.subjects.map(s => s.id));
      next = { ...next, subjects: [...next.subjects, ...plan.subjects.filter(s => !incoming.has(s.id))] };
    }
    if (!samePage) for (const subject of subjects.values()) if (subject) subject.interaction = null;
    anchors = continuingScene ? new Set([...subjects].filter(([, s]) => s && !s.leaving).map(([id]) => id)) : samePage ? continuingParticipants(subjects, next) : new Set();
    plan = next;
    shown = page;
    aside = null;
    if (held && (held.story !== page?.story || held.index !== page?.index)) hold(null);
    // The likeliest time of day (the answer's other options are doubt, not a mix: half
    // sunset, half day would be neither); a change of light still eases in.
    const times = next.lighting.time, time = Object.keys(times).reduce((a, b) => times[b] > times[a] ? b : a);
    target.light = blendPresets(LIGHT_PRESETS, { [time]: 1 });
    target.grade = blendColors(GRADE_TINTS, next.look.grade);
    // Lens: the score (0–1) steps through the field-of-view table.
    const lens = next.camera.lens * (LENS_FOV.length - 1), low = Math.floor(lens);
    target.fov = THREE.MathUtils.lerp(LENS_FOV[low], LENS_FOV[Math.min(low + 1, LENS_FOV.length - 1)], lens - low);
    const move = Object.entries(next.camera.move).sort((a, b) => b[1] - a[1])[0][0];
    if (move !== target.move) { target.move = move; moveStarted = clock.getElapsed(); }
    castFrom = clock.getElapsed();
    order = next.subjects.map(s => s.id);
    for (const subjectPlan of next.subjects) {
      const subject = subjects.get(subjectPlan.id);
      if (subject === undefined) addSubject(subjectPlan);
      else if (subject) {
        subject.leaving = false;
        subject.setPlan(subjectPlan);
        if (subject.def.forms && subjectPlan.form !== subject.form) addSubject(subjectPlan);
      }
    }
    for (const [id, subject] of subjects) if (subject && !order.includes(id)) subject.leaving = true;
    layout();
  }

  // Each subject stands where it fits on the land (land.js `settle`): one afloat on water,
  // the rest on dry ground. Subjects an interaction or rig holds in place keep their spot.
  let placedFor = -1;
  function layout() {
    layoutSubjects(subjects, order, stage, {anchors});
    placedFor = place.version;
    for (const subject of subjects.values()) {
      if (!subject || subject.leaving) continue;
      const pinned = subject.interaction || anchors.has(subject.def.id), floats = Boolean(subject.def.bob) && (subject.plan.afloat ?? 1) > .5;
      const spot = pinned ? null : place.settle(subject.home.x, subject.home.z, { floats, draft: draft(subject.footprint.height) });
      if (spot) subject.home.set(spot.x, 0, spot.z);
      subject.root.position.y = spot ? spot.y : place.heightAt(subject.home.x, subject.home.z);
      subject.onWater = floats && Boolean(spot);
      subject.onSea = subject.onWater && place.seaAt(spot.x, spot.z);
    }
    stage.extent = Math.max(4, ...[...subjects.values()].filter(s => s && !s.leaving).map(s => s.home.length() + Math.max(s.footprint.width, s.footprint.depth) / 2 + (s.def.travel === 'line' && !s.interaction ? (s.layoutPathLength ?? stage.pathLength) / 2 : 0)));
  }

  // Camera: fit the subjects' layout box, blended across Jev's shot distribution,
  // seen from the chosen side, then moved (follow, push in, orbit…) over time.
  // right/bottom: pixels covered by the readings panel and the composer.
  const view = { width: 1, height: 1, right: 0, bottom: 0 };
  function offsetView() {
    camera.aspect = view.width / Math.max(1, view.height);
    camera.setViewOffset(view.width, view.height, view.right / 2, view.bottom / 2, view.width, view.height);
    camera.updateProjectionMatrix();
  }
  const goal = { position: new THREE.Vector3(0, 1.6, 7), target: new THREE.Vector3(0, .9, 0), azimuth: .18, side: .18, main: null, shoulder: null, ride: new THREE.Vector3() };
  let moveStarted = 0, easeUntil = 0, castFrom = 0;
  // The last frame's framing, and when a pending cut is taken (0 for none).
  const cut = { position: new THREE.Vector3(), target: new THREE.Vector3(), at: 0 };
  const boxOf = s => {
    const p = s.footprint;
    return s.def.travel === 'circle'
      ? new THREE.Box3(new THREE.Vector3(-stage.circleRadius * .5, 0, -stage.circleRadius * .5), new THREE.Vector3(stage.circleRadius * .5, s.elevation + p.height + .5, stage.circleRadius * .5))
      : new THREE.Box3(new THREE.Vector3(s.home.x - p.width / 2, s.elevation + s.home.y, s.home.z - p.depth / 2), new THREE.Vector3(s.home.x + p.width / 2, p.height + s.home.y, s.home.z + p.depth / 2));
  };
  // Where a subject is drawn: inside the fitted rig when the rig stands in for it,
  // otherwise its laid-out footprint. Null when the rig draws it as part of another
  // (a held tool).
  const drawnBox = s => {
    if (!workHidden.has(s.def.id)) return boxOf(s);
    let part = null;
    workRoot?.traverse(node => { if (!part && node.userData.subjectId === s.def.id) part = node; });
    const box = part && new THREE.Box3().setFromObject(part);
    return box && !box.isEmpty() && Number.isFinite(box.min.x) ? box : null;
  };
  function frame(time) {
    const cam = plan?.camera ?? { shot: { medium: 1 }, side: { front: 1 }, move: { still: 1 } };
    // Circling flyers pass through the shot, so they are framed only when nothing is grounded.
    const all = [...subjects.values()].filter(s => s && !s.leaving);
    const grounded = all.filter(s => s.def.travel !== 'circle');
    const live = grounded.length ? grounded : all;
    // The main subject: the one the story is about; presence only breaks ties. The
    // current one stays until another clearly outranks it.
    const rank = s => (s.plan.focus ?? 0) + .1 * s.plan.presence;
    const ranked = [...live].sort((a, b) => rank(b) - rank(a));
    if (goal.main && ranked.includes(goal.main) && rank(ranked[0]) < rank(goal.main) + MAIN_MARGIN) ranked.splice(0, 0, ...ranked.splice(ranked.indexOf(goal.main), 1));
    const main = ranked[0] ?? null;
    const box = new THREE.Box3(), focus = (main && drawnBox(main)) ?? new THREE.Box3();
    for (const s of live) {
      const b = drawnBox(s);
      if (!b) continue;
      // Keep part of a traveller's path in view so it runs through the frame, not out of it
      // (a rig plays its own motion in place).
      if (s.def.travel === 'line' && !workHidden.has(s.def.id)) b.expandByVector(new THREE.Vector3(Math.abs(Math.sin(s.heading)), 0, Math.abs(Math.cos(s.heading))).multiplyScalar(stage.pathLength * .45 * s.state.travel));
      box.union(b);
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(-1.5, 0, -1), new THREE.Vector3(1.5, 1.8, 1));
    if (focus.isEmpty()) focus.copy(box);

    // A move plays only as far as Jev is sure of it; otherwise the camera holds still.
    const t = time - moveStarted, ease = THREE.MathUtils.smoothstep(t, 0, 12);
    const m = Object.fromEntries(Object.entries(cam.move).map(([name, w]) => [name, sure(w)]));
    // Side: the circular mean of the side answers, then orbit and pan turn it over time.
    goal.side = sideAzimuth(cam.side);
    const azimuth = goal.side + (m.orbit ?? 0) * ORBIT_ARC * ease + (m.pan ?? 0) * .4 * Math.sin(t * .2);
    const reach = 1 + (m.push_in ?? 0) * (THREE.MathUtils.lerp(1.2, .7, ease) - 1) + (m.pull_back ?? 0) * (THREE.MathUtils.lerp(.75, 1.35, ease) - 1);

    const aspect = (view.width - view.right) / Math.max(1, view.height - view.bottom), tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    goal.position.set(0, 0, 0); goal.target.set(0, 0, 0);
    let total = 0;
    for (const [name, w] of Object.entries(cam.shot)) {
      if (w < .01) continue;
      const preset = SHOT_PRESETS[name], b = preset.focus ? focus : box;
      const size = b.getSize(new THREE.Vector3()), center = b.getCenter(new THREE.Vector3());
      const visible = 1 - view.bottom / Math.max(1, view.height);
      const fit = Math.max(size.y / 2 / (tan * visible), size.x / 2 / (tan * aspect * visible), .3) * 1.3 + size.z / 2;
      let distance = fit * preset.distance * reach * SHOT_REACH;
      const look = new THREE.Vector3(center.x, b.min.y + size.y * preset.aim, center.z);
      // Keep the main subject large enough: when the whole stage would leave it too
      // small, come closer and turn toward it.
      if (preset.subject && main) {
        const own = focus.getSize(new THREE.Vector3()), near = (own.y / (2 * tan * visible * preset.subject) + own.z / 2) * reach * SHOT_REACH;
        if (near < distance) {
          look.lerp(focus.getCenter(new THREE.Vector3()).setY(focus.min.y + own.y * preset.aim), 1 - near / distance);
          distance = near;
        }
      }
      const elevation = THREE.MathUtils.degToRad(preset.elevation);
      const position = look.clone().add(new THREE.Vector3(Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.cos(azimuth) * Math.cos(elevation)).multiplyScalar(distance));
      position.y = Math.max(position.y, place.heightAt(position.x, position.z) + (preset.floor ?? SHOT_FLOOR));
      goal.position.addScaledVector(position, w); goal.target.addScaledVector(look, w); total += w;
    }
    goal.position.divideScalar(total || 1); goal.target.divideScalar(total || 1);

    // Over the shoulder: from just behind a second character, looking at the main one.
    const shoulder = cam.side.over_shoulder ?? 0;
    const other = shoulder > .01 && ranked.length > 1 ? drawnBox(ranked[1]) : null;
    goal.shoulder = other ? ranked[1] : null;
    if (goal.shoulder) {
      const at = other.getCenter(new THREE.Vector3()), to = focus.getCenter(new THREE.Vector3());
      const away = at.clone().sub(to).setY(0).normalize(), across = new THREE.Vector3(-away.z, 0, away.x);
      const position = at.clone().addScaledVector(away, 1.8 + other.getSize(new THREE.Vector3()).z / 2).addScaledVector(across, .9).setY(other.max.y);
      goal.position.lerp(position, shoulder);
      goal.target.lerp(to.setY(focus.min.y + focus.getSize(new THREE.Vector3()).y * .6), shoulder);
    }
    // Follow: aim at where the main subject actually is as it travels (a rig plays in place).
    const follow = m.follow ?? 0;
    goal.ride.set(0, 0, 0);
    if (follow > .01 && main?.instances[0] && !workHidden.has(main.def.id)) {
      goal.ride.copy(main.velocity).multiplyScalar(follow);
      const shift = main.instances[0].pivot.position.clone().setY(0).sub(main.home.clone().setY(0)).multiplyScalar(follow);
      goal.position.add(shift); goal.target.add(shift);
    }
    // Handheld: a small wandering shake.
    const shake = (m.handheld ?? 0) * .06;
    goal.position.add(new THREE.Vector3(Math.sin(time * 1.7) + Math.sin(time * 3.1), Math.sin(time * 2.3), Math.cos(time * 1.9)).multiplyScalar(shake));
    // The start screen frames its floating book, stepping back on narrow screens so it keeps about 2 m of width in view.
    // While writing the first page it moves in close on the pages, and stays there while diving through them.
    const close = intro.close;
    if (intro.active || close > 0) {
      const visibleWidth = 2 * INTRO_VIEW.position.distanceTo(INTRO_VIEW.target) * tan * (view.width - view.right) / Math.max(1, view.height);
      goal.target.copy(INTRO_VIEW.target).lerp(CLOSE_VIEW.target, close);
      goal.position.copy(INTRO_VIEW.position).sub(INTRO_VIEW.target).multiplyScalar(Math.max(1, 2 / visibleWidth)).add(INTRO_VIEW.target)
        .lerp(CLOSE_VIEW.position, close);
    }
    // The shoulder, follow and shake moves can carry the framing over higher ground.
    if (!intro.active && !(close > 0)) goal.position.y = Math.max(goal.position.y, cameraFloor(goal.position));
    goal.azimuth = azimuth;
    goal.main = main;
    return box;
  }

  // While the start screen shows, the land is made and then every shader the scene can draw is
  // compiled in the background (the sky's parts and stars, the sea, the ground, the effects),
  // indoors and outdoors (under the sky's light and background), so the first page doesn't
  // stall on them. The stars are made then too, dark, and put away once compiled (unless a
  // page has called for them meanwhile).
  const starCatalog = evenStars();
  (globalThis.requestIdleCallback ?? setTimeout)(async () => {
    try {
      await sky.enableStars({ ...STARS, milkyWayTexture: NO_MILKY_WAY, catalog: starCatalog, intensity: 0 });
      await place.prepare();
      await post.compile(scene);
      await post.compile(scene, { environment: sky.environmentTexture, background: sky.texture });
      if (!skyShown.stars) sky.disableStars();
    } catch (error) { console.error('Could not prepare the scene', error); }
  });

  new ResizeObserver(() => {
    const { width, height } = canvas.getBoundingClientRect();
    view.width = width; view.height = height;
    renderer.setSize(width, height, false);
    post.setSize(width, height);
    offsetView();
  }).observe(canvas);

  // Gives each of the brightest light-giving subjects a pool light; the rest only glow.
  // The brightest casts shadows, starting just outside its own glowing part (a light
  // inside a flame or bulb would otherwise be shadowed by it).
  function lightProps(sources) {
    const lit = sources.filter(s => s.light > .01).sort((a, b) => b.light - a.light);
    propLights.forEach((light, i) => {
      const source = lit[i];
      light.intensity = source ? 6 * source.light * source.flicker : 0;
      if (i === 0) light.shadow.autoUpdate = !!source;
      if (!source) return;
      light.position.copy(source.position);
      light.color.copy(source.color);
      if (i === 0 && Math.abs(light.shadow.camera.near - Math.max(.05, source.radius)) > 1e-3) {
        light.shadow.camera.near = Math.max(.05, source.radius);
        light.shadow.camera.updateProjectionMatrix();
      }
    });
  }

  // Lightning: bright flashes at random intervals while the answer is yes.
  let nextFlash = 0;
  function lightning(dt, time, amount) {
    if (amount > .05 && time > nextFlash) {
      now.flash = 1;
      nextFlash = time + .15 + (Math.random() < .4 ? 0 : 2 + Math.random() * 6 / amount);
    }
    now.flash = damp(now.flash, 0, 9, dt);
  }

  const sharpest = Math.min(devicePixelRatio, 2), pace = { frame: 1 / 60, changed: 0, lowered: -Infinity };
  function adaptResolution(dt, time) {
    pace.frame += (dt - pace.frame) * .05;
    if (time - pace.changed < RESOLUTION_WAIT) return;
    const ratio = renderer.getPixelRatio();
    let next = ratio;
    if (pace.frame > SLOW_FRAME) next = Math.max(1, ratio - RESOLUTION_STEP);
    else if (pace.frame < FAST_FRAME && time - pace.lowered > RAISE_WAIT) next = Math.min(sharpest, ratio + RESOLUTION_STEP);
    if (next === ratio) return;
    if (next < ratio) pace.lowered = time;
    pace.changed = time;
    renderer.setPixelRatio(next);
  }

  const clock = new THREE.Timer();
  clock.connect(document);
  const white = new THREE.Color(1, 1, 1), tint = new THREE.Color();
  // Plants' far impostors bake and shaders compile through this renderer while the scene
  // keeps drawing (place.js, post.js): each frame draws to the screen with the stage's own
  // settings, then hands back the render target, MRT and clear settings it found.
  const own = { color: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha() };
  const found = { color: new THREE.Color() };
  renderer.setAnimationLoop(() => {
    Object.assign(found, { target: renderer.getRenderTarget(), mrt: renderer.getMRT(), autoClear: renderer.autoClear, alpha: renderer.getClearAlpha() });
    renderer.getClearColor(found.color);
    renderer.setRenderTarget(null);
    renderer.setMRT(null);
    renderer.autoClear = true;
    renderer.setClearColor(own.color, own.alpha);
    try { drawFrame(); } finally {
      renderer.setRenderTarget(found.target);
      renderer.setMRT(found.mrt);
      renderer.autoClear = found.autoClear;
      renderer.setClearColor(found.color, found.alpha);
    }
  });
  function drawFrame() {
    clock.update();
    const dt = Math.min(clock.getDelta(), .1), time = clock.getElapsed();
    adaptResolution(dt, time);
    const p = plan;
    for (const field of ['keyIntensity', 'elevation', 'fill', 'exposure', 'environment', 'skySun', 'skyHaze']) now[field] = damp(now[field], target.light[field], 2.5, dt);
    for (const field of ['key', 'tint']) now[field].lerp(target.light[field], 1 - Math.exp(-2.5 * dt));
    now.grade.lerp(target.grade, 1 - Math.exp(-2.5 * dt));
    for (const [field, value] of Object.entries({ glow: p?.look.glow ?? 0, vignette: p?.look.vignette ?? 0 })) now[field] = damp(now[field], value, 2.5, dt);
    const weatherNow = { wind: p?.wind ?? .1, rain: p?.precipitation.rain ?? 0, snow: p?.precipitation.snow ?? 0, hail: p?.precipitation.hail ?? 0, fog: p?.fog.density ?? 0, mist: p?.fog.ground ?? 0, stars: p?.sky.stars ?? 0 };
    for (const [field, value] of Object.entries(weatherNow)) now[field] = damp(now[field], value, 2, dt);
    now.fov = damp(now.fov, target.fov, 2, dt);
    now.tilt = damp(now.tilt, p?.camera.tilt ?? 0, 2, dt);
    now.spot = damp(now.spot, p?.lighting.spotlight ?? 0, 3, dt);
    lightning(dt, time, p?.precipitation.lightning ?? 0);
    // Gusts: the wind rises and falls, more strongly the windier it is.
    const gust = 1 + now.wind * Math.max(0, Math.sin(time * .43) * Math.sin(time * 1.3 + 1)) * 1.5;
    motionUniforms.uTime.value = time;
    motionUniforms.uWind.value = .08 + now.wind * 1.4 * gust;

    updateInteractions(subjects, dt, stage);
    workTick(dt);
    syncWork();
    const stageBox = frame(time);
    const center = stageBox.getCenter(new THREE.Vector3()), size = Math.max(8, stageBox.getSize(new THREE.Vector3()).length());

    // Key light: its height from the time of day, its direction relative to the camera.
    let lx = 0, lz = 0;
    const direction = p?.lighting.direction ?? { front: 1 };
    for (const [name, w] of Object.entries(direction)) { lx += w * Math.sin(LIGHT_AZIMUTH[name]); lz += w * Math.cos(LIGHT_AZIMUTH[name]); }
    const lightAzimuth = goal.azimuth + Math.atan2(lx, lz);
    const elevation = THREE.MathUtils.degToRad(THREE.MathUtils.lerp(now.elevation, 80, direction.top ?? 0));
    const reach = Math.max(size * .6, SHADOW_REACH);
    // The sky's sun: outdoors as high as the time of day's sky sun, indoors as high as its key light.
    // Moving it re-bakes the sky, so only when it has moved.
    const sunHeight = skyShown.outdoors ? now.skySun : THREE.MathUtils.radToDeg(elevation);
    if (!(Math.abs(sunHeight - skyShown.sun) <= .1 && Math.abs(angleBetween(THREE.MathUtils.degToRad(skyShown.azimuth), lightAzimuth)) <= .002)) {
      sky.setSunDirection({ elevation: sunHeight, azimuth: THREE.MathUtils.radToDeg(lightAzimuth), raw: true });
      skyShown.sun = sunHeight; skyShown.azimuth = THREE.MathUtils.radToDeg(lightAzimuth);
    }
    key.target.position.copy(center);
    sunlight.setDistance(reach * 2);
    const shadowBox = new THREE.Box3(center.clone().subScalar(reach), center.clone().addScalar(reach));
    sunlight.fitShadowToBox(shadowBox);
    const dim = 1 - .75 * now.spot;
    sunlight.setColor(now.key);
    sunlight.setIntensity((now.keyIntensity * dim + now.flash * 8) / SUN_LUX);
    // Indoors the fill lights the room; outdoors the sky does (moonlight's fill at night), and
    // the fill only carries lightning.
    fill.intensity = (skyShown.outdoors ? 0 : now.fill * dim) + now.flash;
    const focusBox = goal.main && drawnBox(goal.main);
    if (focusBox) {
      const top = focusBox.getCenter(new THREE.Vector3());
      spot.target.position.copy(top);
      spot.position.copy(top).add(new THREE.Vector3(Math.sin(goal.azimuth) * 2, focusBox.max.y + 4, Math.cos(goal.azimuth) * 2));
    }
    // As bright at the subject as a daylight key light, however high the spot hangs.
    spot.intensity = now.spot * SPOT_LUX * spot.position.distanceTo(spot.target.position) ** spot.decay;
    renderer.toneMappingExposure = EXPOSURE * now.exposure + now.flash * .5;
    scene.environmentIntensity = now.environment * (1 - .6 * now.spot);

    // The place, built from the answers (land, water, plants).
    tint.copy(white).lerp(now.tint, .7).multiplyScalar(1 + now.flash);
    const shown = intro.weight < .5 && p?.setting;
    const outdoors = place.update(dt, {
      setting: shown ? byId.get(p.setting) ?? null : null, build: p?.build ?? null,
      ground: { snow: p?.ground.snow ?? 0, puddles: p?.ground.puddles ?? 0, current: p?.ground.current ?? 0 },
      wind: now.wind, seaWind: p?.wind ?? .1, side: goal.side, extent: stage.extent,
    });
    // Outdoors the sky fills the background, its sun where the key light comes from; it re-bakes
    // only when its sun or haze has moved; it also lights the models softly.
    if (outdoors !== skyShown.outdoors) {
      moonlight.setIntensity(outdoors ? MOONLIGHT : 0);
      skyShown.outdoors = outdoors;
    }
    if (outdoors) {
      if (!(Math.abs(now.skyHaze - skyShown.haze) <= .02)) sky.setTurbidity(skyShown.haze = now.skyHaze);
      const phase = moonPhase(p?.sky.moon ?? {});
      if (phase !== skyShown.phase) moonlight.setPhase(skyShown.phase = phase);
      moonlight.fitShadowToBox(shadowBox);
    }
    // Fog: seen to about 10 km in clear air, 12 m in the densest fog (95% hidden there); ground
    // mist lowers it onto the ground and thickens it there. None indoors.
    const sight = FAR_SIGHT * (NEAR_SIGHT / FAR_SIGHT) ** (now.fog ** 2);
    const fogNow = {
      density: Math.max(3000 / sight, MIST * now.mist), heightFalloff: HAZE_HEIGHT * (MIST_HEIGHT / HAZE_HEIGHT) ** now.mist,
      baseHeight: place.heightAt(center.x, center.z), maxOpacity: outdoors ? 1 : 0,
    };
    const fogKey = Object.values(fogNow).map(v => v.toFixed(3)).join();
    if (fogKey !== skyShown.fog) { sky.setFog(fogNow); skyShown.fog = fogKey; }
    // Stars: as bright as the stars answer is sure; they come out through twilight by themselves.
    // None indoors.
    const stars = outdoors ? Math.round(now.stars * 100) / 100 : 0;
    if (stars !== skyShown.stars) {
      if (!stars) sky.disableStars();
      else if (!skyShown.stars) sky.enableStars({ ...STARS, milkyWayTexture: NO_MILKY_WAY, catalog: starCatalog, intensity: STARS.intensity * stars });
      else sky.setStarsIntensity(STARS.intensity * stars);
      skyShown.stars = stars;
    }
    sky.update(camera);
    if (skyShown.disc !== outdoors) sky.setSunDisc(skyShown.disc = outdoors);
    scene.environment = outdoors ? sky.environmentTexture : studio;
    scene.background = outdoors ? sky.texture : STUDIO_BACKDROP.clone().multiply(tint);
    // The start screen's sky sits in front of the backdrop; the floating book casts no ground shadow.
    intro.update(dt, time, camera, view);
    shadowCatcher.visible = !outdoors && intro.weight < .5;
    if (place.version !== placedFor) layout();

    const sources = [];
    for (const [id, subject] of subjects) {
      if (!subject) continue;
      subject.update(dt, time, stage);
      sources.push(...subject.sources());
      if (subject.gone) { subject.dispose(); subjects.delete(id); layout(); }
    }
    actionTick(dt);
    // Anything standing between the camera and the main subject turns see-through
    // (except the shoulder an over-the-shoulder shot looks past), and anything the
    // camera is inside disappears.
    if (goal.main?.instances.length) {
      // Rays to the middle and near the top of each of its first few copies.
      const points = goal.main.instances.slice(0, 3).flatMap(instance => {
        const own = goal.main.instanceBox(instance), middle = own.getCenter(new THREE.Vector3());
        return own.isEmpty() ? [] : [middle, middle.clone().setY(own.max.y * .9)];
      });
      const rays = points.map(point => [new THREE.Ray(camera.position, point.clone().sub(camera.position).normalize()), camera.position.distanceTo(point), point]);
      const hit = new THREE.Vector3(), bounds = new THREE.Box3();
      for (const subject of subjects.values()) {
        if (!subject || subject === goal.main) continue;
        subject.updateFade(subject.instances.map(instance => {
          subject.instanceBox(instance, bounds);
          if (bounds.isEmpty()) return 0;
          if (bounds.containsPoint(camera.position)) return 1;
          return subject !== goal.shoulder && rays.some(([ray, far, point]) => !bounds.containsPoint(point) && ray.intersectBox(bounds, hit) && camera.position.distanceTo(hit) < far) ? .8 : 0;
        }), dt);
      }
    }
    for (const old of [...retiring]) {
      old.update(dt, time, stage);
      if (old.gone) { old.dispose(); retiring.splice(retiring.indexOf(old), 1); }
    }
    lightProps(sources);

    // Around the stage: particles (weather, ambient effects, props').
    const floor = new THREE.Vector3(orbit.target.x, 0, orbit.target.z);
    const wanted = Object.entries(p?.particles ?? {}).map(([effect, amount]) => ({ key: effect, effect, amount, position: floor }));
    wanted.push({ key: 'shootingStars', effect: 'shootingStars', amount: p?.sky.shootingStars ?? 0, position: floor });
    const weatherScale = Math.max(1, camera.position.distanceTo(orbit.target) / WEATHER_NEAR);
    for (const effect of ['snow', 'hail']) wanted.push({ key: effect, effect, amount: now[effect], position: floor, scale: weatherScale });
    rain.update({ amount: now.rain, center: floor, scale: weatherScale, wind: now.wind, direction: DEFAULT_WIND.direction, place });
    for (const source of sources) for (const { effect, amount } of source.emit) wanted.push({ key: source.key + ':' + effect, effect, amount, position: source.position });
    particles.update(dt, wanted, now.wind);

    // Continuous changes (a follow, an orbit) ease; a jump in the framing (a new shot,
    // a walker wrapping round its path) is a cut once the new framing holds still. The
    // start screen's moves, and the turn from it to the first scene, always ease.
    if (intro.active || intro.close > 0 || intro.weight > .01) easeUntil = time + 2.5;
    const jump = goal.position.distanceTo(cut.position) + goal.target.distanceTo(cut.target) > CUT * goal.position.distanceTo(goal.target);
    cut.position.copy(goal.position); cut.target.copy(goal.target);
    if (jump && time > easeUntil) cut.at = time + SETTLE;
    // Cut once to a new page, rather than reframing as each of its models arrives.
    const castReady = order.every(id => subjects.get(id) !== null) || time - castFrom > CAST_WAIT;
    if (castReady && !held) {
      if (cut.at && time >= cut.at) {
        camera.position.copy(goal.position);
        orbit.target.copy(goal.target);
        cut.at = 0;
      } else if (!cut.at) {
        camera.position.addScaledVector(goal.ride, dt).lerp(goal.position, 1 - Math.exp(-CAMERA_EASE * dt));
        orbit.target.addScaledVector(goal.ride, dt).lerp(goal.target, 1 - Math.exp(-CAMERA_EASE * dt));
      }
    }
    if (!held) camera.fov = now.fov;
    fly(dt);
    offsetView();
    orbit.update();
    keepAboveGround();
    // Dutch angle: roll the camera after the controls have aimed it.
    camera.rotateZ(now.tilt * .2);
    // The sky's night fill hides itself while it is dark (by day, indoors) and @pmndrs/sky has no
    // option to keep it; a light coming or going rebuilds every material's shader, so it stays (dark).
    moonlight.ambient.light.visible = true;
    post.render({
      bloom: now.glow * 1.5, miniature: p?.look.miniature ?? 0, focus: camera.position.distanceTo(orbit.target), tint: now.grade, darkEdges: now.vignette + .4 * now.spot,
    });
  }

  return {
    apply,
    // Those who could not do the interaction (a seat too narrow for them all) stand
    // beside its target instead: their idle clip, at its side rather than on it.
    standAside(ids, target) {
      aside = { ids, target };
      for (const subjectPlan of plan?.subjects ?? []) subjects.get(subjectPlan.id)?.setPlan(asideOf(subjectPlan));
      layout();
    },
    // Shows a fitted rig (or removes it) and hides the catalog models it stands in for.
    // The rig shows once its shaders are compiled, so its first frame doesn't stall; until
    // then the models it stands in for stay in view.
    mountWork(rig, { hide = [], anchor = null } = {}) {
      if (workRoot) workRoot.removeFromParent();
      const root = workRoot = rig?.root ?? null;
      workAnchor = anchor;
      workHidden.clear();
      syncWork();
      if (!root) return;
      const show = () => {
        if (workRoot !== root) return;
        root.visible = true;
        for (const id of hide) workHidden.add(id);
        syncWork();
      };
      root.visible = false;
      scene.add(root);
      post.compile(root).then(show, show);
    },
    setWorkTick(fn) { workTick = fn; },
    setPersistentActions(value) { persistentActions = value; },
    setActionTick(fn) { actionTick = fn; },
    actionSubjects: () => [...subjects.values()].filter(s => s && !s.leaving),
    actionGroundAt: (x, z) => place.heightAt(x, z),
    // Shows or hides the start screen (the floating book and its sky).
    setIntro: on => intro.setActive(on),
    // Moves the start screen's camera into the book's pages (the first page is being written) or back out.
    zoomIntro: on => intro.setZoom(on),
    // Pixels covered on the right (panel) and bottom (composer); the view centres on the rest.
    setInsets(right, bottom) {
      Object.assign(view, { right, bottom });
      offsetView();
    },
    // Gives the camera back to the scene's own framing after the reader moved it; it eases back.
    followCamera: () => hold(null),
    // Called with true when the reader takes the camera, false when the automatic camera returns.
    onCameraHeld(fn) { onHold = fn; },
    // Downloads every model in the background so later subjects appear instantly.
    async prefetch(defs) { for (const def of defs) await prefetch(def).catch(() => {}); },
  };
}

const angleBetween = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
