import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { byId, HUMANOID_SOURCES } from '../../shared/catalog/index.js';
import { sure } from '../../shared/interpret.js';
import { addSway, addSwim, addFlames, PALETTE, SUBJECT_LIGHT_COLORS } from './effects.js';
import { describeRig, describeVrm, retarget } from './retarget.js';

const damp = (current, target, lambda, dt) => THREE.MathUtils.damp(current, target, lambda, dt);
const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
const floatPoint = new THREE.Vector3();  // a point under a floating hull, in world space
// 'z' or '-z' → unit vector.
const axisVector = name => AXES[name.at(-1)].clone().multiplyScalar(name.startsWith('-') ? -1 : 1);
const SPACING = 1.25, ELEVATION = { air: 2.6, hang: 1.7 };

let loader;
const files = new Map();
export function setupLoader(renderer) {
  loader = new GLTFLoader()
    .setKTX2Loader(new KTX2Loader().setTranscoderPath('/vendor/three/examples/jsm/libs/basis/').detectSupport(renderer))
    .setDRACOLoader(new DRACOLoader().setDecoderPath('/vendor/three/examples/jsm/libs/draco/gltf/'))
    .setMeshoptDecoder(MeshoptDecoder)
    .register(parser => new VRMLoaderPlugin(parser));
}
// Each file is downloaded and parsed once; subjects clone what they show.
export function loadFile(file) {
  if (!files.has(file)) files.set(file, loader.loadAsync('/assets/models/' + file).catch(error => { files.delete(file); throw error; }));
  return files.get(file);
}
// A VRM's runtime (expressions, spring bones) is bound to its own scene and cannot be
// cloned, so each appearance parses a fresh copy from the downloaded bytes.
const bytes = new Map();
function download(file) {
  if (!bytes.has(file)) bytes.set(file, fetch('/assets/models/' + file).then(r => r.ok ? r.arrayBuffer() : Promise.reject(new Error(file + ': HTTP ' + r.status))).catch(error => { bytes.delete(file); throw error; }));
  return bytes.get(file);
}
async function loadVrm(file) {
  const gltf = await loader.parseAsync((await download(file)).slice(0), '/assets/models/');
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  VRMUtils.rotateVRM0(gltf.userData.vrm);
  return gltf;
}
// An unknown form (from a story saved before the catalog changed) falls back to the first.
const fileOf = (def, form) => def.forms ? (def.forms[form] ?? Object.values(def.forms)[0]).file : def.file;
export const prefetch = def => def.vrm ? download(def.file) : loadFile(fileOf(def));

// Library sources and their rig descriptions, measured once per page.
const sources = new Map();
function librarySource(key) {
  if (!sources.has(key)) sources.set(key, (async () => {
    const spec = HUMANOID_SOURCES[key];
    const gltf = await loadFile(spec.file ?? byId.get(spec.subject).file);
    return { gltf, rig: describeRig(gltf, spec.rig, spec.rest) };
  })());
  return sources.get(key);
}

// The subject's humanoid library clips, retargeted onto its own skeleton.
async function libraryClips(def, gltf) {
  const library = Object.entries(def.clips ?? {}).filter(([, spec]) => spec.library);
  if (!library.length) return [];
  const target = gltf.userData.vrm ? describeVrm(gltf.userData.vrm) : describeRig(gltf, def.rig, def.rest);
  return Promise.all(library.map(async ([key, spec]) => {
    const source = await librarySource(spec.from);
    const clip = source.gltf.animations.find(a => a.name === spec.clip);
    return Object.assign(retarget(clip, source.rig, target), { name: key });
  }));
}

const materialsOf = node => [node.material].flat().filter(Boolean);
const stripPrefix = name => name.replace(/^blendShape\d*\./, '');

/*
 * One catalog subject on stage: a group of instances that all follow the same
 * plan. Every control moves toward its target each frame, so new Jev answers
 * blend in smoothly. The stage sets `home` (layout position) and `heading`.
 */
