import { subjects } from '/shared/catalog/index.js';
import { interpret, upgradePlan, remember } from '/shared/interpret.js';
import { recentPages } from '/shared/questions.js';
import { compileWorkPlan } from '/shared/work-plan.js';
import Stats from 'three/addons/libs/stats.module.js';
import { createStage } from './stage.js';
import { createPanel } from './panel.js';
import { createGallery } from './gallery.js';
import { loadStories, saveStory, deleteStory, deleteAllStories, newStoryId, storybookFile, storybookFileName, parseStorybook, importStories, MAX_IMPORT_BYTES } from './stories.js';
import { createStoryAgent } from './story-agent.js';
import { createPersistentStory } from './persistent-story.js';
import { prepareWork } from './prepare-work.js';
import { loadFile } from './subject.js';
import { storySceneBody, workParticipants, fixtureFor, WORK_FIXTURES } from './story-work.js';

const DEBOUNCE_MS = 500;
const EXAMPLES = [
  'A girl and her dog walked along the beach at sunset',
  'On a sunny farm, a brown horse ate grass while the farmer chopped wood',
  'A pirate ship sailed across the stormy sea',
  'One rainy night, a lonely robot sat under a street lamp',
];
const EMPTY_PLAN = interpret({});

const input = document.querySelector('#input');
const send = document.querySelector('#send');
const status = document.querySelector('#status');
// Noted when Jev is this sure the page names something no model can show.
const missing = document.querySelector('#missing'), UNLISTED = .75;
const examples = document.querySelector('#examples');
const strip = document.querySelector('#story');
const library = document.querySelector('#library');
const panelElement = document.querySelector('#panel');
const toggle = document.querySelector('#panel-toggle');
const stage = await createStage(document.querySelector('#stage'));
// Frame rate (three.js's Stats; click it for frame time and memory), bottom left.
const stats = new Stats();
Object.assign(stats.dom.style, { top: 'auto', bottom: '12px', left: '12px' });
document.body.append(stats.dom);
(function count() { stats.update(); requestAnimationFrame(count); })();
const panel = createPanel(panelElement);
createGallery(document.querySelector('#gallery'));
// Once the reader moves the camera it stays put; this button hands it back to the automatic camera.
const follow = document.querySelector('#camera-follow');
stage.onCameraHeld(held => { follow.hidden = !held; });
follow.addEventListener('click', () => stage.followCamera());
let pendingIntent = null;
const workAgent = createStoryAgent({
  prepare: intent => prepareWork(intent, loadFile),
  mount(rig) {
    stage.mountWork(rig, { hide: workParticipants(pendingIntent), anchor: pendingIntent?.targetId ?? null });
  },
  // A sit the seat cannot hold (too narrow for them all, or a failed fit): they stand beside it.
  onState(state) {
    const intent = state.plan?.intent;
    if (state.phase === 'blocked' && intent?.profile === 'support')
      stage.standAside([intent.actorId, ...(intent.companions ?? []).map(c => c.actorId)], intent.targetId);
  },
});
stage.setWorkTick(dt => workAgent.tick(dt));
const persistent = new URLSearchParams(location.search).get('runtime') === '1' ? createPersistentStory({
  stage, load: loadFile,
  onState(state) { setStatus(['blocked', 'failed'].includes(state.phase) ? 'error' : 'done', state.message); },
}) : null;
let configured = false;

function showWork(work, revision, scenePlan) {
  if (revision !== workAgent.revision) return;
  if (persistent) return persistent.apply(work, { scene: scenePlan ?? drawn?.plan ?? pages()[shownIndex()]?.plan ?? EMPTY_PLAN, scope: `page-${shownIndex()}`, isCurrent: () => revision === workAgent.revision });
  if(work?.intents){setStatus('done','Open continuous story mode to play this page’s actions.');return;}
  if (work?.status !== 'ready') {
    pendingIntent = null;
    if (workAgent.state.phase !== 'idle') workAgent.clear();
    else stage.mountWork(null);
    return;
  }
  // A new sentence replaces the previous interaction, including one still holding a prop.
  if (workAgent.state.plan?.key && workAgent.state.plan.key !== work.key) {
    workAgent.clear();
    revision = workAgent.revision;
  }
  pendingIntent = work.intent;
  return workAgent.apply(work, revision);
}

