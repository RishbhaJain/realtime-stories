# Persistent story actions

Status: the persistent execution foundation and opt-in storybook bridge are implemented. See [PERSISTENT_ACTIONS.md](PERSISTENT_ACTIONS.md) for the shipped scope, previews and limitations. Streaming expansion, durable timeline replay and broader navigation/contact work below remain proposed.

Base: upstream `yoonoolee/fun-with-3d-buildings` main at `315c223a0a3c7ea84a7c8cc76c55cd9a18ab24d5`, verified on December 4, 2026 (Pacific time). The design builds on the sitting IK, multiple sitters/seats, storybook import/export and rendering improvements in that revision.

## Goal

Turn successive story sentences into continuous actions on the same scene instances. Expand the useful action vocabulary through reusable execution families, while retaining the current storybook, Jev interpretation, Three.js WebGPU renderer and existing geometry experiments.

The first acceptance story is: a farmer chops a tree, stops, safely puts down the axe, walks to an apple, picks it up, carries it to a table, places it and withdraws the hand. The original farmer, tree, axe, apple and table remain the same instances. Unrelated scenery and characters continue their existing behavior. Chopping alone must not make the tree fall.

## What the latest code does

| Component | Current responsibility | Limitation to address |
|---|---|---|
| `server/scene-decision.js` | Jev scene/presence/detail questions, with conditional follow-up for arrivals and place construction | Receives catalog IDs and earlier text; no authoritative execution snapshot or ordered action stream |
| `shared/interpret.js` | Answers into render plans; `remember()` and `upgradePlan()` retain context and compatibility | Desired scene description is not a durable record of achieved actions |
| `shared/work-plan.js` | Validates chop, pickup, sit, carry and tree-state intents | One interaction, with an exception for shared seating; roles use catalog IDs |
| `client/scene/app.js` | Requests, drafts, page navigation, rendering and work integration | `showWork()` clears the previous rig when its semantic key changes |
| `client/scene/story-agent.js` | Prepares one rig, rejects stale work, advances clips, preserves a held object within that rig | A different action is blocked while holding; the app currently bypasses this by clearing the rig |
| `client/scene/prepare-work.js` | Dispatches to contact, carry, tree and shared-seating adapters | Produces separate fitted rigs rather than operating on a persistent scene registry |
| `client/scene/stage.js` | Owns scene subjects, layout, terrain, camera and frame loop | `mountWork()` hides catalog participants and substitutes fitted copies |
| `client/scene/interaction.js` | Approach/follow steering | A separate movement writer; general obstacle pathfinding is absent |
| `client/scene/stories.js` | Saves/imports/exports page plans and optional work plans | Needs a versioned path for instance identity, action records and checkpoints |

The core change is to give persistent instances one owner and run successive controllers against them. Adding more branches to the existing work-profile switch will not solve identity, ownership or continuity.

## Proposed flow

```mermaid
flowchart TD
    Input["Story text and revision"] --> Jev["Jev scene interpretation"]
    Input --> Beats["Optional streamed beat expansion"]
    Jev --> Compiler["Bind and validate scene changes and actions"]
    Beats --> Compiler
    Registry["Asset capabilities and action contracts"] --> Compiler
    World["Persistent world and instance IDs"] --> Compiler
    Compiler --> Scheduler["Action queues and resource reservations"]
    Scheduler --> Controllers["Motion, contact and navigation adapters"]
    Controllers --> Render["Existing Three.js scene instances"]
    Controllers --> World
    World --> Scheduler
```

Jev/model output proposes meaning. The compiler checks references and contracts. Controllers determine feasible movement and report what happened. Model claims never count as execution success.

## 1. Persistent world and scene instances

Introduce `shared/world-state.js` for plain-data schemas and state transitions, and `client/scene/entity-registry.js` for the mapping from instance IDs to live Subject instances, bones and mixers.

Separate an asset ID such as `apple` from an instance ID such as `apple-7`. Two apples can then have different positions, owners and histories. The existing catalog remains the asset-definition source; it is not duplicated into the world store.

The world records:

- Instances: asset ID, form, scale, current root pose and state facts.
- Relationships: held-by with hand/grip, supported-on, seated-on with seat slot, attached-to.
- Environment: existing place/build identity, seed and settings, changed only by an interpreted environment change.
- Action records: stable action ID, input revision, dependencies, resolved roles, lifecycle, progress and failure evidence.
- Resource reservations: hands, root locomotion, body layers, tools and seat slots.

Holding has one canonical relationship. `actor.holding` and `item.heldBy` are derived views, not independently writable facts. Occupancy and available hands are derived from relationships and reservations.

Keep desired state separate from actual state. A request to pick up an apple does not mark it held. The controller commits the relationship at the grasp event, after checking reach. Release removes it only when the item has another valid support or an explicitly supported physical trajectory.

Do not serialize every bone every frame. The renderer/controller remains the sole pose writer; synchronize compact root/attachment data at planning boundaries and sample it for diagnostics. Increment semantic versions for ownership, binding and topology changes. Revalidate the affected dependencies against current poses before starting a step; unrelated movement must not invalidate all plans.