export class Subject {
  // `form` picks one of the subject's forms (seasons, states); each is its own file.
  // `shape` picks one of the file's shapes (tree variants), so copies differ.
  static async create(def, form, shape = 0) {
    const gltf = def.vrm ? await loadVrm(def.file) : await loadFile(fileOf(def, form));
    return new Subject(def, gltf, await libraryClips(def, gltf), form, shape);
  }

  constructor(def, gltf, borrowed = [], form = null, shape = 0) {
    this.def = def;
    this.gltf = gltf;
    this.form = form;
    this.vrm = gltf.userData.vrm ?? null;
    this.clips = new Map([...gltf.animations, ...borrowed].map(clip => [clip.name, clip]));
    this.root = new THREE.Group();
    this.root.name = def.id;
    this.root.userData.subjectId = def.id;  // finds the model again inside a fitted rig
    this.instances = [];
    this.swayHeight = uniform(1);
    this.swayBase = uniform(0);
    this.swimPace = uniform(1);
    this.burning = uniform(0);
    this.template = this.prepare(this.vrm ? gltf.scene : cloneSkinned(gltf.scene), shape);
    this.state = { scale: 0, x: 0, y: 0, z: 0, yaw: 0, pace: 1, travel: 0, toggle: 0, spin: 0, wheel: 0, clips: {}, gestures: {}, pose: {}, color: new THREE.Color() };
    this.travelled = 0;
    this.velocity = new THREE.Vector3();  // the first one's travel over the ground (m/s), from the asset's speed
    this.leaving = false;
    this.home = new THREE.Vector3();
    this.heading = 0;
    this.setPlan({ count: 1, scale: 1, pace: 1, clips: {}, travel: 0, facing: { yaw: 0, weight: 0 }, side: { value: 0, weight: 0 }, depth: { value: 0, weight: 0 } });
  }

  // Scales the model to its real-world size, turns it to face +Z (the camera) and
  // stands it on the ground at the origin. Each instance later gets its own
  // copies of the materials (see ownMaterials).
  prepare(model, shape = 0) {
    const def = this.def;
    // A file holding several shapes of one model keeps only the chosen one.
    const spec = def.forms ? def.forms[this.form] ?? Object.values(def.forms)[0] : def;
    const shapes = (spec.shapes ?? []).map(name => model.getObjectByName(name)).filter(Boolean);
    shapes.forEach((node, i) => { if (i !== shape % shapes.length) node.removeFromParent(); });
    model.traverse(node => {
      if (node.isLight) node.visible = false;
      if (!node.isMesh) return;
      node.castShadow = node.receiveShadow = true;
      // Some sources ship glass as an opaque texture; replace it with clear glass.
      if (def.glass?.includes(node.material.name)) node.material = new THREE.MeshPhysicalMaterial({ name: node.material.name, roughness: .05, transparent: true, opacity: .12, depthWrite: false });
      if (node.morphTargetInfluences) node.morphTargetInfluences.fill(0);
    });
    model.updateMatrixWorld(true); // skinned bounds read bone matrices
    const box = new THREE.Box3().setFromObject(model, true);
    const size = box.getSize(new THREE.Vector3());
    const scale = def.size ? def.size / Math.max(size.x, size.y, size.z, 1e-6) : 1;
    const mount = new THREE.Group();
    mount.add(model);
    mount.scale.setScalar(scale);
    const center = box.getCenter(new THREE.Vector3());
    mount.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    const oriented = new THREE.Group();
    oriented.add(mount);
    oriented.rotation.y = def.yaw ?? 0;
    oriented.updateMatrixWorld(true);
    this.size = new THREE.Box3().setFromObject(oriented, true).getSize(new THREE.Vector3());
    // A subject that gives off light shines from its glow materials (their centre), or else from near its top.
    const glowing = new THREE.Box3();
    model.traverse(node => {
      if (node.isMesh && materialsOf(node).some(material => def.glow?.includes(material.name))) glowing.union(new THREE.Box3().setFromObject(node));
    });
    this.anchor = glowing.isEmpty() ? new THREE.Vector3(0, this.size.y * .85, 0) : glowing.getCenter(new THREE.Vector3());
    // How far the glowing part reaches from that centre.
    this.glowRadius = glowing.isEmpty() ? 0 : glowing.getSize(new THREE.Vector3()).length() / 2;
    this.glow = new Set();
    this.editable = new Map();
    return oriented;
  }

