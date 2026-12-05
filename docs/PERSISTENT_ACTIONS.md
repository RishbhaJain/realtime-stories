# Persistent actions pilot

The new executor keeps the rendered actor and prop instances through successive actions. A successful pickup changes canonical ownership at a measured grasp event; walking and later clips retain the same hand-relative grip. Placement chooses a reachable, mesh-supported surface region, approaches it, releases and withdraws the hand. Unsupported reach or blocked routes report failure while preserving achieved state.

## Try it

Run `npm ci` and `npm start` from this checkout, then open:

- `/client/scene/action-lab.html`: explicit offline fixture with a motion selector, movement selector, pickup/celebrate/place sequence, sitting/standing, chopping, tree posture, cancellation and state/evidence inspection. It needs no model key. Reset starts a new fixture.
- `/?runtime=1`: opt-in continuous storybook mode using the existing Jev endpoint and configured server key. It preserves existing cast/layout anchors within the same place and runs typed interactions on their original instances. The ordinary storybook links to both previews.

The action preview also has an optional Jev instruction box. It binds to the objects already in that fixture; it does not rebuild the fixture from the sentence. A useful initial example is “A farmer picks up an apple from a coffee table.” After pickup, try “The farmer places the apple on the dining table.” The offline sequence button performs pickup, celebration and placement without a model request.

## Registered actions

There are 30 registered action types. This count includes body motions and movement controllers; it is not a claim of 30 verified, realistic object interactions.

| Family | Types |
|---|---|
| Body clips (16) | idle, look_around, talk, fold_arms, tired, dance, samba, celebrate, cry, surprise, nod, shake_head, sit_ground, jump, backflip, roll |
| Movement (8) | walk, jog, sprint, sneak, crawl, zombie_walk, approach, follow |
| Contact (4) | pick_up, place, chop, sit |
| Seated transition (1) | stand |
| Explicit object state (1) | tree_posture: standing or fallen |

Follow runs until cancelled unless given a duration. Other queued body clips have finite durations, and the chopping controller currently executes one cycle. Stand is a procedural pose transition with leg IK, not a captured stand-up animation. Chopping uses the existing tool calibration to equip the axe; this initial equip is not itself a demonstrated tool pickup. Chopping does not imply a tree fall.

## Code boundaries

| File | Responsibility |
|---|---|
| `shared/world-state.js` | Stable instance records, canonical holding/support/seating relations, validated plain-data snapshots |
| `shared/action-registry.js` | Controller families, supported roles and conflicting resources |
| `shared/action-plan.js` | Typed plan validation, dependency-cycle rejection, stable semantic identity and legacy-work adaptation |
| `shared/persistent-work-plan.js` | Opt-in Jev work intents, multiple actors and independent tree state goals |
| `client/scene/action-runtime.js` | Queues, asynchronous preparation, reservations, lifecycle and stale-result protection |
| `client/scene/entity-registry.js` | Live Subject/pivot/mixer binding, measured grips, attachment maintenance and camera/layout position synchronization |
| `client/scene/action-controllers.js` | Actual clip, movement, contact, placement, seated-transition and tree controllers |
| `client/scene/persistent-story.js` | Opt-in integration with current scene decisions and page revisions |

Only the persistent controller writes an owned instance's pose. Normal Subject animation and the older approach/follow controller yield pose authority for that instance. Geometry solvers can allocate temporary rigs, but these are never mounted as replacement characters or objects in this runtime.

Complete typed action lists already support ordering, independent actors, conflict checks and repeated-input protection. A future expander can feed those same contracts after complete records pass validation. No additional model, provider or per-frame model call has been added.

## Checks and practical limits

Automated coverage uses real assets for pickup/held clips/placement/withdrawal, shared fixture rendering objects, sitting/standing, chopping, tree posture, moving-target follow and the storybook bridge. It also checks separate apples, unchanged bystanders, canonical ownership, occupied hands/seats, cancellation, duplicate and stale actions, dependency failures, live pace updates, legacy questions and semantic identity across unrelated state additions. Existing component tolerances remain unchanged.

Routes use sampled mesh rays and limited approach waypoints. They can decline a route that needs broader navigation. Reach, support and collision measurements are proxies; whole-body/hand collision, finger grips, natural motion blending and gait sliding still require visual/trajectory evaluation. Placement validates sampled actual surface support rather than treating the whole support bounding box as solid.

The storybook still uses catalog-level language grounding: ambiguous multiple instances of the same asset are declined, while the runtime can address distinct IDs directly. Group seating remains available in the existing profile renderer and is not yet ported to this pilot. Shape/scale replacement during an owned interaction is not a supported transition.

World snapshots are implemented as a data API. They are not yet persisted as full rendered timeline checkpoints in storybook files. Opening a different story, moving to a different place or browsing historical pages resets the preview execution session. Existing storybook files remain readable; continuous-mode work plans are preserved as optional page work data. The ordinary renderer can show such pages and prompts the reader to use continuous mode for their actions.

The runtime validates actual ownership rather than assuming it from prose. “Place” therefore needs a held item, and seated actors must stand before another body action. Rejected interpretation leaves the current valid world available. Arbitrary multi-sentence decomposition and streamed LLM expansion remain the next integration step.
