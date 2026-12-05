import * as THREE from 'three';
import { ACTIONS } from '../../shared/action-registry.js';
import { byId, HUMANOID_ACTIONS, HUMANOID_SOURCES } from '../../shared/catalog/index.js';
import { createProfileRig, fitProfile, reachGround } from './profile-fit.js';
import { RIGS } from './retarget.js';
import { createTreeFall } from './tree-state.js';

const V = () => new THREE.Vector3();
const angle = value => Math.atan2(Math.sin(value), Math.cos(value));
const demand = (condition, message) => { if (!condition) throw Error(message); };
const scaleOf = entry => entry.instance.pivot.getWorldScale(V()).y;

export function createActionControllers({ registry: r, load }) {
  const world = r.world;
  const idle = actor => { if (r.get(actor).instance.actions.idle) r.sample(actor, 'idle', 0); };
  function face(actor, yaw, dt) {
    const current = new THREE.Euler().setFromQuaternion(r.get(actor).instance.pivot.getWorldQuaternion(new THREE.Quaternion()), 'YXZ').y;
    const delta = angle(yaw - current), turn = THREE.MathUtils.clamp(delta, -4 * dt, 4 * dt);
    r.setPosition(actor, r.position(actor), current + turn); r.syncAttachments();
    return Math.abs(delta - turn) < .005;
  }
  function assertFree(actor, except) { demand(world.heldBy(actor).every(h => h.item === except), 'Put down the held prop before starting this contact action.'); }
  function motion(actor, destination, { clip = 'walk', ignore = [], pace = 1, via = [] } = {}) {
    const entry = r.get(actor), instance = entry.instance;
    demand(instance.actions[clip], `Missing motion: ${clip}`);
    const start = r.position(actor), height = entry.subject.size.y * scaleOf(entry), radius = height * .175;
    const points = [...via, destination].map(point => point.clone().setY(r.groundAt(point.x, point.z)));
    let waypoint = 0;
    const ignored = new Set([actor, ...ignore, ...world.heldBy(actor).map(h => h.item)]);
    // Sample the real obstacle meshes at three body heights and lateral offsets.
    // A table's empty space below its top is not a solid bounding box. These are
    // swept rays, not a full capsule/body collision certificate or route planner.
    function checkRoute(a, b) {
      const delta = b.clone().sub(a), length = delta.length();
      if (length < 1e-6) return;
      const direction = delta.normalize(), lateral = new THREE.Vector3(direction.z, 0, -direction.x);
      for (const obstacle of r.list()) {
        if (ignored.has(obstacle.id)) continue;
        obstacle.instance.pivot.updateWorldMatrix(true, true);
        for (const heightRatio of [.1, .45, .8]) for (const side of [-1, 0, 1]) {
          const origin = a.clone().addScaledVector(lateral, radius * side).add(new THREE.Vector3(0, height * heightRatio, 0));
          const hits = new THREE.Raycaster(origin, direction, 0, length).intersectObject(obstacle.instance.pivot, true);
          const solid = hits.some(hit => {
            if (obstacle.subject.def.category !== 'plants/trees') return true;
            const material = Array.isArray(hit.object.material) ? hit.object.material[hit.face.materialIndex] : hit.object.material;
            return !/green|leav|leaf|foliage/i.test(material?.name ?? '');
          });
          demand(!solid, `Route blocked by ${obstacle.id}; route planning is not implemented.`);
        }
      }
    }
    for (let i = 0; i < points.length; i++) checkRoute(i ? points[i - 1] : start, points[i]);
    let elapsed = 0;
    return {
      retarget(destination) { points[points.length - 1].copy(destination).setY(r.groundAt(destination.x, destination.z)); },
      tick(dt) {
        const rate = typeof pace === 'function' ? pace() : pace;
        const end = points[waypoint], at = r.position(actor), dx = end.x - at.x, dz = end.z - at.z, distance = Math.hypot(dx, dz);
        const step = Math.min(distance, (HUMANOID_ACTIONS[clip]?.speed ?? 1.3) * rate * dt * scaleOf(entry));
        if (distance > 1e-5) {
          const next = at.clone().add(new THREE.Vector3(dx / distance * step, 0, dz / distance * step));
          next.y = r.groundAt(next.x, next.z); checkRoute(at, next);
          const yaw = instance.pivot.getWorldQuaternion(new THREE.Quaternion()), currentYaw = new THREE.Euler().setFromQuaternion(yaw, 'YXZ').y;
          const desired = Math.atan2(dx, dz), turn = currentYaw + angle(desired - currentYaw) * Math.min(1, dt * 10);
          r.setPosition(actor, next, turn);
        }
        elapsed += dt * rate;
        const duration = instance.actions[clip].getClip().duration;
        r.sample(actor, clip, elapsed % duration); r.syncAttachments();
        if (distance - step < .005) { if (waypoint === points.length - 1) return true; waypoint++; }
        return false;
      },
    };
  }
  async function solver(actor, target, profile) {
    const person = r.get(actor), prop = r.get(target), at = r.position(target), base = new THREE.Vector3(at.x, r.groundAt(at.x, at.z), at.z);
    const def = byId.get(person.subject.def.id), source = HUMANOID_SOURCES[HUMANOID_ACTIONS[profile === 'strike' ? 'chop' : profile === 'support' ? 'sit' : 'pick_up'].from];
    const assets = { actor: person.subject.gltf, target: prop.subject.gltf, animations: await load(source.file) };
    if (profile === 'strike') { assets.axe = await load(byId.get('axe').file); assets.idleAnimations = await load(HUMANOID_SOURCES[HUMANOID_ACTIONS.idle.from].file); }
    const yaw = new THREE.Euler().setFromQuaternion(prop.instance.pivot.getWorldQuaternion(new THREE.Quaternion()), 'YXZ').y;
    const rig = createProfileRig(assets, { profile, actorId: def.id, targetId: prop.subject.def.id, actorScale: scaleOf(person), targetScale: scaleOf(prop), targetY: at.y - base.y, yaw, form: prop.subject.form ?? 'summer' });
    try {
      const result = fitProfile(rig, 'fit');
      demand(result.status === 'pass', `Contact fit declined: ${result.reason ?? `gap ${result.gapM?.toFixed(3)} m`}`);
      return { rig, base, stance: rig.actor.pivot.position.clone().add(base), yaw: rig.actor.pivot.rotation.y };
    } catch (error) { rig.dispose(); throw error; }
  }

  return async function prepare(step) {
    const { actor, target, item, support, tool } = step.roles, spec = ACTIONS[step.type];
    let pace = step.parameters.pace ?? 1;
    if (spec.family === 'world') {
      const entry = r.get(target), at = r.position(target);
      demand(entry.subject.def.category === 'plants/trees', 'Tree posture needs a tree instance.');
      const fall = entry.treeFall ??= createTreeFall(entry.instance.pivot, { groundHeight: r.groundAt(at.x, at.z) });
      return {
        update(p) { pace = p.pace ?? 1; },
        start() { r.own(target); fall.set(step.parameters.posture); },
        tick(dt) { fall.tick(dt * pace); r.capture(target); if (fall.done) { world.setState(target, 'posture', step.parameters.posture); return { done: true, evidence: { scope: 'Procedural rigid tipping, not fracture or impact physics.' } }; } },
      };
    }
    demand(!world.seating(actor) || spec.family === 'stand', 'Stand up before starting another body action.');
    if (spec.family === 'stand') {
      demand(world.seating(actor), 'The actor is not seated.');
      const entry = r.get(actor), start = r.position(actor), end = start.clone().setY(r.groundAt(start.x, start.z));
      const bones = Object.values(RIGS[entry.subject.def.rig]).map(name => entry.instance.model.getObjectByName(name)).filter(Boolean);
      const before = bones.map(bone => ({ p: bone.position.clone(), q: bone.quaternion.clone() }));
      r.sample(actor, 'idle', 0);
      const after = bones.map(bone => ({ p: bone.position.clone(), q: bone.quaternion.clone() }));
      // Preparation measures a target pose, then restores the exact live pose.
      bones.forEach((bone, i) => { bone.position.copy(before[i].p); bone.quaternion.copy(before[i].q); });
      entry.instance.pivot.updateWorldMatrix(true, true);
      let elapsed = 0;
      return {
        update(p) { pace = p.pace ?? 1; },
        start() { r.own(actor); },
        tick(dt) {
          elapsed += dt * pace; const t = Math.min(1, elapsed / .65), ease = t * t * (3 - 2 * t);
          r.setPosition(actor, start.clone().lerp(end, ease));
          bones.forEach((bone, i) => { bone.position.lerpVectors(before[i].p, after[i].p, ease); bone.quaternion.slerpQuaternions(before[i].q, after[i].q, ease); });
          entry.instance.pivot.updateWorldMatrix(true, true);
          const sole = entry.subject.size.y * scaleOf(entry) * .04;
          reachGround(name => r.bone(actor, name), foot => foot.clone().setY(r.groundAt(foot.x, foot.z) + sole)); r.syncAttachments();
          if (t >= 1) { world.stand(actor); return { done: true, evidence: { scope: spec.scope } }; }
        },
      };
    }
    if (spec.family === 'clip') {
      const action = r.get(actor).instance.actions[spec.clip]; demand(action, `Missing motion: ${spec.clip}`);
      let elapsed = 0;
      const duration = step.parameters.duration ?? action.getClip().duration * (step.parameters.cycles ?? 1);
      return {
        update(p) { pace = p.pace ?? 1; },
        start() { r.own(actor); },
        tick(dt) {
          elapsed += dt * pace;
          r.sample(actor, spec.clip, Math.min(duration, elapsed) % action.getClip().duration); r.syncAttachments();
          if (elapsed >= duration) { idle(actor); return { done: true, evidence: { scope: spec.scope, elapsed } }; }
        },
      };
    }
    if (spec.family === 'move' || spec.family === 'follow') {
      const from = r.position(actor), to = r.position(target), clearance = Math.max(.3, r.get(actor).subject.size.y * scaleOf(r.get(actor)) * .175) + r.bounds(target).getSize(V()).setY(0).length() / 2 + .25;
      const direction = from.clone().sub(to).setY(0); if (!direction.lengthSq()) direction.set(0, 0, -1); direction.normalize();
      const desired = () => {
        const point = r.position(target), rotation = r.get(target).instance.pivot.getWorldQuaternion(new THREE.Quaternion());
        return point.addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(rotation).setY(0).normalize(), clearance + .5);
      };
      const route = motion(actor, spec.family === 'follow' ? desired() : to.addScaledVector(direction, clearance), { clip: spec.clip, pace: () => pace });
      let elapsed = 0;
      return {
        update(p) { pace = p.pace ?? 1; },
        start() { r.own(actor); },
        tick(dt) {
          elapsed += dt;
          if (spec.family === 'follow') route.retarget(desired());
          const arrived = route.tick(dt);
          if (arrived) { idle(actor); r.syncAttachments(); }
          if (spec.family === 'move' ? arrived : elapsed >= (step.parameters.duration ?? Infinity)) return { done: true, evidence: { arrival: r.position(actor).toArray(), route: 'sampled mesh rays; no general route planning' } };
        },
      };
    }
    if (spec.family === 'place') {
      demand(world.holding(item)?.actor === actor, 'The actor must already hold this item.');
      const actorEntry = r.get(actor), prop = r.get(item), surface = r.bounds(support), destination = surface.getCenter(V());
      demand(r.get(support).subject.def.category === 'objects/furniture/tables' || r.get(support).subject.def.id === 'crate', 'This surface has no placement adapter.');
      const floor = r.groundAt(destination.x, destination.z), grip = new THREE.Matrix4().fromArray(world.holding(item).grip);
      const source = HUMANOID_SOURCES[HUMANOID_ACTIONS.pick_up.from], animations = await load(source.file);
      const donor = createProfileRig({ actor: actorEntry.subject.gltf, target: prop.subject.gltf, animations }, { profile: 'grasp', actorId: actorEntry.subject.def.id, targetId: prop.subject.def.id });
      let best; const candidates = [];
      try {
        donor.actor.pivot.scale.setScalar(scaleOf(actorEntry)); donor.actor.pivot.position.set(0, floor, 0);
        for (let n = 0; n < 120; n++) {
          const time = donor.duration * n / 120; donor.rawPose(time);
          const matrix = donor.bone('rightHand').matrixWorld.clone().multiply(grip);
          matrix.decompose(donor.target.position, donor.target.quaternion, donor.target.scale); donor.root.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(donor.target, true), error = Math.abs(box.min.y - surface.max.y);
          const candidate = { time, error, centre: box.getCenter(V()), width: box.getSize(V()) };
          candidates.push(candidate); if (!best || error < best.error) best = candidate;
        }
        demand(best?.error <= .03, `The held grip cannot reach this surface without moving the feet vertically (nearest gap ${best?.error.toFixed(3)} m).`);
        demand(best.width.x + .04 < surface.max.x - surface.min.x && best.width.z + .04 < surface.max.z - surface.min.z, 'The item is too large for this surface.');
        let stance, route, blocked;
        function supportedAt(point, width) {
          for (const x of [-.45, 0, .45]) for (const z of [-.45, 0, .45]) {
            const origin = new THREE.Vector3(point.x + x * width.x, surface.max.y + .06, point.z + z * width.z);
            const hit = new THREE.Raycaster(origin, new THREE.Vector3(0, -1, 0), 0, .12).intersectObject(r.get(support).instance.pivot, true)[0];
            if (!hit || Math.abs(hit.point.y - surface.max.y) > .03) return false;
          }
          return true;
        }
        // A hand at the right height can still put the character inside a solid
        // crate. Choose among reachable phases using the actual approach route,
        // rather than accepting the smallest height error in isolation.
        for (const candidate of candidates.filter(c => c.error <= .03).sort((a, b) => a.error - b.error)) {
          const at = r.position(actor), marginX = candidate.width.x / 2 + .025, marginZ = candidate.width.z / 2 + .025;
          const near = new THREE.Vector3(THREE.MathUtils.clamp(at.x, surface.min.x + marginX, surface.max.x - marginX), surface.max.y, THREE.MathUtils.clamp(at.z, surface.min.z + marginZ, surface.max.z - marginZ));
          for (const point of [near, destination]) {
            if (!supportedAt(point, candidate.width)) continue;
            const stand = new THREE.Vector3(point.x - candidate.centre.x, floor, point.z - candidate.centre.z);
            for (const via of [[], [stand.clone().add(new THREE.Vector3(0, 0, -.8))]]) {
              try { route = motion(actor, stand, { pace: () => pace, via }); stance = stand; best = candidate; break; }
              catch (error) { blocked = error; }
            }
            if (route) break;
          }
          if (route) break;
        }
        demand(route, blocked?.message ?? 'No supported placement stance is reachable.');
        let phase = 'approach', elapsed = 0, released = false;
        function pose(time) { donor.rawPose(time); r.copyPose(actor, donor.actor); r.syncAttachments(); }
        return {
          update(p) { pace = p.pace ?? 1; },
          start() { r.own(actor); r.own(item); },
          tick(dt) {
            if (phase === 'approach') { if (route.tick(dt)) phase = 'align'; return; }
            if (phase === 'align') { if (face(actor, 0, dt)) { phase = 'reach'; elapsed = 0; r.setPosition(actor, stance, 0); } return; }
            elapsed += dt * pace;
            if (phase === 'reach') {
              const time = Math.max(best.time, donor.duration - elapsed); pose(time);
              if (time <= best.time) {
                const actual = r.bounds(item), top = r.bounds(support);
                demand(Math.abs(actual.min.y - top.max.y) <= .03 && actual.min.x >= top.min.x && actual.max.x <= top.max.x && actual.min.z >= top.min.z && actual.max.z <= top.max.z, 'Release does not meet the actual support surface.');
                demand(supportedAt(actual.getCenter(V()), actual.getSize(V())), 'The item has no actual mesh support below it.');
                world.release({ actor, item, support }); released = true; phase = 'withdraw'; elapsed = 0;
              }
            } else {
              pose(Math.min(donor.duration - 1e-6, best.time + elapsed));
              if (elapsed >= donor.duration - best.time) { idle(actor); return { done: true, evidence: { released, support, bottomGapM: Math.abs(r.bounds(item).min.y - r.bounds(support).max.y), scope: 'Support/bounds proxies, not full arm collision.' } }; }
            }
          },
          cancel() { r.syncAttachments(); }, dispose() { donor.dispose(); },
        };
      } catch (error) { donor.dispose(); throw error; }
    }
    if (['grasp', 'strike', 'support'].includes(spec.family)) {
      assertFree(actor, spec.family === 'strike' ? tool : null);
      if (spec.family === 'support') demand(!world.sitters(target).length, 'Seat is occupied.');
      const affected = item ?? target, fit = await solver(actor, affected, spec.family === 'grasp' ? 'grasp' : spec.family === 'strike' ? 'strike' : 'support');
      try {
        const { rig, stance, yaw } = fit;
        const options = { pace: () => pace, ignore: [...(spec.family === 'grasp' ? [affected] : []), ...(tool ? [tool] : [])] };
        let route;
        try { route = motion(actor, stance, options); }
        catch (error) {
          if (spec.family !== 'support') throw error;
          const front = stance.clone().add(new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)).multiplyScalar(.9));
          route = motion(actor, stance, { ...options, via: [front] });
        }
        let phase = 'approach', elapsed = 0, grasped = false;
        return {
          update(p) { pace = p.pace ?? 1; },
          start() {
            assertFree(actor, spec.family === 'strike' ? tool : null); r.own(actor); r.own(affected);
            if (spec.family === 'strike' && !world.holding(tool)) {
              // Equip with the same measured calibration as the strike lab.
              // This initial equipment step is not advertised as a pickup.
              rig.pose(0); const weapon = rig.grip.children[0]; weapon.updateWorldMatrix(true, false);
              const model = r.get(tool).instance.model; model.updateMatrix();
              const grip = rig.actor.model.getObjectByName(r.bone(actor, 'rightHand').name).matrixWorld.clone().invert().multiply(weapon.matrixWorld).multiply(model.matrix.clone().invert());
              r.grasp(actor, tool, grip); grasped = true;
            }
          },
          tick(dt) {
            if (phase === 'approach') { if (route.tick(dt)) phase = 'align'; return; }
            if (phase === 'align') { if (face(actor, yaw, dt)) { phase = 'contact'; r.setPosition(actor, stance, yaw); } return; }
            elapsed = Math.min(rig.duration, elapsed + dt * pace);
            rig.pose(Math.min(rig.duration - 1e-6, elapsed)); r.copyPose(actor, rig.actor);
            if (spec.family === 'grasp' && !grasped && elapsed >= rig.eventPhase * rig.duration) {
              demand(!world.holding(item) && !world.heldBy(actor).length, 'The hand or item became occupied.');
              // Sample the exact event even if this frame crossed it. Otherwise
              // the result would depend on the display's frame rate.
              rig.pose(rig.eventPhase * rig.duration); r.copyPose(actor, rig.actor);
              const hand = r.bone(actor, 'rightHand');
              let finger; try { finger = r.bone(actor, 'rightMiddleProximal'); } catch { finger = hand; }
              const palm = hand.getWorldPosition(V()).lerp(finger.getWorldPosition(V()), .5), centre = r.bounds(item).getCenter(V());
              demand(palm.distanceTo(centre) <= .03, 'The live hand did not reach the item.');
              r.grasp(actor, item, hand.matrixWorld.clone().invert().multiply(r.get(item).instance.pivot.matrixWorld)); grasped = true;
              rig.pose(Math.min(rig.duration - 1e-6, elapsed)); r.copyPose(actor, rig.actor);
            }
            r.syncAttachments();
            if (elapsed >= rig.duration) {
              if (spec.family === 'grasp') demand(grasped, 'The grasp event did not occur.');
              if (spec.family === 'support') world.sit(actor, target);
              // Sitting holds the fitted pose; a strike ends safely after one cycle.
              if (spec.family !== 'support') idle(actor);
              r.syncAttachments();
              return { done: true, evidence: { profile: spec.family, grasped, fit: rig.result, scope: 'Existing fitted component plus approach; no whole-body collision certification.' } };
            }
          },
          cancel() { r.syncAttachments(); }, dispose() { rig.dispose(); },
        };
      } catch (error) { fit.rig.dispose(); throw error; }
    }
    throw Error(`Controller not implemented: ${step.type}`);
  };
}
