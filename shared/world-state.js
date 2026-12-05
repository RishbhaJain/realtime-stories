// Plain execution state: asset definitions and Three.js objects live elsewhere.
export const WORLD_VERSION = 1;
export const validId = id => typeof id === 'string' && /^[a-zA-Z0-9][\w:.-]{0,127}$/.test(id);
const copy = value => structuredClone(value);
const demand = (condition, message) => { if (!condition) throw Error(message); };
const vector = (value, length) => Array.isArray(value) && value.length === length && value.every(Number.isFinite);

export function createWorldState(snapshot) {
  const entities = new Map(), holdings = new Map(), supports = new Map(), seatings = new Map();
  let version = 0;
  const requireEntity = id => { demand(entities.has(id), `Missing instance: ${id}`); return entities.get(id); };
  function validateSupport(item, support) {
    requireEntity(item); requireEntity(support);
    const seen = new Set([item]);
    for (let parent = support; parent; parent = supports.get(parent)) { demand(!seen.has(parent), 'Support cycle.'); seen.add(parent); }
  }
  function add(entity) {
    demand(validId(entity?.id) && validId(entity?.assetId), 'Invalid instance or asset ID.');
    demand(!entities.has(entity.id), `Duplicate instance: ${entity.id}`);
    demand(vector(entity.position ?? [0, 0, 0], 3), 'Invalid instance position.');
    entities.set(entity.id, { id: entity.id, assetId: entity.assetId, position: copy(entity.position ?? [0, 0, 0]), state: copy(entity.state ?? {}) });
    version++;
    return entity.id;
  }
  function hold({ actor, item, hand = 'right', grip }) {
    requireEntity(actor); requireEntity(item);
    demand(actor !== item && ['left', 'right'].includes(hand), 'Invalid holding roles.');
    demand(!holdings.has(item), 'Item is already held.');
    demand(![...holdings.values()].some(h => h.actor === actor && h.hand === hand), 'Hand is occupied.');
    demand(vector(grip, 16), 'A grasp requires a measured hand-relative frame.');
    // Do not allow cycles, even if a caller incorrectly declares a prop as actor.
    for (let parent = actor; parent; parent = holdings.get(parent)?.actor) demand(parent !== item, 'Attachment cycle.');
    holdings.set(item, { actor, item, hand, grip: copy(grip) }); supports.delete(item); version++;
  }
  function release({ actor, item, support = null }) {
    const held = holdings.get(item);
    demand(held?.actor === actor, 'Only the current holder can release an item.');
    if (support != null) { demand(support !== actor, 'Invalid support.'); validateSupport(item, support); }
    holdings.delete(item);
    if (support != null) supports.set(item, support); else supports.delete(item);
    version++;
  }
  const world = {
    add, hold, release,
    sit(actor, target) {
      requireEntity(actor); requireEntity(target);
      demand(actor !== target && !seatings.has(actor), 'Actor is already seated.');
      demand(![...seatings.values()].includes(target), 'Seat is occupied.');
      seatings.set(actor, target); version++;
    },
    stand(actor) { demand(seatings.has(actor), 'Actor is not seated.'); seatings.delete(actor); version++; },
    seating: actor => seatings.get(actor) ?? null,
    sitters: target => [...seatings].filter(([, seat]) => seat === target).map(([actor]) => actor),
    supportItem(item, support) {
      demand(!holdings.has(item), 'A held item cannot also rest on a surface.');
      validateSupport(item, support);
      supports.set(item, support); version++;
    },
    get: id => entities.has(id) ? copy(entities.get(id)) : null,
    list: () => [...entities.values()].map(copy),
    holding: item => holdings.has(item) ? copy(holdings.get(item)) : null,
    heldBy: actor => [...holdings.values()].filter(h => h.actor === actor).map(copy),
    support: item => supports.get(item) ?? null,
    setPosition(id, position) { demand(vector(position, 3), 'Invalid position.'); requireEntity(id).position = copy(position); },
    setState(id, field, value) { demand(validId(field) && !['__proto__', 'constructor', 'prototype'].includes(field), 'Invalid state field.'); requireEntity(id).state[field] = copy(value); version++; },
    snapshot: () => ({ schemaVersion: WORLD_VERSION, entities: [...entities.values()].map(copy), holdings: [...holdings.values()].map(copy), supports: [...supports].map(([item, support]) => ({ item, support })), seatings: [...seatings].map(([actor, target]) => ({ actor, target })) }),
    get version() { return version; },
  };
  if (snapshot != null) {
    demand(snapshot.schemaVersion === WORLD_VERSION && Array.isArray(snapshot.entities) && Array.isArray(snapshot.holdings) && Array.isArray(snapshot.supports), 'Unsupported world snapshot.');
    snapshot.entities.forEach(add);
    for (const relation of snapshot.supports) {
      demand(!supports.has(relation.item), 'Duplicate support relation.');
      world.supportItem(relation.item, relation.support);
    }
    for (const relation of snapshot.holdings) { demand(!supports.has(relation.item), 'A snapshot item cannot be held and supported.'); hold(relation); }
    demand(Array.isArray(snapshot.seatings ?? []), 'Invalid seating snapshot.');
    for (const relation of snapshot.seatings ?? []) world.sit(relation.actor, relation.target);
  }
  return world;
}
