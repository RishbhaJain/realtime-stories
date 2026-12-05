import { subjects, byId } from '../shared/catalog/index.js';
import { STATE_TASK, PAGE_CHARS, storyContext, sceneQuestions, samePlaceQuestion, presenceQuestions, detailQuestions, workQuestions, placementQuestions, placeQuestions, mainQuestion } from '../shared/questions.js';
import { selectSubjects, chooseSetting } from '../shared/interpret.js';
import { askJev } from './jev.js';

const details = (ids, options) => Object.assign({}, ...ids.map(id => detailQuestions(byId.get(id), options)));

/*
 * page: the text of the page being drawn. story: the earlier pages, oldest
 * first, sent to Jev as context. active: subject ids on stage in the browser.
 * setting: the place shown in the browser (null for none).
 * The first request asks the scene and presence questions plus the details of
 * subjects already on stage (and which of them is the main one), so steady typing
 * costs one round trip. Subjects
 * that newly qualify get their details, and a newly chosen place what it is built
 * from (how its land lies), in one follow-up request.
 */
export async function decideScene(input = {}, key, request = fetch, legacyRequest = fetch, legacyOptions = {}) {
  // Compatibility for the original interaction labs; normal story pages use the object API.
  if (typeof input === 'string') {
    input = { page: input, active: key, work: legacyOptions.work === true };
    key = request; request = legacyRequest;
  }
  const { page = input?.draft, story = [], active = [], setting = null, built = true, work = false, persistent=false } = input ?? {};
  if (typeof page !== 'string' || !page.trim() || page.length > PAGE_CHARS) return [400, { error: `Enter 1–${PAGE_CHARS.toLocaleString('en')} characters.` }];
  if (!Array.isArray(story) || !story.every(p => typeof p === 'string' && p.length <= PAGE_CHARS)) return [400, { error: 'Invalid story pages.' }];
  if (!key) return [503, { error: 'Add TYPESAFE_API_KEY to .env to enable live scenes.' }];
  const onStage = (Array.isArray(active) ? active : []).filter(id => subjects.some(s => s.id === id));
  const context = storyContext(story.map(p => p.trim()).filter(Boolean));
  const state = { task: STATE_TASK, ...(context && { story: context }), page };
  const calls = [];
  const ask = async questions => {
    const result = await askJev(state, questions, key, request);
    if (result[0] === 200) calls.push({ questions: Object.keys(questions).length, tokens: result[1].tokens, ms: result[1].ms });
    return result;
  };
  const first = await ask({ ...sceneQuestions(), ...(context && samePlaceQuestion()), ...presenceQuestions(), ...details(onStage, {work: work === true, cast: onStage,persistent:persistent===true}), ...mainQuestion(onStage) });
  if (first[0] !== 200) return first;
  const answers = { ...first[1].answers };
  const cast = [...selectSubjects(answers, new Set(onStage))];
  const arriving = cast.filter(id => !onStage.includes(id));
  const place = chooseSetting(answers, typeof setting === 'string' ? setting : null);
  // A new place is built; so is one not built yet.
  const build = place && (place !== setting || !built) ? placeQuestions(place) : {};
  if (arriving.length || Object.keys(build).length) {
    // A new arrival may be the main subject, so the choice is asked again over the whole cast.
    // Interaction targets and placements are chosen among the whole cast, so those already
    // on stage are asked again once someone arrives (the first answers could not name them).
    const retarget = arriving.length ? Object.assign({}, ...onStage.map(id => ({ ...(work === true && workQuestions(byId.get(id), cast,{persistent:persistent===true})), ...placementQuestions(byId.get(id), cast) }))) : {};
    const second = await ask({ ...details(arriving, {work: work === true, cast,persistent:persistent===true}), ...retarget, ...(arriving.length && mainQuestion(cast)), ...build });
    if (second[0] !== 200) return second;
    Object.assign(answers, second[1].answers);
  }
  return [200, { answers, model: first[1].model, calls, inputTokens: calls.reduce((sum, call) => sum + call.tokens, 0) }];
}
