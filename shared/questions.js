/*
 * Builds Jev questions from the catalog. Keys are dotted paths:
 *   scene.<section>.<control>   scenery (sections as in docs/SCENERY.md: place, lighting, camera, fog…)
 *   cast.<control>              which models the text asks for (slots, unlisted)
 *   group.<category>.present    "any bird?" and the like
 *   <subject id>.<control>      one subject's presence and details
 * The same builders run on the server (to ask) and in the browser (to label the readings panel).
 *
 * Request plan: the scene and cast questions and one presence question per subject are
 * always asked; a subject's detail questions are asked only while it is on
 * stage or has just been detected, and the place's land questions only when the
 * place changes (see server/scene-decision.js).
 */
import { settings, subjects, byId, CATEGORIES } from './catalog/index.js';
import {assetStateQuestions} from './asset-state.js';

const noul = (instructions, criteria) => ({ type: 'noul', instructions, ...(criteria && { criteria }) });
const choice = (instructions, criteria) => ({ type: 'choice', instructions, criteria });
const score = (instructions, criteria) => ({ type: 'score', instructions, criteria });

// Sent once per request as part of the state, so guidance shared by many questions is not repeated in each.
export const STATE_TASK = 'A live 3D scene illustrates one page of a children\'s storybook while it is typed, using only a catalog of 3D models. ' +
  '"page" is the page being drawn; "story" holds the earlier pages, as context only. Questions about "the text" or "the final scene" mean this page\'s scene. ' +
  'Use the earlier pages to resolve what the page refers to (who "she" or "the dog" is, their colors) and keep the place, time and weather unless the page changes them. ' +
  'A character from earlier pages is in this scene only if the page includes or implies it. Later words can revise, replace or remove earlier ones. ' +
  'When asked whether the scene includes a model, answer no if it is absent, removed, negated, only a metaphor, or a different kind of thing was asked for. ' +
  'Models are cast only for who and what the page is about: characters, and things they use or touch or that the text singles out. Whatever only makes up the place (a forest\'s trees, plants on the ground, rocks, the sea) is scenery, drawn from the questions about the place: answer no for it in cast and presence questions. ' +
  'Words about how the scene is filmed (the camera, lens, shot, angle, zoom) describe the view, not an object in the scene. ' +
  'For the camera, lighting, atmosphere and scenery of the place, choose what a film director would to make this moment look its best and most lively: infer from the tone, setting and action, and follow the text wherever it states them. ' +
  'Everything chosen must be believable for this place, time of day and weather; a good director adds atmosphere, not clutter. ' +
  'When the text does not state the place, time or weather, infer the most likely ones from who is there and what they are doing, and fill the scene in as that place would look (weather, particles, things in the sky), keeping only what is believable there.';

// Jev sees the most recent earlier pages that fit in STORY_CHARS; the browser sends only those.
export const PAGE_CHARS = 1500;
export const STORY_CHARS = 6000;
export function recentPages(pages) {
  let used = 0, start = pages.length;
  while (start > 0 && (used += pages[start - 1].length + 1) <= STORY_CHARS) start--;
  return pages.slice(start);
}
export const storyContext = pages => recentPages(pages).map(page => '- ' + page).join('\n');

export const EMOTIONS = {
  neutral: 'Flat, calm or matter-of-fact; no emotional charge.',
  happy: 'Pleased, warm, amused, affectionate or relieved.',
  sad: 'Hurt, disappointed, lonely or let down.',
  angry: 'Irritated, offended, accusatory or hostile.',
  surprised: 'Caught off guard by something unexpected, good or bad.',
  fear: 'Anxious, threatened, dreading what comes next.',
  disgust: 'Repulsed, grossed out or morally revolted.',
  contempt: 'Looking down on someone, mocking or dismissive.',
};
export const INTENSITY = ['Barely registers', 'A slight flicker of the feeling', 'Clearly felt', 'Strongly felt', 'Overwhelming'];

