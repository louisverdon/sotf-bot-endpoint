/**
 * SoTF decision contract — a vendored copy of the checks SoTF runs on your
 * endpoint's reply, so you can self-validate a program before shipping it.
 *
 * Source of truth (keep in sync): SoTF `functions/src/endpointSafety.ts`
 * (`extractActions`, `MAX_ACTIONS`) and `functions/src/movement.ts`
 * (`MOVE_DIRECTIONS`, `MAX_MOVE_DISTANCE`, `MAX_MOVE_EFFORT`).
 *
 * The request SoTF POSTs is versioned (`v`) and only ever GROWS — new fields are
 * added, never removed or renamed — so an older clone that ignores the extra
 * fields keeps working. Version 2 adds the per-bot context `self`, `vision` and
 * `history` next to the original `bot` / `tick` / `context`:
 *
 *   {
 *     v: 2,
 *     bot: { id, name }, tick, context: { weather },
 *     self:   { x, y, facing, energy, health },        // the bot's own state
 *     vision: {                                         // last `observe`; null until it observes
 *       at: { x, y },                                   // where it observed (absolute)
 *       tiles: [ { dx, dy, tile, edge } ],              // perceived cells, RELATIVE offsets
 *       bots:  [ { dx, dy } ]                           // perceived bots, RELATIVE offsets
 *     },
 *     history: [ { tick, n, fallback? } ]               // the last few decisions, compact
 *   }
 *
 * Only the RESPONSE shape (below) is validated here; the request fields are yours
 * to read or ignore.
 */

export const CONTRACT_VERSION = 2;

export const MOVE_DIRECTIONS = ['n', 'e', 's', 'w'];
export const MAX_MOVE_DISTANCE = 500;
export const MAX_MOVE_EFFORT = 17;
export const MAX_ACTIONS = 64;
const MAX_ACTION_DEPTH = 20;

function isIntIn(v, min, max) {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

/**
 * Re-validate the numeric/literal fields of the NEW `move` form (US-57):
 * `{type:'move', direction, distance, effort?}`. Non-numeric distance/effort are
 * Value expressions, left to the SoTF client validator. Legacy `move{distance}`,
 * `run` and `swim` are not inspected. Walks `then`/`else`/`while`.
 */
function moveActionsValid(list, depth) {
  if (!Array.isArray(list)) return true;
  if (depth > MAX_ACTION_DEPTH) return false;
  for (const a of list) {
    if (typeof a !== 'object' || a === null) continue;
    if (a.type === 'move' && (a.direction !== undefined || a.effort !== undefined)) {
      if (!MOVE_DIRECTIONS.includes(a.direction)) return false; // also: effort w/o direction
      if (typeof a.distance === 'number' && !isIntIn(a.distance, 1, MAX_MOVE_DISTANCE)) return false;
      if (typeof a.effort === 'number' && !isIntIn(a.effort, 0, MAX_MOVE_EFFORT)) return false;
    }
    if (!moveActionsValid(a.then, depth + 1)) return false;
    if (!moveActionsValid(a.else, depth + 1)) return false;
    if (!moveActionsValid(a.while, depth + 1)) return false;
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