function setStatus(state, text) {
  status.className = state;
  status.querySelector('#status-text').textContent = text;
}
// The scene centres in the space left by the readings panel and the composer.
function updateInsets() {
  const open = !panelElement.classList.contains('hidden');
  stage.setInsets(open ? panelElement.getBoundingClientRect().width : 0, innerHeight - document.querySelector('#composer').getBoundingClientRect().top);
}
function setPanel(open) {
  panelElement.classList.toggle('hidden', !open);
  document.body.classList.toggle('panel-open', open);
  toggle.setAttribute('aria-expanded', open);
  updateInsets();
}
toggle.addEventListener('click', () => setPanel(panelElement.classList.contains('hidden')));
addEventListener('resize', updateInsets);
setPanel(false);

/*
 * A story is a list of pages. The draft in the box is drawn as it is typed,
 * with the earlier pages sent as context; Enter or Send adds it as a page and
 * starts the next one. Each page keeps the plan it was drawn with, so any page
 * can be shown again, and every story is saved in this browser (stories.js).
 */
let story = { id: null, created: 0, pages: [] };   // pages: { text, plan }
let viewing = null;   // index of a page picked with the pager, or null to follow the draft / latest page
let generation = 0;   // bumped when another story opens, so late answers about the old one are dropped
// The previous plan feeds hysteresis (who stays on stage, which setting holds) and keeps the place's background models.
let previous = remember(EMPTY_PLAN);
// The queue holds at most one request per page index: the latest draft, or an added page still waiting to be drawn.
let inFlight = false, queue = [], requested = null, drawn = null, debounce, prefetch;

const pages = () => story.pages;
const draft = () => input.value.trim();
const job = (text, index = pages().length) =>
  ({ text, index, story: recentPages(pages().slice(0, index).map(p => p.text)), generation });
const sameJob = (a, b) => a && b && a.text === b.text && a.index === b.index && a.generation === b.generation;
const pageCount = n => n === 1 ? '1 page' : n + ' pages';
// The page on stage: the one picked, else the draft while there is one, else the latest page.
const shownIndex = () => viewing ?? (draft() ? pages().length : pages().length - 1);

function show(saved) {
  const plan = upgradePlan(saved);
  persistent?.scene(plan.setting);
  previous = remember(plan);
  missing.hidden = plan.unlisted < UNLISTED;
  stage.setIntro(false);
  stage.apply(plan, { story, index: shownIndex() });
}

function persist() {
  if (!pages().length) return;
  story.id ??= newStoryId();
  story.created ||= Date.now();
  if (!saveStory(story)) setStatus('error', 'Could not save the story: browser storage is full or disabled');
  if (!library.classList.contains('hidden')) renderLibrary();
}

