// Targeted ground movement. Read all rendered positions before moving anything,
// so following does not depend on the order models finished loading.
const angle = delta => Math.atan2(Math.sin(delta), Math.cos(delta));
const position = subject => subject.instances[0]?.pivot.position ?? subject.home;
const radius = subject => Math.hypot(subject.footprint.width, subject.footprint.depth) / 2;

export function updateInteractions(subjects, dt, stage) {
  const live = new Map([...subjects].filter(([, s]) => s && !s.leaving));
  const positions = new Map([...live].map(([id, s]) => { const p = position(s); return [id, { x: p.x, z: p.z }]; }));
  dt = Math.max(0, Math.min(dt, .1));
  for (const [id, subject] of live) {
    if (subject.instances[0]?.actionOwned) continue; // Persistent runtime is the sole pose writer.
    const relation = subject.plan.interaction, p = positions.get(id);
    if (!relation) {
      if (subject.interaction) {
        // Resume ordinary movement from the current location, not the old loop.
        subject.home.set(p.x, 0, p.z);
        Object.assign(subject.state, { x: p.x, z: p.z, travel: 0 });
        subject.travelled = stage.pathLength; // the existing loop is centred at this phase
        subject.interaction = null;
      }
      continue;
    }
    if (subject.interaction?.kind !== relation.kind || subject.interaction?.target !== relation.target)
      subject.interaction = { ...relation, arrived: false, moving: false };
    const control = subject.interaction, target = live.get(relation.target), q = positions.get(relation.target);
    const clips = Object.entries(subject.def.clips);
    const moving = clips.filter(([, spec]) => spec.speed > 0 && !spec.once);
    const walk = moving.reduce((best, clip) => !best || clip[1].speed < best[1].speed ? clip : best, null);
    // Respect a clearly requested running clip; otherwise use the existing walk.
    const requested = moving.find(([name]) => subject.plan.clips[name] > .5);
    const motion = requested ?? walk;
    const idle = clips.find(([, spec]) => !spec.speed && !spec.once && /standing|idle|still/i.test(spec.describe));
    let yaw = subject.state.yaw, speed = 0, x = p.x, z = p.z;
    if (q && target && motion && idle) {
      const dx = q.x - p.x, dz = q.z - p.z, distance = Math.hypot(dx, dz);
      const safe = radius(subject) + radius(target) + .25;
      const stop = safe + (relation.kind === 'follow' ? .5 : 0);
      const remaining = distance - stop;
      const tooClose = distance < safe - .03;
      let mx = dx, mz = dz, error = remaining;
      if (relation.kind === 'follow') {
        // Follow a point behind the target, rather than staying on whichever
        // side the follower happened to spawn. Steer around the target's body.
        mx -= Math.sin(target.state.yaw) * stop;
        mz -= Math.cos(target.state.yaw) * stop;
        error = Math.hypot(mx, mz);
        const t = Math.max(0, Math.min(1, (dx * mx + dz * mz) / (error * error || 1)));
        if (Math.hypot(t * mx - dx, t * mz - dz) < safe && distance >= safe) {
          const from = Math.atan2(-dx, -dz), turn = Math.max(-.35, Math.min(.35, angle(target.state.yaw + Math.PI - from)));
          const ring = distance / Math.cos(turn) + .02;
          mx = dx + Math.sin(from + turn) * ring;
          mz = dz + Math.cos(from + turn) * ring;
        }
      }
      // Approach finishes once. Follow starts again only after its target opens a gap.
      if (relation.kind === 'approach' && Math.abs(remaining) <= .03) control.arrived = true;
      control.moving = tooClose || (relation.kind === 'approach' ? !control.arrived && remaining > .03
        : error > (control.moving ? .03 : .18));
      if (tooClose) { mx = -dx; mz = -dz; error = safe - distance; }
      const length = Math.hypot(mx, mz);
      const desiredYaw = !control.moving && distance > 1e-6 ? Math.atan2(dx, dz) : length > 1e-6 ? Math.atan2(mx, mz) : yaw;
      yaw += angle(desiredYaw - yaw) * (1 - Math.exp(-8 * dt));
      if (control.moving) {
        const maximum = motion[1].speed * subject.plan.pace * subject.plan.scale;
        speed = maximum * Math.min(1, error / .6) * Math.max(0, Math.cos(angle(desiredYaw - yaw)));
        const step = Math.min(error, speed * dt);
        x += (length > 1e-6 ? mx / length : Math.sin(yaw)) * step;
        z += (length > 1e-6 ? mz / length : Math.cos(yaw)) * step;
      }
    }
    const maximum = motion ? motion[1].speed * subject.plan.pace * subject.plan.scale : 0;
    const weight = maximum > 0 ? speed / maximum : 0;
    Object.assign(control, { x, z, yaw, clips: idle && motion ? { [idle[0]]: 1 - weight, [motion[0]]: weight } : {} });
    subject.home.set(x, 0, z);
    subject.heading = yaw;
  }
}