export const TIMES = {
  day: 'Daytime',
  golden: 'Sunrise or sunset: warm, low sun',
  dusk: 'Twilight just after sunset or before dawn',
  night: 'Night',
};
export const LIGHT_DIRECTIONS = {
  front: 'From in front: even and clear', side: 'From one side: shape and long shadows',
  back: 'From behind: glowing outlines and silhouettes', top: 'From straight overhead: harsh midday light',
};
export const SHOTS = {
  wide: 'Wide shot showing the whole scene with space around it',
  medium: 'Medium shot of the subjects',
  close: 'Close-up on the main subject',
  extreme_close: 'Extreme close-up on a face or small detail',
  low: 'Low angle looking up, making the subjects grand or threatening',
  high: 'High angle or bird\'s-eye view looking down, making them small or showing the layout',
  ground: 'At ground level, as a small creature would see it',
};
export const CAMERA_SIDES = {
  front: 'From the front', left: 'From the left side', right: 'From the right side', behind: 'From behind the subjects',
  over_shoulder: 'Over one character\'s shoulder, looking at another',
};
export const CAMERA_MOVES = {
  still: 'Still: most moments, unless one below clearly fits', follow: 'Follows a moving character: chases, journeys',
  push_in: 'Slowly pushes in: tension, emotion, discovery', pull_back: 'Slowly pulls back to reveal the scene: endings, scale, loneliness',
  orbit: 'Circles around the scene: celebration, wonder', pan: 'Pans slowly across the scene: calm, establishing a place',
  handheld: 'Shaky and handheld: chaos, panic, action',
};
export const GRADES = { neutral: 'Natural colours', warm: 'Warm, golden', cool: 'Cool, blue', green: 'Sickly green', pink: 'Soft pink, dreamy', purple: 'Purple, magical' };
export const MOONS = { none: 'No moon', full: 'Full moon', crescent: 'Crescent moon' };
export const PRECIPITATION = { clear: 'Nothing: dry weather', rain: 'Rain', snow: 'Snow', hail: 'Hail' };
// Water beside the stage, behind it as the camera first sees it (client/scene/land.js).
export const WATERS = { none: 'Away from water', river: 'On the bank of a river or stream', shore: 'On the shore of the sea or a lake (a beach, harbour or lakeside)' };
// Ambient particles, each its own yes/no so several can show at once.
export const PARTICLES = {
  fireflies: 'glowing fireflies in the air', leaves: 'falling or blowing leaves', petals: 'falling flower petals or blossoms',
  bubbles: 'floating bubbles', dust: 'blowing dust or sand', sparkles: 'magic sparkles or glitter in the air', confetti: 'falling confetti',
};
// What a subject on stage gives off: light, and particles from itself.
export const SUBJECT_LIGHTS = {
  none: 'No light', fire: 'Flickering firelight (fire, candle, torch)', warm: 'Steady warm light (lamp, bulb)',
  white: 'Bright white light', cool: 'Cool blue light (screen, moonlight)', magic: 'Coloured or magical glow',
};
export const SUBJECT_EMISSIONS = { none: 'Nothing', smoke: 'Smoke', sparks: 'Sparks', steam: 'Steam', sparkles: 'Magic sparkles', bubbles: 'Bubbles' };
// Surroundings height score → metres where the place's sky begins.
export const COLORS = {
  original: 'Its own original color (no color stated for it)', white: 'White', black: 'Black', red: 'Red', orange: 'Orange',
  yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple', pink: 'Pink', brown: 'Brown', gray: 'Grey or silver', gold: 'Gold',
};