async function evaluate(next) {
  requested = next;
  if (inFlight) { queue = [...queue.filter(j => j.index !== next.index), next]; return; }
  inFlight = true;
  const started = performance.now();
  const revision = workAgent.invalidate();
  if (next.index === shownIndex()) setStatus('pending', 'Jev is deciding…');
  try {
    const canned = !configured && fixtureFor(next.text);
    let plan, work, body = null;
    if (canned) {
      plan = interpret(canned.answers, previous);
      work = compileWorkPlan(plan, canned.answers, {persistent:Boolean(persistent)});
    } else {
      const response = await fetch('/api/scene', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(storySceneBody(next, previous, {persistent:Boolean(persistent)})),
      });
      body = await response.json();
      if (!response.ok) throw new Error(body.error ?? response.statusText);
      if (next.generation !== generation) return;
      plan = interpret(body.answers, previous);
      work = compileWorkPlan(plan, body.answers, {persistent:Boolean(persistent)});
    }
    if (next.generation !== generation) return;
    if(persistent&&work.requiredAssets?.length){
      const required=interpret(Object.fromEntries(work.requiredAssets.filter(id=>!plan.subjects.some(s=>s.id===id)).map(id=>[id+'.present',{noul:1}]))).subjects;
      if(required.length)plan={...plan,subjects:[...plan.subjects,...required]};
    }
    const page = pages()[next.index];
    if (page?.text === next.text) { page.plan = plan; page.work = work.status === 'ready' ? work : null; persist(); }
    // A draft erased meanwhile must not count as drawn: pasting the same sentence again would skip the action.
    if (next.index !== shownIndex()) return;
    drawn = { ...next, plan, work };
    show(plan);
    if (body) panel.render(body, plan, performance.now() - started);
    await showWork(work, revision);
    prefetch ??= stage.prefetch(subjects);
    const ms = Math.round(performance.now() - started);
    if (persistent && ['blocked', 'failed'].includes(persistent.state.phase)) setStatus('error', persistent.state.message);
    else if (work.status === 'blocked' || workAgent.state.phase === 'blocked') setStatus('error', work.reason || workAgent.state.message);
    else if (canned) setStatus('done', 'offline fit · no API key');
    else setStatus('done', page && !draft() ? `page ${next.index + 1} drawn in ${ms} ms · write what happens next` : `responded ${ms} ms`);
  } catch (error) {
    if (next.generation !== generation || next.index !== shownIndex()) return;
    pendingIntent = null;
    if (!persistent && workAgent.state.phase !== 'idle') workAgent.clear();
    // The box may already be back on a sentence that can play, for example the period was put back.
    if (!sameJob(job(draft()), next)) { drawDraft(); return; }
    panel.fail(String(error.message));
    setStatus('error', error.message);
  } finally {
    inFlight = false;
    queue = queue.filter(j => j.generation === generation);
    if (queue.length) evaluate(queue.shift());
  }
}

// Shows a page that was already added; one drawn before (or saved) needs no request.
function showPage(index) {
  const page = pages()[index];
  if (!page) return;
  if (page.plan) {
    show(page.plan);
    showWork(page.work, workAgent.revision, page.plan);
    const last = index === pages().length - 1;
    setStatus('done', `page ${index + 1} of ${pages().length}` + (last && !draft() ? ' · write what happens next' : ''));
  } else {
    const redraw = job(page.text, index);
    if (!sameJob(requested, redraw)) evaluate(redraw);
    setStatus('pending', 'Jev is deciding…');
  }
}

function renderStrip() {
  const count = pages().length, shown = shownIndex();
  strip.hidden = !count;
  const list = strip.querySelector('#pages');
  list.replaceChildren(...pages().map((page, i) => {
    const item = document.createElement('li');
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: page.text, title: 'Show page ' + (i + 1) });
    button.addEventListener('click', () => goTo(i));
    if (i === shown) { item.className = 'shown'; item.setAttribute('aria-current', 'page'); }
    item.append(button);
    return item;
  }));
  const item = list.querySelector('.shown');
  list.scrollTop = item ? item.offsetTop - (list.clientHeight - item.offsetHeight) / 2 : list.scrollHeight;
  strip.querySelector('#page-label').textContent = shown >= count ? `Draft · page ${count + 1}` : `Page ${shown + 1} of ${count}`;
  strip.querySelector('#prev').disabled = shown <= 0;
  strip.querySelector('#next').disabled = shown >= count - (draft() ? 0 : 1);
  input.placeholder = count ? `Page ${count + 1}: what happens next?` : 'Once upon a time… write the first page';
}

// Pager: moves the stage to page `index`; past the last page it returns to the draft.
function goTo(index) {
  const count = pages().length;
  if (index < 0 || index > count || (index === count && !draft())) return;
  clearTimeout(debounce);
  persistent?.clear();
  viewing = index < count && !(index === count - 1 && !draft()) ? index : null;
  if (index < count) showPage(index);
  else drawDraft();
  renderStrip();
}