  // Gives an instance its own materials, so tints, glow and fading stay on that
  // instance, and applies the shader patches. A VRM is a single instance whose
  // expressions bind to its own materials, so it keeps them.
  ownMaterials(model) {
    const def = this.def, own = [];
    model.traverse(node => {
      if (!node.isMesh) return;
      const adopt = source => {
        const material = this.vrm ? source : source.clone();
        if (def.sway) addSway(material, this.swayHeight, this.swayBase, def.sway.stiffness, !def.sway.rigid?.includes(source.name));
        if (def.swim) addSwim(material, node.geometry, this.swimPace);
        if (def.flames?.includes(material.name)) {
          node.updateWorldMatrix(true, false);
          addFlames(material, node.geometry, new THREE.Vector3(0, 1, 0).transformDirection(node.matrixWorld.clone().invert()), this.burning);
        }
        if (def.glow?.includes(material.name)) this.glow.add(material);
        if (def.colors?.some(prefix => material.name.startsWith(prefix))) this.editable.set(material, material.color.clone());
        own.push({ material, opacity: material.opacity, transparent: material.transparent });
        return material;
      };
      node.material = Array.isArray(node.material) ? node.material.map(adopt) : adopt(node.material);
    });
    return own;
  }

  addInstance() {
    const def = this.def, index = this.instances.length;
    if (this.vrm && index > 0) return; // a VRM is a single instance (see loadVrm)
    const pivot = new THREE.Group(), model = this.vrm ? this.template : cloneSkinned(this.template);
    pivot.rotation.order = 'YXZ'; // heading first, then rocking and rolling about the subject's own axes
    pivot.add(model);
    this.root.add(pivot);
    const mixer = new THREE.AnimationMixer(model);
    const clip = name => this.clips.get(name);
    const actions = {}, gestures = {};
    for (const [name, spec] of Object.entries(def.clips ?? {})) {
      const animation = clip(name);
      if (!animation) continue;
      const action = mixer.clipAction(animation);
      if (spec.once) { action.setLoop(THREE.LoopOnce, 1); action.clampWhenFinished = true; }
      action.setEffectiveWeight(0).play();
      action.time = animation.duration * ((index * .37) % 1);
      actions[name] = action;
    }
    for (const name of Object.keys(def.gestures ?? {})) {
      const animation = clip(name);
      if (!animation) continue;
      const additive = THREE.AnimationUtils.makeClipAdditive(animation.clone());
      gestures[name] = mixer.clipAction(additive).setEffectiveWeight(0).play();
    }
    let toggle = null;
    if (def.toggle && clip(def.toggle.clip)) {
      toggle = mixer.clipAction(clip(def.toggle.clip));
      toggle.play();
      toggle.paused = true;
      toggle.openTime = mostChangedTime(toggle.getClip());
    }
    const nodes = names => (names ?? []).map(name => model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(name))).filter(Boolean).map(node => ({ node, base: node.quaternion.clone() }));
    const wheels = [];
    if (def.wheels) model.traverse(node => { if (node.name.startsWith(def.wheels.prefix)) wheels.push({ node, base: node.quaternion.clone() }); });
    const hands = {};
    if (def.clock) {
      const axis = axisVector(def.clock.axis), up = axisVector(def.clock.up ?? 'y');
      for (const hand of ['hour', 'minute', 'second']) {
        const [entry] = nodes([def.clock[hand]]);
        if (entry) hands[hand] = { ...entry, axis, rest: restAngle(entry.node, axis, up) };
      }
    }
    const morphs = [];
    model.traverse(node => {
      if (node.morphTargetDictionary && !this.vrm && (def.emotions || def.blink)) morphs.push({ node, slots: Object.fromEntries(Object.entries(node.morphTargetDictionary).map(([k, v]) => [stripPrefix(k), v])) });
    });
    const instance = {
      pivot, model, mixer, actions, gestures, toggle, hands, morphs,
      spinners: nodes(def.spin?.nodes), wheels, materials: this.ownMaterials(model),
      offset: new THREE.Vector3(), phase: index * 2.399, grow: 0, fade: 0,
    };
    this.instances.push(instance);
    if (this.variant) this.applyVariant(instance);
  }

  // See-through while an instance blocks the camera's view: each eases toward its
  // goal in `goals` (0 solid, 1 invisible).
  updateFade(goals, dt) {
    this.instances.forEach((instance, i) => {
      const fade = THREE.MathUtils.damp(instance.fade, goals[i] ?? 0, 6, dt);
      if (Math.abs(fade - instance.fade) < 1e-3) return;
      instance.fade = fade;
      for (const { material, opacity, transparent } of instance.materials) {
        material.opacity = opacity * (1 - fade);
        const see = transparent || fade > .01;
        if (material.transparent !== see) { material.transparent = see; material.needsUpdate = true; }
      }
      instance.pivot.visible = fade < .99;
    });
  }

  removeInstance() {
    const instance = this.instances.pop();
    instance.mixer.stopAllAction();
    instance.pivot.removeFromParent();
    for (const { material } of instance.materials) {
      this.glow.delete(material);
      this.editable.delete(material);
      if (!this.vrm) material.dispose();
    }
  }

  setPlan(plan) {
    this.plan = plan;
    // Light colour: the light answer's colours blended by probability.
    this.lightColor = new THREE.Color(0, 0, 0);
    const lit = Object.entries(plan.light ?? {}).filter(([kind]) => kind !== 'none');
    const total = lit.reduce((sum, [, w]) => sum + w, 0);
    for (const [kind, w] of lit) if (total > 0) this.lightColor.add(new THREE.Color(SUBJECT_LIGHT_COLORS[kind]).multiplyScalar(w / total));
    if (this.def.variants && plan.variant && plan.variant !== this.variant) this.selectVariant(plan.variant);
  }

  selectVariant(name) {
    this.variant = name;
    this.instances.forEach(instance => this.applyVariant(instance));
  }

  // KHR_materials_variants: swap each primitive to the material mapped for the
  // chosen variant. Clones share the source meshes' parser associations.
  applyVariant(instance) {
    const json = this.gltf.parser.json;
    const index = json.extensions?.KHR_materials_variants?.variants.findIndex(v => v.name === this.variant) ?? -1;
    const sources = [];
    this.gltf.scene.traverse(node => node.isMesh && sources.push(node));
    let i = 0;
    instance.model.traverse(async node => {
      if (!node.isMesh) return;
      const association = this.gltf.parser.associations.get(sources[i++]);
      const primitive = association && json.meshes[association.meshes]?.primitives[association.primitives];
      const mapping = primitive?.extensions?.KHR_materials_variants?.mappings.find(m => m.variants.includes(index));
      node.userData.originalMaterial ??= node.material;
      node.material = mapping ? await this.gltf.parser.getDependency('material', mapping.material) : node.userData.originalMaterial;
    });
  }

  // One copy's box in the world, from the subject's measured size: three.js's box of
  // an animated (skinned) model is wrong when the file scales its meshes.
  instanceBox({ pivot }, box = new THREE.Box3()) {
    const at = pivot.getWorldPosition(new THREE.Vector3()), scale = pivot.getWorldScale(new THREE.Vector3()).y;
    const body = this.def.actions ? Math.min(this.size.x, this.size.y * .35) : this.size.x;
    const half = Math.max(body, this.size.z) * scale / 2;
    box.min.set(at.x - half, at.y, at.z - half);
    box.max.set(at.x + half, at.y + this.size.y * scale, at.z + half);
    return box;
  }

  // Ground-cover subjects (`patch`) show that many scattered plants per counted patch.
  get instanceCount() { return this.plan.count * (this.def.patch ?? 1); }

  // Footprint of the whole group at the target scale, for layout.
  get footprint() {
    const count = this.instanceCount, columns = Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / columns);
    // Humanoids are measured in a T-pose; their body, not their arm span, sets the spacing.
    const body = this.def.actions ? Math.min(this.size.x, this.size.y * .35) : this.size.x;
    const scale = this.plan.scale, width = body * scale, depth = this.size.z * scale;
    const step = Math.max(width, depth) * (this.def.patch ? .7 : SPACING);
    const spread = this.def.patch ? 2 * step * Math.sqrt(count) * .6 : 0;
    return {
      width: spread || (columns - 1) * step + width, depth: spread || (rows - 1) * step + depth,
      height: this.size.y * scale + this.elevation, columns, rows, step,
    };
  }

  // Where instance i stands relative to the group centre: a grid with a little
  // jitter, or a sunflower spiral for scattered patches.
  instanceOffset(i, instance, { columns, rows, step }) {
    if (this.instanceCount === 1 && !this.def.patch) return instance.offset.set(0, 0, 0);
    if (this.def.patch) {
      const radius = step * .6 * Math.sqrt(i + .5), angle = i * 2.39996;
      return instance.offset.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
    }
    const col = i % columns, row = Math.floor(i / columns), jitter = .18 * step;
    return instance.offset.set((col - (columns - 1) / 2) * step + Math.sin(instance.phase * 7.1) * jitter, 0, (row - (rows - 1) / 2) * step + Math.cos(instance.phase * 5.3) * jitter);
  }
  get elevation() { return this.def.elevation ?? ELEVATION[this.def.place] ?? 0; }

  update(dt, time, stage) {
    const def = this.def, plan = this.plan, s = this.state;
    const interaction = !this.leaving && this.interaction;
    const clipTargets = interaction ? interaction.clips : plan.clips;
    const count = this.instanceCount;
    while (!this.leaving && this.instances.length < count) this.addInstance();
    s.scale = damp(s.scale, this.leaving ? 0 : plan.scale, 6, dt);
    s.x = interaction ? interaction.x : damp(s.x, this.home.x, 3, dt);
    s.z = interaction ? interaction.z : damp(s.z, this.home.z, 3, dt);
    s.y = interaction ? 0 : damp(s.y, this.home.y, 3, dt); // resting on top of another subject
    s.yaw = interaction ? interaction.yaw : dampAngle(s.yaw, this.heading, 4, dt);
    s.pace = damp(s.pace, plan.pace, 4, dt);
    s.travel = interaction ? 0 : damp(s.travel, plan.travel, 3, dt);
    s.toggle = damp(s.toggle, plan.toggle ?? 0, 3, dt);
    s.spin = damp(s.spin, plan.spin ?? 0, 1.5, dt);
    s.rock = damp(s.rock ?? 0, plan.rock ?? 0, 2, dt);
    // Afloat by the plan, unless the stage found it no water to float on (`onWater` false).
    s.afloat = damp(s.afloat ?? 1, this.onWater === false ? 0 : plan.afloat ?? 1, 2, dt);
    // Lit only as Jev grows sure it gives off light (the same curve as what it gives off).
    s.light = damp(s.light ?? 0, sure(1 - (plan.light?.none ?? 1)), 3, dt);
    // Firelight flickers: its light and glow waver together.
    const fire = (plan.light?.fire ?? 0) / Math.max(1e-3, 1 - (plan.light?.none ?? 1));
    this.flicker = 1 - .2 * fire * (1 - Math.sin(time * 13.1) * Math.sin(time * 7.3 + 1));
    for (const material of this.glow) {
      material.emissive.copy(this.lightColor).multiplyScalar(s.light * this.flicker);
      material.emissiveIntensity = 2;
    }
    this.swayHeight.value = this.size.y * s.scale;
    this.swayBase.value = this.root.getWorldPosition(this.rootPosition ??= new THREE.Vector3()).y;
    this.swimPace.value = s.pace;
    this.burning.value = s.light;

    // Travel: the subject's own speed, or the clip-weighted speed, times pace.
    const clipSpeed = Object.entries(def.clips ?? {}).reduce((sum, [name, spec]) => sum + (s.clips[name] ?? 0) * (spec.speed ?? 0), 0);
    const speed = (def.speed ?? clipSpeed) * s.pace * s.travel;
    this.travelled += speed * dt;
    this.velocity.set(0, 0, 0);
    s.wheel += speed * dt / (def.wheels?.radius ?? 1);

    // Clips missing from the plan ease out like any other.
    for (const name of new Set([...Object.keys(s.clips), ...Object.keys(clipTargets)])) s.clips[name] = damp(s.clips[name] ?? 0, clipTargets[name] ?? 0, 5, dt);
    for (const name of new Set([...Object.keys(s.gestures), ...Object.keys(plan.gestures ?? {})])) s.gestures[name] = damp(s.gestures[name] ?? 0, plan.gestures?.[name] ?? 0, 5, dt);
    for (const key of new Set([...Object.keys(s.pose), ...Object.keys(plan.pose ?? {})])) s.pose[key] = damp(s.pose[key] ?? 0, plan.pose?.[key] ?? 0, 7, dt);
    if (this.editable.size) {
      const target = new THREE.Color(0, 0, 0);
      for (const [name, w] of Object.entries(plan.color ?? {})) if (name !== 'original' && w > 0) target.add(new THREE.Color(PALETTE[name]).multiplyScalar(w));
      const original = plan.color?.original ?? 1;
      for (const [material, base] of this.editable) material.color.lerp(base.clone().multiplyScalar(original).add(target), 1 - Math.exp(-5 * dt));
    }

    const footprint = this.footprint;
    const path = this.layoutPathLength ?? stage.pathLength;
    this.instances.forEach((instance, i) => {
      const fading = i >= count || this.leaving;
      instance.grow = damp(instance.grow, fading ? 0 : 1, 6, dt);
      this.instanceOffset(i, instance, footprint);
      const pivot = instance.pivot;
      // A persistent controller owns this pivot and skeleton. Continue material
      // effects/fading below, but never let the normal plan overwrite its pose.
      if (!instance.actionOwned) {
      pivot.scale.setScalar(Math.max(1e-4, s.scale * instance.grow * (this.def.patch ? .75 + .5 * ((instance.phase * 0.618) % 1) : 1)));
      pivot.rotation.y = s.yaw + (this.def.patch ? instance.phase * 3.7 : 0);
      pivot.position.copy(instance.offset).applyAxisAngle(AXES.y, s.yaw);
      pivot.position.x += s.x;
      pivot.position.z += s.z;
      pivot.position.y = this.elevation + s.y;
      if (def.travel === 'line') {
        // Walk along the heading and wrap around the stage, shrinking at the edges.
        const along = ((this.travelled + instance.phase * 3) % (2 * path) + 2 * path) % (2 * path) - path;
        pivot.position.addScaledVector(new THREE.Vector3(Math.sin(s.yaw), 0, Math.cos(s.yaw)), along * s.travel);
        if (i === 0) this.velocity.set(Math.sin(s.yaw), 0, Math.cos(s.yaw)).multiplyScalar(speed * s.travel);
        pivot.scale.multiplyScalar(THREE.MathUtils.lerp(1, THREE.MathUtils.smoothstep(path - Math.abs(along), 0, 1.5), s.travel));
      } else if (def.travel === 'circle') {
        // Big swimmers and fliers circle wider, so they don't sweep through the middle of the stage.
        const radius = Math.max(stage.circleRadius, 1.2 * Math.max(this.size.x, this.size.z) * s.scale) + (i % 3) * .8, angle = this.travelled / radius + instance.phase;
        pivot.position.set(Math.cos(angle) * radius, this.elevation + .6 * Math.sin(time * .8 + instance.phase) + (i % 2) * .9, Math.sin(angle) * radius);
        pivot.rotation.y = -angle;
        if (i === 0) this.velocity.set(-Math.sin(angle), 0, Math.cos(angle)).multiplyScalar(speed);
      }
      pivot.rotation.x = pivot.rotation.z = 0;
      // Wings fold and open: the model squashes along the flap axis.
      if (def.flap) instance.model.scale[def.flap.axis] = .2 + .8 * Math.abs(Math.sin(time * Math.PI / def.flap.period + instance.phase));
      if (def.rock) pivot.rotation[def.rock.axis] = s.rock * THREE.MathUtils.degToRad(def.rock.degrees) * Math.sin(time * Math.PI * 2 / def.rock.period * s.pace + instance.phase);
      if (def.bob) {
        // Afloat on the sea: it rides the sea's own waves (stage.waveAt), raised to their mean
        // height under its bow, stern and sides and tilted to the slope between them; level on
        // land, rivers and lakes.
        const length = this.size.z * s.scale, width = this.size.x * s.scale, cos = Math.cos(s.yaw), sin = Math.sin(s.yaw);
        const wave = (along, across) => {
          floatPoint.set(pivot.position.x + sin * along + cos * across, pivot.position.y, pivot.position.z + cos * along - sin * across);
          this.root.localToWorld(floatPoint);
          return this.onSea ? stage.waveAt(floatPoint.x, floatPoint.z) : 0;
        };
        const bow = wave(length / 2, 0), stern = wave(-length / 2, 0), left = wave(0, -width / 2), right = wave(0, width / 2);
        pivot.position.y += s.afloat * (bow + stern + left + right) / 4;
        pivot.rotation.x += s.afloat * Math.atan2(stern - bow, length);
        pivot.rotation.z += s.afloat * Math.atan2(right - left, width);
      }

      for (const [name, action] of Object.entries(instance.actions)) action.setEffectiveWeight(s.clips[name] ?? 0);
      for (const [name, action] of Object.entries(instance.gestures)) action.setEffectiveWeight(s.gestures[name] ?? 0);
      instance.mixer.timeScale = s.pace;
      if (instance.toggle) instance.toggle.time = s.toggle * instance.toggle.openTime;
      instance.mixer.update(dt);
      }

      instance.spinAngle = (instance.spinAngle ?? 0) + dt * s.spin * s.pace * (def.spin?.rps ?? 0) * Math.PI * 2;
      for (const { node, base } of instance.spinners) node.quaternion.copy(base).multiply(new THREE.Quaternion().setFromAxisAngle(AXES[def.spin.axis], instance.spinAngle));
      for (const { node, base } of instance.wheels) node.quaternion.copy(base).multiply(new THREE.Quaternion().setFromAxisAngle(AXES[def.wheels.axis], s.wheel));
      if (def.clock) setClock(instance.hands);
      // Expressions: Jev's blended pose, plus a blink every few seconds.
      const face = { ...s.pose };
      if (def.blink) for (const name of def.blink) face[name] = Math.max(face[name] ?? 0, blink(time, instance));
      for (const { node, slots } of instance.morphs)
        for (const [shape, value] of Object.entries(face)) if (slots[shape] != null) node.morphTargetInfluences[slots[shape]] = value;
      if (this.vrm) {
        for (const [name, value] of Object.entries(face)) this.vrm.expressionManager?.setValue(name, Math.min(1, value));
        this.vrm.update(dt);
      }
    });
    while (this.instances.length > count && this.instances.at(-1).grow < .01) this.removeInstance();
  }

  get gone() { return this.leaving && this.state.scale < .01; }

  // What each shown instance gives off — light and particle effects — and from where, in world space.
  sources() {
    // What it gives off shows only as Jev grows sure of it (the same curve as weather).
    const effects = Object.entries(this.plan.emit ?? {}).filter(([effect]) => effect !== 'none').map(([effect, p]) => [effect, sure(p)]).filter(([, w]) => w > .01);
    if (this.state.light < .01 && !effects.length) return [];
    return this.instances.filter(i => i.grow > .5).slice(0, 3).map((instance, i) => ({
      key: this.def.id + ':' + i, position: instance.pivot.localToWorld(this.anchor.clone()),
      radius: this.glowRadius * instance.pivot.getWorldScale(new THREE.Vector3()).y,
      light: this.state.light * instance.grow, color: this.lightColor, flicker: this.flicker,
      emit: effects.map(([effect, w]) => ({ effect, amount: w * instance.grow })),
    }));
  }

  dispose() {
    while (this.instances.length) this.removeInstance();
    this.root.removeFromParent();
    if (this.vrm) VRMUtils.deepDispose(this.template);
    else this.template.traverse(node => { if (node.isMesh) materialsOf(node).forEach(m => m.dispose()); });
  }
}