export const COUNTS = { 1: 'One', 2: 'Two', 3: 'Three', 4: 'Four', 6: 'Several (five to seven)', 8: 'Many: a group, herd, flock, crowd or field of them' };
export const SIDES = { left: 'On the left side', center: 'In the center', right: 'On the right side', unspecified: 'No left or right position is stated' };
export const DEPTHS = { front: 'In the foreground, close to the viewer', middle: 'In the middle distance', back: 'In the background, far away', unspecified: 'No near or far position is stated' };
export const FACINGS = { viewer: 'Facing the viewer', left: 'Facing or heading to the left', right: 'Facing or heading to the right', away: 'Facing away from the viewer', unspecified: 'No direction is stated' };
export const SIZES = ['Tiny, toy-sized', 'Smaller than usual', 'Its normal real-world size', 'Bigger than usual', 'Giant, towering over everything'];
export const PACES = ['Very slow, sluggish', 'Slow and relaxed', 'Normal speed', 'Fast and energetic', 'Very fast, frantic'];

export function sceneQuestions() {
  return {
    'scene.place.setting': choice('What kind of place is this scene in? When the text does not say, infer it from who is there and what they are doing.',
      Object.fromEntries(settings.map(s => [s.id, s.label + ': ' + s.describe]))),
    'scene.lighting.time': choice('What time of day is it? When the text does not say, infer the most likely.', TIMES),
    'scene.lighting.direction': choice('Where should the main light come from?', LIGHT_DIRECTIONS),
    'scene.lighting.spotlight': noul('Should a theatre-style spotlight pick out the main subject, with the rest darker? Only for a stage, a show or a dramatic reveal; sunlight, moonlight and lamps are not spotlights.'),
    'scene.camera.shot': choice('Which shot best tells this moment? Go wide only when the place itself has much to show (a forest, mountains, a beach, snowy land, a town); in an open, empty place frame the subjects closer.', SHOTS),
    'scene.camera.side': choice('From which side would a director film this moment?', CAMERA_SIDES),
    'scene.camera.lens': score('Which lens suits this moment?', ['Very wide angle, distorted', 'Wide angle', 'Normal lens', 'Zoomed in, telephoto', 'Strongly zoomed in, flattened']),
    'scene.camera.tilt': noul('Should the camera tilt to a slanted, uneasy (Dutch) angle?'),
    'scene.camera.move': choice('How does the camera move? Keep it still unless the moment needs movement.', CAMERA_MOVES),
    'scene.look.glow': score('How much should lights and bright things glow?', ['No glow', 'Subtle', 'Soft glow', 'Strong glow', 'Dreamy, blooming']),
    'scene.look.vignette': score('How much should the picture\'s edges darken?', ['Not at all', 'Barely', 'Gently', 'Clearly', 'Heavily, like a spyglass']),
    'scene.look.grade': choice('Which colour tone suits this moment?', GRADES),
    'scene.look.miniature': noul('Should the scene have a tiny toy-world (tilt-shift) look?'),
    'scene.fog.density': score('How foggy or hazy is the air? Clear unless the text says or clearly implies fog, mist, haze or smoke.', ['Clear air', 'Slight haze', 'Misty', 'Foggy', 'Dense fog']),
    'scene.fog.ground': noul('Does the text say or clearly imply low mist lying on the ground (a misty morning, a foggy moor)?'),
    'scene.sky.clouds': score('How cloudy should the visible sky be (clear when no sky is visible)?', ['Clear sky', 'A few clouds', 'Partly cloudy', 'Mostly cloudy', 'Completely overcast']),
    'scene.sky.moon': choice('Which moon, if any, should show in the visible sky?', MOONS),
    'scene.sky.stars': noul('Should stars show in the visible sky?'),
    'scene.sky.shooting_stars': noul('Should shooting stars cross the visible sky?'),
    'scene.precipitation.type': choice('What, if anything, should be falling from the sky?', PRECIPITATION),
    'scene.precipitation.amount': score('How heavy should the rain, snow or hail be?', ['None', 'Light', 'Moderate', 'Heavy', 'Downpour or blizzard']),
    'scene.precipitation.lightning': noul('Should there be thunder and lightning?'),
    'scene.wind.strength': score('How windy should it be?', ['Still air', 'Light breeze', 'Steady wind', 'Strong wind', 'Storm or gale']),
    ...Object.fromEntries(Object.entries(PARTICLES).map(([name, what]) => ['scene.particles.' + name, noul(`Should this scene show ${what}? Yes only if likely for this place and moment.`)])),
    'scene.ground.snow': score('How much snow should lie on the ground?', ['None', 'A light dusting', 'Patchy snow', 'Snow-covered', 'Deep snow']),
    'scene.ground.puddles': score('How wet should the ground be?', ['Dry', 'Damp', 'A few puddles', 'Many puddles', 'Flooded']),
    'scene.ground.current': score('If there is a river or stream, how fast does it flow?', ['Still', 'Slow', 'Gently flowing', 'Fast', 'Rushing rapids']),
    'cast.unlisted': noul('Does the text name a person, creature or object to show that none of these models could stand for: ' +
      subjects.map(s => s.label).join(', ') + '? The place, ground, water, sky (sun, moon, stars, clouds), light and weather don\'t count.'),
    ...slotQuestions(),
    ...groupQuestions(),
  };
}