function drawDraft() {
  const current = job(draft());
  // Same text, but the action was cleared by a failed edit (the period was removed, then put back).
  const replay = sameJob(drawn, current) && drawn.work?.status === 'ready' && workAgent.state.phase === 'idle';
  if (sameJob(drawn, current) && !replay) { show(drawn.plan); setStatus('done', 'draft · page ' + (current.index + 1)); return; }
  if (replay) {
    show(drawn.plan);
    setStatus('pending', 'Jev is deciding…');
    Promise.resolve(showWork(drawn.work, workAgent.revision)).then(() => {
      if (draft() !== current.text) return;
      setStatus('done', configured ? `draft · page ${current.index + 1}` : 'offline fit · no API key');
    });
    return;
  }
  setStatus('pending', 'Jev is deciding…');
  debounce = setTimeout(() => evaluate(job(draft())), DEBOUNCE_MS);
}

function onInput() {
  clearTimeout(debounce);
  const text = draft();
  send.disabled = !text;
  examples.hidden = Boolean(text) || pages().length > 0;
  stage.zoomIntro(Boolean(text));
  // Typing returns the stage to the draft, continuing from the latest page.
  if (viewing !== null) {
    viewing = null;
    const latest = pages().at(-1)?.plan;
    if (latest) previous = remember(upgradePlan(latest));
  }
  renderStrip();
  if (text) return drawDraft();
  queue = queue.filter(j => j.index < pages().length);
  if (pages().length) return showPage(pages().length - 1);
  // The fitted farmer stays in the scene unless the rig is cleared; the book is a separate layer.
  // Forget the draft too, so pasting the same sentence plays it again.
  drawn = null;
  persistent?.clear();
  workAgent.clear();
  pendingIntent = null;
  previous = remember(EMPTY_PLAN);
  missing.hidden = true;
  stage.apply(EMPTY_PLAN);
  stage.setIntro(true);
  panel.clear();
  setStatus('', 'waiting for the first page');
}

// Adds the draft as a page. Its scene stays on stage until the next page is typed.
function addPage() {
  const text = draft();
  if (!text || input.disabled) return;
  clearTimeout(debounce);
  const current = job(text);
  if (!sameJob(requested, current)) evaluate(current);
  pages().push({ text, plan: sameJob(drawn, current) ? drawn.plan : null });
  persist();
  input.value = '';
  onInput();
}

// Opens a saved story at its latest page, or a blank one.
function openStory(saved, keepLibrary = false) {
  generation++;
  persistent?.clear();
  queue = [];
  requested = drawn = null;
  viewing = null;
  story = saved ? structuredClone(saved) : { id: null, created: 0, pages: [] };
  input.value = '';
  onInput();
  if (keepLibrary) renderLibrary();
  else { setLibrary(false); input.focus(); }
}

function renderLibrary() {
  const stories = loadStories();
  const list = library.querySelector('#stories');
  library.querySelector('#no-stories').hidden = stories.length > 0;
  library.querySelector('#delete-all').hidden = !stories.length;
  library.querySelector('#export-all').hidden = !stories.length;
  list.replaceChildren(...stories.map(saved => {
    const item = document.createElement('li');
    if (saved.id === story.id) item.className = 'current';
    item.style.setProperty('--hue', [...saved.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0));
    const open = Object.assign(document.createElement('button'), { type: 'button', className: 'open' });
    const when = new Date(saved.updated).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    open.append(Object.assign(document.createElement('span'), { className: 'title', textContent: saved.pages[0]?.text ?? 'Untitled' }),
      Object.assign(document.createElement('span'), { className: 'meta', textContent: `${pageCount(saved.pages.length)} · ${when}` }));
    open.addEventListener('click', () => openStory(saved));
    const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'delete', textContent: '×', title: 'Delete this story' });
    remove.setAttribute('aria-label', 'Delete story: ' + (saved.pages[0]?.text ?? 'Untitled'));
    remove.addEventListener('click', () => {
      deleteStory(saved.id);
      if (saved.id === story.id) openStory(null);
      setLibrary(true);
    });
    const exportOne = Object.assign(document.createElement('button'), { type: 'button', className: 'export', title: 'Export this story' });
    exportOne.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';
    exportOne.setAttribute('aria-label', 'Export story: ' + (saved.pages[0]?.text ?? 'Untitled'));
    exportOne.addEventListener('click', () => exportStories([saved]));
    item.append(open, exportOne, remove);
    return item;
  }));
}