// Open/close clips often loop back to closed, so "open" is the keyframe farthest from the first.
function mostChangedTime(clip) {
  let best = 0, time = clip.duration;
  for (const track of clip.tracks) {
    const size = track.getValueSize();
    track.times.forEach((t, k) => {
      let distance = 0;
      for (let i = 0; i < size; i++) distance += (track.values[k * size + i] - track.values[i]) ** 2;
      if (distance > best) { best = distance; time = t; }
    });
  }
  return time;
}

function dampAngle(current, target, lambda, dt) {
  const delta = Math.atan2(Math.sin(target - current), Math.cos(target - current));
  return current + delta * (1 - Math.exp(-lambda * dt));
}

/*
 * Where a clock hand points at rest: the direction to its farthest vertex,
 * measured clockwise from 12 o'clock (`up`) as seen from the dial side (`axis`),
 * in the clock's own space. Models are posed at arbitrary times (often 10:10).
 */
function restAngle(node, axis, up) {
  const right = new THREE.Vector3().crossVectors(up, axis), local = new THREE.Matrix4().compose(new THREE.Vector3(), node.quaternion, node.scale);
  const v = new THREE.Vector3();
  let best = 0, angle = 0;
  node.traverse(mesh => {
    if (!mesh.isMesh) return;
    const matrix = mesh === node ? local : local.clone().multiply(mesh.matrix), position = mesh.geometry.attributes.position;
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(matrix);
      v.addScaledVector(axis, -v.dot(axis));
      if (v.lengthSq() > best) { best = v.lengthSq(); angle = Math.atan2(v.dot(right), v.dot(up)); }
    }
  });
  return angle;
}

// Clock hands show the local time, turning clockwise about the dial's normal from their rest pose.
function setClock(hands) {
  const now = new Date();
  const seconds = now.getSeconds() + now.getMilliseconds() / 1000, minutes = now.getMinutes() + seconds / 60, hours = (now.getHours() % 12) + minutes / 60;
  const target = { hour: hours / 12, minute: minutes / 60, second: seconds / 60 };
  for (const [hand, { node, base, axis, rest }] of Object.entries(hands))
    node.quaternion.copy(base).premultiply(new THREE.Quaternion().setFromAxisAngle(axis, rest - target[hand] * Math.PI * 2));
}

// How closed the eyes are (0–1): a 0.16 s blink every 2.5–6 seconds.
function blink(time, instance) {
  instance.nextBlink ??= time + 2;
  const t = (time - instance.nextBlink) / .16;
  if (t > 1) instance.nextBlink = time + 2.5 + Math.random() * 3.5;
  return t >= 0 && t <= 1 ? Math.sin(t * Math.PI) : 0;
}