Scene patches preserve unspecified instances and environment fields within a continuing scene. Explicit removal, a new setting, a story reset and historical-page replay are distinct operations. New story or scene transitions can replace the world intentionally; absence from a sentence is not itself a removal command.

## 2. Capabilities and action contracts

Introduce `shared/action-registry.js` and extend catalog capability metadata. Generate the relevant model choices and compiler validation from this registry, so the model and executor use the same vocabulary.

Each action declares:

- Typed roles: actor, item, tool, target or destination as needed.
- Required capabilities and compatible rigs/clips.
- Preconditions and resources: for example a free hand, an unoccupied seat slot or exclusive control of root movement.
- Parameters: pace, repetition, duration or a supported desired outcome.
- Controller family, completion predicate, abort behavior and emitted effects.
- Support level and verification evidence: clip available, controller implemented, component measured, or sequence verified.

Each relevant asset can declare grip frames, usable surfaces, seats/footrests, hinge parts and limits, collision bounds and tool contact frames. Existing geometry inference remains useful; explicit calibration supplements it where a generic heuristic is insufficient. These are asset descriptions, not text-specific rules for what a story should contain.

Use a few controller families:

| Family | Actions it can serve | Existing code to reuse |
|---|---|---|
| Clip playback | Gestures, expressions, idle and suitable body motions | Humanoid/native clip catalog, `retarget.js`, Subject mixers |
| Locomotion | Walk/jog/sneak to a destination; approach/follow; later retreat/chase | `interaction.js` and current speed/footprint metadata |
| Grasp and release | Pickup, hold, place and supported drop | `profile-fit.js`, hand-relative attachment from `carry-fit.js` |
| Support | Sit, seated talk, shared seating; later stand transitions | Current seat fitting, leg IK, footrests and seat-slot fitting |
| Tool contact | Chop; later hammer/water/repair | `contact-fit.js`, grip/contact metadata and appropriate source clips |
| State change | Existing tree posture; later articulated objects | `tree-state.js`, registered asset-state adapters |

The published action list must distinguish a body clip from a complete object interaction. A `drink` clip is not yet evidence of drinking from a specific bottle. Candidate actions are promoted only after the required contact and transition checks pass.

## 3. Interpretation and optional expansion

Keep `/api/scene` and the existing Jev scene pipeline as the compatible path. Add an opt-in action-stream endpoint, implemented in a shared server module that both `server/index.js` and the deployment API entry can call.

The expander receives the changed sentence, bounded recent story context, a compact actual-world snapshot and applicable action contracts. It returns ordered typed beat proposals with text, role references and dependencies. It may propose a newly mentioned catalog asset, but that reference must be resolved and materialized before execution.

For a simple single action, bypass expansion and use Jev's typed intent directly. For sequences, expansion can stream complete framed records. Partial tokens/JSON are never executable. Each record includes story/session ID, input revision and beat ID. The accepted prefix is immutable for that revision; corrections arrive as explicit superseding requests.

Do not send every expanded sentence through the entire scene/presence/scenery request again. Existing typed roles can go straight to binding and validation. Use a scoped Jev follow-up when a role, target or parameter remains unresolved. Prefetch assets as soon as complete beat records identify them. Stop interpretation and prefetch work for superseded input.

The model chooses narrative content and supported intent. Mechanical prerequisites can be expanded from registered action contracts, such as reaching before grasping or safely releasing a held tool before using the same hand. The compiler must not invent new scenery, targets, plot outcomes or keyword-based scene rules.

No model request runs per animation frame. Cache by text revision, relevant semantic world versions and registry version; measure first valid beat and first visible motion separately from whole-plan completion. Streaming is a latency strategy to benchmark, not a guaranteed improvement.

## 4. Compiler and scheduler

Introduce `shared/action-plan.js` for schema validation, role binding, dependency checks and compatibility with old work plans. Start by wrapping the existing `compileWorkPlan()` output, then migrate its action-specific validation into contracts.

An illustrative compiled step is:

```json
{
  "schemaVersion": 1,
  "id": "page-2-beat-3",
  "inputRevision": 14,
  "type": "pick_up",
  "roles": { "actor": "farmer-1", "item": "apple-7" },
  "after": ["page-2-beat-2"],
  "parameters": { "hand": "right", "pace": 1 }
}
```

The compiler checks ID resolution, compatible capabilities, supported controllers, finite parameter ranges, dependency cycles and projected effects of earlier steps. Feasibility and preconditions are checked again against the actual world at step start. An unavailable controller or ambiguous reference returns an explicit result.

Introduce `client/scene/action-runtime.js` with queues and the lifecycle:

`queued -> preparing -> running -> completed`, with `blocked`, `failed` and `cancelled` outcomes.

Use dependencies for order, and reservations for conflicts. Independent actors can run concurrently if they do not share resources. One actor cannot have two root-motion writers. A future upper-body gesture can coexist with walking only if both contracts and animation masks explicitly support it.