// The main subject, chosen among the cast (catalog ids) when there is more than one.
export function mainQuestion(ids) {
  if (ids.length < 2) return {};
  return { 'scene.camera.main': choice('Each option is a model standing in for someone or something in the text. Which one is the story about at this moment, the character the camera should feature?', Object.fromEntries(ids.map(id => [id, 'the ' + byId.get(id).label]))) };
}

/*
 * How the land of a new place lies, asked only when the place changes and only for a
 * place on land: whether water is beside it, how hilly the land is and whether
 * mountains rise in the distance. Its climate and what grows there are its biome's own
 * (shared/catalog/settings.js).
 */
// Asked when the story has earlier pages: whether this page stays where the last one was. If
// so the place is kept as built (see chooseSetting in interpret.js) rather than chosen afresh.
export const samePlaceQuestion = () => ({ 'scene.place.same': noul('Does this page take place in the same place as the previous page?') });

export function placeQuestions(setting) {
  const place = byId.get(setting);
  if (!place?.biome || place.land === false) return {};
  return {
    'scene.place.water': choice('Is the scene beside water?', WATERS),
    'scene.place.hills': score('How hilly is the land around the scene?', ['Flat', 'Gently rolling', 'Hilly', 'Steep hills', 'Mountainous']),
    'scene.place.mountains': noul('Do mountains rise in the distance?'),
  };
}

// "Is there any bird / person / plant…?": lets a generic word pick its best model
// even when no single model looks like a strong match (see interpret.js).
export const GROUPS = [...new Set(subjects.map(s => s.group).filter(Boolean))];
function groupQuestions() {
  return Object.fromEntries(GROUPS.map(group => ['group.' + group + '.present', noul(
    `Does the final scene include any ${CATEGORIES[group]} at all, of any kind? Answer no if it is absent, removed or negated.`)]));
}

/*
 * Casting slots: "which model best depicts the Nth thing mentioned?". They map
 * generic words ("a bird", "a person") to one model, which independent
 * presence questions cannot do; interpret.js accepts a slot pick only when the
 * subject's own presence answer gives it some support.
 */
export const SLOTS = 5;
const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th'];
function slotQuestions() {
  // Labels only: descriptions are already in each presence question, and the
  // slots list every subject, so they dominate the request size.
  const cast = Object.fromEntries(subjects.map(s => [s.id, s.label]));
  return Object.fromEntries(ORDINALS.slice(0, SLOTS).map((ordinal, i) => ['cast.slot' + (i + 1), choice(
    `Only these 3D models can be shown. Which model best depicts the ${ordinal} character or thing the page is about, in the order the text mentions them? ` +
    'Choose the closest available model even when details differ (breed, clothing, species).', cast)]));
}

