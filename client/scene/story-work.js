// The story page asks for the same opt-in work questions as the agent lab,
// then hides the catalog copies that the fitted rig replaces.

export function storySceneBody(next, previous, {persistent=false}={}) {
  return {
    page: next.text,
    story: next.story,
    active: [...previous.active],
    setting: previous.setting,
    built: previous.build != null,
    work: true,
    ...(persistent?{persistent:true}:{}),
  };
}

// Catalog ids drawn again inside the fitted rig. The loose axe is part of the
// chop rig, so the separate axe model has to stay hidden too.
export function workParticipants(intent) {
  if (!intent || intent.profile === 'world') return [];
  const ids = [intent.actorId, intent.targetId];
  if (intent.pedestal) ids.push(intent.pedestal);
  if (intent.profile === 'strike') ids.push('axe');
  if (intent.destination) ids.push(intent.destination);
  for (const companion of intent.companions ?? []) ids.push(companion.actorId);
  return [...new Set(ids.filter(Boolean))];
}

const choice = value => ({ type: 'choice', choice: value, probabilities: { [value]: 1 } });

// Exact sentences that can run from her validated profiles when no API key is configured.
export const WORK_FIXTURES = [
  { text: 'A farmer chops an oak tree.', present: ['farmer', 'oak_tree', 'axe'], actor: 'farmer', action: 'chop', target: 'oak_tree' },
  { text: 'A farmer picks up an apple from a coffee table.', present: ['farmer', 'apple', 'coffee_table'], actor: 'farmer', action: 'pick_up', target: 'apple', support: 'coffee_table' },
  { text: 'A mannequin sits on a wooden chair.', present: ['mannequin', 'wooden_chair'], actor: 'mannequin', action: 'sit', target: 'wooden_chair' },
  { text: 'A farmer picks up an apple from a coffee table and carries it to a wooden crate.', present: ['farmer', 'apple', 'coffee_table', 'crate'], actor: 'farmer', action: 'carry', target: 'apple', support: 'coffee_table', destination: 'crate' },
];

export function fixtureFor(text) {
  const fixture = WORK_FIXTURES.find(item => item.text === text.trim());
  if (!fixture) return null;
  const answers = {};
  for (const id of fixture.present) answers[id + '.present'] = { type: 'noul', noul: 1 };
  answers[fixture.actor + '.work'] = choice(fixture.action);
  answers[fixture.actor + '.work_target'] = choice(fixture.target);
  if (fixture.support) answers[fixture.actor + '.work_support'] = choice(fixture.support);
  if (fixture.destination) answers[fixture.actor + '.work_destination'] = choice(fixture.destination);
  return { text: fixture.text, answers };
}