Controllers expose `prepare(context)`, `start()`, `tick(dt)`, `cancel(reason)` and `dispose()`, and return progress, events and actual completion evidence. Resource reservation and action-start transitions are atomic. Preparation failures release reservations. Session/input tokens guard asynchronous loading as well as model replies.

Loops declare how the next beat ends them: complete a safe motion phase, then transition. Do not wait forever for a looping chop or sit to finish. Cancellation preserves achieved relationships and stops at a safe supported state; it never silently teleports a prop away. Blocked steps stop their dependents. Any model repair is bounded and cannot turn missing support into success.

## 5. Fit and animate existing instances

Add a renderer bridge in `client/scene/controllers/` and a narrow instance API to `stage.js`. The scheduler acquires an entity's controller slot, rather than adding a second actor and hiding the original.

Refactor fitters to return placement/contact/IK solutions and phase information for a supplied entity. Keep the existing isolated-rig factories for labs and regression comparisons while moving the main story runtime to shared instances. Preserve current multi-sitter IK and seat allocation instead of replacing them with an older single-seat implementation.

Split `carry-fit.js` into reusable grasp, locomotion and release phases. Its current scripted trip and settling placement are useful fixtures, not a general route or accurate reach-and-place controller. Preserve the attachment frame across clip changes; independently validate the release and hand withdrawal.

Expose the existing terrain height query through the renderer bridge. Navigation needs a route planner plus collision-aware movement, not just movement toward the target. Introduce collision/path support separately so a controller cannot claim obstacle avoidance merely because it stops at a collider. Physics is introduced per supported interaction, not across every prop at once.

## 6. Typing, continuity and replay

Preserve live draft preview. Reconcile a new interpretation by stable semantic action identity: keep completed actions and an unchanged running prefix; replace the unstarted suffix. Pace-only changes update the controller. Different repeated actions need distinct occurrence IDs so two intentional pickups are not collapsed into one.

An explicit correction to a running action requests safe cancellation and replanning. Earlier achieved effects remain until a supported compensating action changes them. A model/network failure must not trigger `workAgent.clear()` and destroy the current world. Keep the last valid world and show the failed interpretation separately.

Enter/Send freezes the accepted page revision. Newly arriving beats for an old revision cannot append afterward. Historical-page browsing uses a separate restored checkpoint/replay context; returning to the current page restores the live checkpoint rather than applying old effects to it.

Version persisted action/world data separately from the existing storybook file envelope. Keep old `{text, plan, work}` pages loadable through `upgradePlan()` and a legacy work-plan adapter. Update export, import and their validation together; today's importer only preserves known page fields. Checkpoints store plain entity/relationship/action data, asset and registry versions, and deterministic seeds where used. Exact physics replay is not promised.

## Delivery order

1. **Continuity foundation:** persistent instance IDs, canonical ownership, compatibility adapter, and an executor that transitions on the same objects. Port one pickup/hold/release fixture before adding new actions.
2. **First complete sequence:** safe chop exit and axe release, approach, pickup, carry, placement and hand withdrawal. The scene must preserve bystanders and the environment throughout. Keep existing component thresholds.
3. **Breadth through the registry:** connect existing gestures and locomotion, then generalize selected props and seats. Aim for 20–30 verified actions, with an explicit count of body motions versus object interactions. Not all 47 clips are automatically promoted.
4. **Streaming expansion:** compare direct typed intents, a full returned beat list and streamed beats on identical stories. Integrate only after the executor can maintain continuity without an LLM.
5. **Navigation and harder contacts:** routes around clutter, better arm/foot contacts, tool actions and coordinated actors. Validate each added controller family before broadening compatibility claims.

## Validation and rollout

Keep the existing offline tests as the baseline. Add tests that distinguish successful execution from catalog availability and isolated contact fitting:

- Same farmer/item IDs across actions; a second apple remains distinct.
- Grasp, attachment, release and ownership changes happen once and in order.
- Hands and seats cannot be double-reserved; independent actors can progress.
- Adding background objects preserves existing root transforms and environment identity while ongoing animations continue.
- Repeated or stale streamed beats cannot replay achieved effects; failed loads release their resources.
- Mid-action edits, cancellation, missing targets and unsupported motions preserve a valid world.
- Real-asset trajectories check hand drift, foot support, collision, reach, final support and withdrawal; visual inspection supplements geometric proxies.
- Current sitting/shared-seat behavior and legacy storybook imports continue to work.
- Record p50/p95 first-beat and first-motion latency, model calls/tokens, frame time, action success and full-sequence success separately.

Introduce the new runtime behind an opt-in flag until the acceptance sequence and existing profile regressions pass. No new service or agent framework is required initially.

## Unity boundary

Keep the world schema, action contracts, compiler and event protocol independent of Three.js objects. A future Unity adapter would implement the instance/controller bridge while consuming the same semantic commands and reporting the same events. It would not replace Jev, narrative expansion or ownership rules.

Do not make Unity migration a prerequisite for this branch. The latest code already includes seating IK and meaningful renderer optimizations. Compare one identical pickup/carry/place scene in both renderers only after the command and evidence contracts are stable; assess contacts, sliding, collision, browser startup and authoring effort. Any future engine choice should follow that measured comparison.