// Generic words ("a chair") are resolved by the casting slots and group questions,
// so each presence question judges only its own model and stays short.
export function presenceQuestion(subject) {
  let text = `Is the ${subject.label} (model: ${subject.describe}) in the final scene as one of who or what the page is about, not only part of the place?`;
  if (subject.reacts) text += ` Also yes when the text is a personal message to someone; the ${subject.label} then shows its recipient's reaction.`;
  return { [subject.id + '.present']: noul(text) };
}

export function presenceQuestions() {
  return Object.assign({}, ...subjects.map(presenceQuestion));
}

const clipNames = subject => Object.keys(subject.clips ?? {});
export const moves = subject => Boolean(subject.clips || subject.travel || subject.spin || subject.rock);

// The object interaction questions. cast: the ids drawn on this page, so the target
// is chosen among them (default: the whole catalog, for the debug panel).
export function workQuestions(subject, cast = subjects.map(s => s.id), {persistent=false} = {}) {
  const id = subject.id, name = 'the ' + subject.label, q = {};
  if (!(subject.actions === 'humanoid' && ['quaternius','mixamo'].includes(subject.rig))) return q;
  q[id + '.work'] = choice(`Which current object interaction does ${name} perform? Later words override earlier ones. Use none for absent, negated or cancelled instructions; unsupported for a different object interaction.`, {
    none: 'No current object interaction', chop: 'Chop a tree with an axe', pick_up: 'Pick up a small loose object and keep holding it', sit: 'Sit on a seat', carry: 'Pick up a small object, walk with it to another place, and set it down', ...(persistent?{place:'Place an already held item on a surface',stand:'Stand up from the current seat'}:{}), unsupported: 'Another object interaction, such as give, hug, kick or open',
  });
  q[id + '.work_target'] = choice(`Which model does ${name} act on directly: the seat sat on, the tree chopped, the item picked up or carried? Not a model merely near, in front of or on top of it.`,
    {none:'No target',...Object.fromEntries(cast.filter(c=>c!==id&&byId.has(c)).map(c=>[c,byId.get(c).label]))});
  q[id + '.work_support'] = choice(`Before that pickup, where does the item rest? Use ground unless a support is explicitly stated.`, {
    ground:'On the ground, or no support stated',crate:'On top of a wooden crate',coffee_table:'On top of a coffee table',unsupported:'On another support surface',
  });
  q[id + '.work_destination'] = choice(`Where does ${name} set a carried object down? Use none unless the text names that destination.`, {
    none:'No destination, or this is not a carry',...(persistent?Object.fromEntries(cast.filter(id=>byId.get(id)?.category==='objects/furniture/tables'||id==='crate').map(id=>[id,byId.get(id).label])):{crate:'On top of a wooden crate',coffee_table:'On top of a coffee table'}),
  });
  return q;
}

// Where a subject stands relative to the rest of the cast (the ids drawn on this page):
// on top of one, right beside one, turned toward one. Asked only when there is another.
export const BESIDE = { front: 'At its front: the side it faces or is used from', back: 'At its back', left: 'At its left side', right: 'At its right side' };
export function placementQuestions(subject, cast = []) {
  const id = subject.id, name = 'the ' + subject.label;
  const others = cast.filter(c => c !== id && byId.has(c)).map(c => [c, 'the ' + byId.get(c).label]);
  if (!others.length) return {};
  return {
    [id + '.on']: choice(`What does ${name} stand, sit or lie on?`, { ground: 'The ground or floor, or nothing (it flies, swims or hangs)', ...Object.fromEntries(others.map(([c, label]) => [c, 'On top of ' + label])) }),
    [id + '.by']: choice(`Which model is ${name} right beside? None unless the text puts them together or they belong together (a chair at a desk).`, { none: 'None', ...Object.fromEntries(others) }),
    [id + '.by_side']: choice(`On which side of that model is ${name}?`, BESIDE),
    [id + '.faces']: choice(`Which model does ${name} face or turn toward? None unless the text or the action says so.`, { none: 'None', ...Object.fromEntries(others) }),
  };
}

