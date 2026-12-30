/**
 * SoTF decision contract — a vendored copy of the checks SoTF runs on your
 * endpoint's reply, so you can self-validate a program before shipping it.
 *
 * Source of truth (keep in sync): SoTF `functions/src/endpointSafety.ts`
 * (`extractActions`, `MAX_ACTIONS`) and `functions/src/movement.ts`
 * (`MOVE_DIRECTIONS`, `MAX_MOVE_DISTANCE`, `MAX_MOVE_EFFORT`).
 *
 * The request SoTF POSTs is versioned (`v`) and generally GROWS — new fields are
 * added — so an older clone that ignores the extra fields keeps working. One
 * exception: the `context` object (which carried the world weather) was removed
 * when the weather feed was dropped, so the request no longer includes it; delete
 * any code that reads `context`. Version 2 added the per-bot context `self`,
 * `vision` and `history` next to `bot` / `tick`. Version 3 adds the
 * ABSOLUTE coordinate `x`/`y` to each perceived cell and bot (next to the relative
 * `dx`/`dy`), so you can hand a seen cell straight to a `move { to }`:
 *
 *   {
 *     v: 3,
 *     bot: { id, name }, tick,
 *     self:   { x, y, facing, energy, health },        // the bot's own state
 *     vision: {                                         // last `observe`; null until it observes
 *       at: { x, y },                                   // where it observed (absolute)
 *       tiles: [ { dx, dy, x, y, tile, edge } ],        // perceived cells: relative + ABSOLUTE
 *       bots:  [ { dx, dy, x, y } ]                     // perceived bots: relative + ABSOLUTE
 *     },
 *     history: [ { tick, n, fallback? } ]               // the last few decisions, compact
 *   }
 *
 * Only the RESPONSE shape (below) is validated here; the request fields are yours
 * to read or ignore.
 */

export const CONTRACT_VERSION = 3;

export const MOVE_DIRECTIONS = ['n', 'e', 's', 'w'];
export const MAX_MOVE_DISTANCE = 500;
export const MAX_MOVE_EFFORT = 17;
export const MAX_ACTIONS = 64;
const MAX_ACTION_DEPTH = 20;
// Sanity cap for an absolute `move { to }` coordinate; SoTF clamps to the real
// world bounds at run time.
const MAX_COORD = 1_000_000;

function isIntIn(v, min, max) {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

// A `move { to }` coordinate component: a non-negative integer within the sanity
// cap, OR a value expression (any non-null object — e.g. a remembered coordinate
// `{ var }`, a `{ sense }`, or `{ op }`), left to SoTF's own validator. A
// string/boolean/null is rejected outright.
function coordComponentOk(v) {
  if (typeof v === 'number') return isIntIn(v, 0, MAX_COORD);
  return typeof v === 'object' && v !== null;
}

/**
 * Re-validate the numeric/literal fields of the two parametric `move` forms:
 *   { type:'move', direction, distance, effort? }   — walk a compass direction
 *   { type:'move', to:{x,y}, distance?, effort? }   — walk to an absolute coord
 * each of `to.x`/`to.y` is a non-negative integer or a value expression (e.g. a
 * remembered coordinate `{ var }`), and `to` + `direction` together is a conflict. Non-numeric distance/effort are
 * Value expressions, left to the SoTF client validator. Legacy `move{distance}`,
 * `run` and `swim` are not inspected. Walks `then`/`else`/`while`/`do`.
 */
function moveActionsValid(list, depth) {
  if (!Array.isArray(list)) return true;
  if (depth > MAX_ACTION_DEPTH) return false;
  for (const a of list) {
    if (typeof a !== 'object' || a === null) continue;
    if (a.type === 'move' && a.to !== undefined) {
      if (a.direction !== undefined) return false; // `to` + `direction` conflict
      if (typeof a.to !== 'object' || a.to === null) return false;
      if (!coordComponentOk(a.to.x) || !coordComponentOk(a.to.y)) return false;
      if (typeof a.distance === 'number' && !isIntIn(a.distance, 1, MAX_MOVE_DISTANCE)) return false;
      if (typeof a.effort === 'number' && !isIntIn(a.effort, 0, MAX_MOVE_EFFORT)) return false;
    } else if (a.type === 'move' && (a.direction !== undefined || a.effort !== undefined)) {
      if (!MOVE_DIRECTIONS.includes(a.direction)) return false; // also: effort w/o direction
      if (typeof a.distance === 'number' && !isIntIn(a.distance, 1, MAX_MOVE_DISTANCE)) return false;
      if (typeof a.effort === 'number' && !isIntIn(a.effort, 0, MAX_MOVE_EFFORT)) return false;
    }
    if (!moveActionsValid(a.then, depth + 1)) return false;
    if (!moveActionsValid(a.else, depth + 1)) return false;
    if (!moveActionsValid(a.while, depth + 1)) return false;
    if (!moveActionsValid(a.do, depth + 1)) return false; // a `repeat` body
  }
  return true;
}

/**
 * Shape-check (not deep-validate) a decision program the way SoTF does on
 * receipt. Returns the actions array, or null if SoTF would reject (and ignore)
 * the reply. Accepts either a `{ actions: [...] }` object or a raw JSON string.
 */
export function extractActions(bodyOrObject) {
  let parsed;
  if (typeof bodyOrObject === 'string') {
    try {
      parsed = JSON.parse(bodyOrObject);
    } catch {
      return null;
    }
  } else {
    parsed = bodyOrObject;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const actions = parsed.actions;
  if (!Array.isArray(actions) || actions.length === 0 || actions.length > MAX_ACTIONS) {
    return null;
  }
  if (!moveActionsValid(actions, 0)) return null;
  return actions;
}
