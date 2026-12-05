import { HUMANOID_ACTIONS } from './catalog/actions.js';

const body = ['idle', 'look_around', 'talk', 'fold_arms', 'tired', 'dance', 'samba', 'celebrate', 'cry', 'surprise', 'nod', 'shake_head', 'sit_ground', 'jump', 'backflip', 'roll'];
const travel = ['walk', 'jog', 'sprint', 'sneak', 'crawl', 'zombie_walk'];
const entry = (family, roles, options = {}) => ({ family, roles, support: 'controller', ...options });
export const ACTIONS = Object.freeze({
  ...Object.fromEntries(body.map(type => [type, entry('clip', ['actor'], { clip: type, description: HUMANOID_ACTIONS[type].describe, scope: 'Body motion; no object contact or whole-body collision certification.' })])),
  ...Object.fromEntries(travel.map(type => [type, entry('move', ['actor', 'target'], { clip: type, description: HUMANOID_ACTIONS[type].describe })])),
  approach: entry('move', ['actor', 'target'], { clip: 'walk', description: 'Approach and stop clear of a target' }),
  follow: entry('follow', ['actor', 'target'], { clip: 'walk', description: 'Follow a moving target until cancelled or the requested duration ends' }),
  pick_up: entry('grasp', ['actor', 'item'], { description: 'Approach and grasp a reachable small prop' }),
  place: entry('place', ['actor', 'item', 'support'], { description: 'Carry a held prop to a surface and release it' }),
  chop: entry('strike', ['actor', 'target', 'tool'], { description: 'Approach and chop using the existing strike fit', requiredAssets: ['axe'] }),
  sit: entry('support', ['actor', 'target'], { description: 'Approach a fitted seat and hold its seated pose' }),
  stand: entry('stand', ['actor'], { description: 'Stand up from the current seat', scope: 'Procedural pose transition with leg IK, not a captured stand animation.' }),
  tree_posture: entry('world', ['target'], { description: 'Apply an explicit standing or fallen tree goal' }),
});

export function actionResources(step) {
  const resources = step.roles.actor ? [`${step.roles.actor}:body`] : [`${step.roles.target}:state`];
  if (step.roles.item) resources.push(`${step.roles.item}:ownership`);
  if (step.roles.tool) resources.push(`${step.roles.tool}:ownership`);
  if (step.type === 'sit') resources.push(`${step.roles.target}:seat`);
  return resources;
}