export function detailQuestions(subject, {work = false, cast, persistent=false} = {}) {
  const id = subject.id, name = 'the ' + subject.label, q = {};
  Object.assign(q, assetStateQuestions(subject, {work}));
  if (!subject.single) q[id + '.count'] = choice(`How many of ${subject.label} does the scene show? One unless the text says otherwise.`, COUNTS);
  q[id + '.side'] = choice(`Where is ${name} placed horizontally in the picture?`, SIDES);
  q[id + '.depth'] = choice(`How near or far is ${name}?`, DEPTHS);
  q[id + '.size'] = score(`How big is ${name} compared with its normal real-world size?`, SIZES);
  q[id + '.facing'] = choice(`Which way is ${name} facing or heading?`, FACINGS);
  if (clipNames(subject).length > 1) q[id + '.motion'] = choice(`What is ${name} doing?`,
    Object.fromEntries(Object.entries(subject.clips).map(([clip, spec]) => [clip, spec.describe])));
  if (moves(subject)) q[id + '.pace'] = score(`How fast or energetically does ${name} move?`, PACES);
  if (subject.travel === 'line') q[id + '.travel'] = noul(`Is ${name} moving through the scene from place to place (walking, running, driving along), rather than staying in one spot?`);
  if (subject.travel === 'line' && Object.values(subject.clips ?? {}).some(c => c.speed > 0)) {
    q[id + '.interaction'] = choice(`What is the current movement instruction for ${name}? Walking up to something and then stopping is approach. Following a moving target is follow. Use none if absent, negated or later cancelled.`, {
      none: 'No approach or follow instruction', approach: 'Walk up to another object, then stop beside it', follow: 'Keep following another object as it moves',
    });
    q[id + '.target'] = choice(`Which object does ${name} approach or follow? Choose none if it does neither.`,
      { none: 'No target', ...Object.fromEntries(subjects.filter(s => s.id !== id).map(s => [s.id, s.label])) });
  }
  if (work) Object.assign(q, workQuestions(subject, cast, {persistent}));
  if (cast) Object.assign(q, placementQuestions(subject, cast));
  if (subject.gestures) q[id + '.gesture'] = choice(`Which gesture or posture does ${name} add?`, { none: 'No particular gesture', ...subject.gestures });
  if (subject.colors) q[id + '.color'] = choice(`What color does the text ask for ${name}? Use original when no color is stated for this ${subject.label}, even if other things have colors.`, COLORS);
  if (subject.variants) q[id + '.variant'] = choice(`Which color scheme fits ${name}?`, subject.variants);
  if (subject.toggle) q[id + '.toggle'] = noul(subject.toggle.ask);
  q[id + '.light'] = choice(`Does ${name} give off light (lit, switched on, burning, glowing)?`, SUBJECT_LIGHTS);
  q[id + '.emit'] = choice(`Does ${name} give anything off?`, SUBJECT_EMISSIONS);
  if (subject.spin) q[id + '.spin'] = noul(subject.spin.ask);
  if (subject.rock) q[id + '.rock'] = noul(subject.rock.ask);
  if (subject.bob) q[id + '.afloat'] = noul(subject.bob.ask);
  if (subject.forms) q[id + '.form'] = choice(`Which version of ${name} fits the scene (season, state)?`,
    Object.fromEntries(Object.entries(subject.forms).map(([form, spec]) => [form, spec.describe])));
  if (subject.emotions) {
    q[id + '.emotion'] = choice(`Which emotion does ${name} express?` +
      (subject.reacts ? ' If the text is a personal message to someone, the emotion its recipient would feel reading it.' : ''), EMOTIONS);
    q[id + '.intensity'] = score(`How strongly does ${name} show that emotion?`, INTENSITY);
  }
  return q;
}
