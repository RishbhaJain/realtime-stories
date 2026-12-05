import { validateActionPlan, actionIdentity } from '../../shared/action-plan.js';
import { actionResources } from '../../shared/action-registry.js';

export function createActionRuntime({ world, prepare, onEvent = () => {} }) {
  const records = new Map(), locks = new Map(), pending = new Set();
  let revision = 0, epoch = 0, disposed = false;
  const emit = (record, phase, detail) => { record.phase = phase; record.detail = detail ?? null; onEvent({ id: record.step.id, type: record.step.type, phase, detail: record.detail }); };
  function unlock(record) { for (const [key, owner] of locks) if (owner === record) locks.delete(key); }
  function stop(record, phase = 'cancelled', reason = 'Superseded action.') {
    record.token = null;
    try { record.controller?.cancel?.(reason); } finally { record.controller?.dispose?.(); record.controller = null; unlock(record); emit(record, phase, reason); }
  }
  function fail(record, error) { stop(record, 'failed', String(error?.message ?? error)); }
  function pump() {
    if (disposed) return;
    for (const record of records.values()) {
      if (record.phase !== 'queued') continue;
      const dependencies = record.step.after.map(id => records.get(id));
      if (dependencies.some(r => !r || ['failed', 'blocked', 'cancelled'].includes(r.phase))) { emit(record, 'blocked', 'A prerequisite did not complete.'); continue; }
      if (dependencies.some(r => r.phase !== 'completed')) continue;
      const resources = actionResources(record.step);
      if (resources.some(key => locks.has(key))) continue;
      resources.forEach(key => locks.set(key, record));
      const token = record.token = {}, session = epoch;
      emit(record, 'preparing');
      const task = Promise.resolve().then(() => prepare(record.step, { world })).then(controller => {
        if (disposed || epoch !== session || record.token !== token) { controller?.dispose?.(); return; }
        if (!controller || typeof controller.tick !== 'function') throw Error('The action has no controller.');
        record.controller = controller;
        controller.start?.(); emit(record, 'running');
      }).catch(error => { if (record.token === token) fail(record, error); }).finally(() => pending.delete(task));
      pending.add(task);
    }
  }
  return {
    submit(steps, inputRevision = revision + 1) {
      if (disposed) throw Error('Runtime is disposed.');
      if (!Number.isSafeInteger(inputRevision) || inputRevision < revision) return false;
      const clean = validateActionPlan(steps, world), wanted = new Map(clean.map(step => [step.id, step]));
      // Validate the entire update before cancelling anything.
      for (const step of clean) {
        const existing = records.get(step.id);
        if (existing && actionIdentity(existing.step) !== actionIdentity(step)) throw Error('An action ID cannot be reused for different semantics.');
      }
      revision = inputRevision;
      for (const record of records.values()) if (['queued', 'preparing', 'running'].includes(record.phase) && !wanted.has(record.step.id)) stop(record);
      for (const step of clean) {
        const existing = records.get(step.id);
        if (existing) { existing.step.parameters = step.parameters; existing.controller?.update?.(step.parameters); }
        else records.set(step.id, { step, phase: 'queued', controller: null, token: null, detail: null });
      }
      pump(); return true;
    },
    tick(dt) {
      if (!Number.isFinite(dt) || dt < 0 || disposed) return;
      for (const record of records.values()) if (record.phase === 'running') {
        try {
          const result = record.controller.tick(Math.min(dt, .1));
          if (result?.done) { record.controller.dispose?.(); record.controller = null; unlock(record); emit(record, 'completed', result.evidence); }
        } catch (error) { fail(record, error); }
      }
      pump();
    },
    async settle() { while (pending.size) await Promise.all([...pending]); },
    cancel(reason = 'Cancelled.') { revision++; for (const record of records.values()) if (['queued', 'preparing', 'running'].includes(record.phase)) stop(record, 'cancelled', reason); },
    dispose() { this.cancel('Session ended.'); epoch++; disposed = true; },
    get revision() { return revision; },
    get records() { return [...records.values()].map(r => ({ step: structuredClone(r.step), phase: r.phase, detail: structuredClone(r.detail) })); },
    get busy() { return [...records.values()].some(r => ['queued', 'preparing', 'running'].includes(r.phase)); },
  };
}