function libraryNote(text, error = false) {
  const note = library.querySelector('#library-note');
  note.textContent = text ?? '';
  note.classList.toggle('error', error);
  note.hidden = !text;
}

// Downloads stories as a storybook file (stories.js describes the format).
function exportStories(stories) {
  if (!stories.length) return;
  const url = URL.createObjectURL(new Blob([storybookFile(stories)], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: storybookFileName(stories) });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importFile(file) {
  if (!file) return;
  try {
    if (file.size > MAX_IMPORT_BYTES) throw new Error('This file is too large to be a storybook.');
    const { stories, skipped } = parseStorybook(await file.text());
    const result = importStories(stories);
    if (!result) throw new Error('Could not save the imported stories: browser storage is full or disabled.');
    const { added, unchanged } = result;
    const parts = [];
    if (added.length) parts.push(`Imported ${added.length === 1 ? '1 story' : added.length + ' stories'}.`);
    if (unchanged) parts.push(`${unchanged === 1 ? '1 story was' : unchanged + ' stories were'} already here.`);
    if (skipped.length) parts.push(`Skipped ${skipped.length} that could not be read (${skipped[0]}).`);
    renderLibrary();
    libraryNote(parts.join(' '));
    if (added.length === 1 && !pages().length) openStory(added[0], true);
  } catch (error) {
    libraryNote(error.message || 'Could not read this file.', true);
  }
}

function setLibrary(open) {
  if (open) renderLibrary(); else libraryNote(null);
  library.classList.toggle('hidden', !open);
  document.querySelector('#library-toggle').setAttribute('aria-expanded', open);
}

input.addEventListener('input', onInput);
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); addPage(); }
});
document.querySelector('#field').addEventListener('submit', event => { event.preventDefault(); addPage(); input.focus(); });
document.querySelector('#prev').addEventListener('click', () => goTo(shownIndex() - 1));
document.querySelector('#next').addEventListener('click', () => goTo(shownIndex() + 1));
for (const button of document.querySelectorAll('.new-story')) button.addEventListener('click', () => openStory(null));
document.querySelector('#library-toggle').addEventListener('click', () => setLibrary(library.classList.contains('hidden')));
document.querySelector('#library-close').addEventListener('click', () => setLibrary(false));
document.querySelector('#delete-all').addEventListener('click', () => {
  deleteAllStories();
  openStory(null);
  setLibrary(true);
});
document.querySelector('#export-all').addEventListener('click', () => exportStories(loadStories()));
const importInput = document.querySelector('#import-file');
document.querySelector('#import-stories').addEventListener('click', () => importInput.click());
importInput.addEventListener('change', () => { importFile(importInput.files[0]); importInput.value = ''; });
addEventListener('keydown', event => { if (event.key === 'Escape') setLibrary(false); });
// A press anywhere outside the drawer (other than its own toggle) closes it.
addEventListener('pointerdown', event => {
  if (!library.classList.contains('hidden') && !event.target.closest('#library, #library-toggle')) setLibrary(false);
});
new ResizeObserver(updateInsets).observe(document.querySelector('#composer'));

for (const example of EXAMPLES) {
  const button = Object.assign(document.createElement('button'), { type: 'button', textContent: example });
  button.addEventListener('click', () => { input.value = example; onInput(); input.focus(); });
  examples.append(button);
}

stage.apply(EMPTY_PLAN);
// Every visit starts on a new story (the start screen); saved stories open from Stories.
onInput();
try {
  configured = Boolean((await (await fetch('/api/status')).json()).configured);
  if (!configured) {
    setStatus('', 'no API key: the three interaction examples run offline');
    for (const fixture of WORK_FIXTURES) {
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: fixture.text });
      button.addEventListener('click', () => { input.value = fixture.text; onInput(); input.focus(); });
      examples.append(button);
    }
  }
} catch { setStatus('error', 'server unavailable, reload to reconnect'); }
input.disabled = false;
input.focus();
