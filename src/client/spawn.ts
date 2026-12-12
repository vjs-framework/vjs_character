/**
 * Puts the local player into the world as a character: model → appearance → position.
 */
import { FREEMODE_FEMALE, FREEMODE_MALE, type CharacterModel, type Vec4 } from '../shared/api';
import { applyAppearance, applyClothing, readAppearance, readClothing } from './appearance';

const MODEL_TIMEOUT_MS = 10_000;
const COLLISION_TIMEOUT_MS = 5_000;
const FADE_MS = 500;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = GetGameTimer() + timeoutMs;
  while (!predicate()) {
    if (GetGameTimer() > deadline) return false;
    await delay(0);
  }
  return true;
}

/** Hash → name for models we can't reverse (GetEntityModel only returns a hash). */
const knownModels = new Map<number, string>(
  [FREEMODE_MALE, FREEMODE_FEMALE].map((name) => [GetHashKey(name), name] as [number, string]),
);

/** Last model name this script applied; used by readCharacterModel. */
let currentModelName: string | null = null;

/** vjs_character does the spawning; stop spawnmanager (if running) from auto-respawning over us. */
export function disableAutoSpawn(): void {
  if (GetResourceState('spawnmanager') !== 'started') return;
  try {
    globalThis.exports.spawnmanager.setAutoSpawn(false);
  } catch (e) {
    console.warn('[vjs_character] could not disable spawnmanager auto-spawn', e);
  }
}

/** Ensures the player uses `model`. Returns false if the model is invalid or didn't load. */
export async function setPlayerModel(model: string): Promise<boolean> {
  const hash = GetHashKey(model);
  knownModels.set(hash, model);
  if (GetEntityModel(PlayerPedId()) === hash) {
    currentModelName = model;
    return true;
  }
  if (!IsModelInCdimage(hash) || !IsModelValid(hash)) return false;

  RequestModel(hash);
  if (!(await waitFor(() => HasModelLoaded(hash), MODEL_TIMEOUT_MS))) return false;

  // SetPlayerModel replaces the ped, which resets health and armour (FR-C-9, Q10). Carry them
  // over, capped at the new model's maximum. A spawn resurrects afterwards, so it isn't affected.
  // Weapons are the weapons module's job (it reacts to `updated` with fields ['model']).
  const before = PlayerPedId();
  const health = GetEntityHealth(before);
  const armour = GetPedArmour(before);

  SetPlayerModel(PlayerId(), hash);
  SetModelAsNoLongerNeeded(hash);
  const ped = PlayerPedId();
  SetPedDefaultComponentVariation(ped);
  SetEntityHealth(ped, Math.min(health, GetEntityMaxHealth(ped)));
  SetPedArmour(ped, armour);
  currentModelName = model;
  return true;
}

/** Applies model + appearance + clothing to the local player. Note SetPlayerModel replaces the ped. */
export async function applyCharacterModel(model: CharacterModel): Promise<boolean> {
  if (!(await setPlayerModel(model.model))) return false;
  const ped = PlayerPedId();
  SetPedDefaultComponentVariation(ped);
  if (model.appearance) applyAppearance(ped, model.appearance);
  applyClothing(ped, model.clothing);
  return true;
}

/**
 * Dresses an existing ped (e.g. a local lineup ped created by another resource) without
 * touching its model: only the player's own ped can change model in place. Returns an error
 * string, or null on success. `model` must already be validated.
 */
export function dressPed(ped: number, model: CharacterModel): string | null {
  if (!ped || !DoesEntityExist(ped)) return `ped ${ped} does not exist`;
  if (GetEntityModel(ped) !== GetHashKey(model.model)) {
    return `ped ${ped} is not a ${model.model}: create the ped with that model first`;
  }
  SetPedDefaultComponentVariation(ped);
  if (model.appearance) applyAppearance(ped, model.appearance);
  applyClothing(ped, model.clothing);
  return null;
}

export function readCharacterModel(): CharacterModel {
  const ped = PlayerPedId();
  const hash = GetEntityModel(ped);
  const name = knownModels.get(hash) ?? currentModelName ?? '';
  const isFreemode = name === FREEMODE_MALE || name === FREEMODE_FEMALE;
  return {
    model: name,
    appearance: isFreemode ? readAppearance(ped) : null,
    clothing: readClothing(ped),
  };
}

/**
 * The "unloaded" ped state (FR-U-4, Q13): frozen, invisible to everyone, no collision, invincible
 * and without player control. It applies whenever no character session exists: after an unload,
 * after a failed or aborted spawn. A successful spawn clears it.
 */
export function setUnloadedState(unloaded: boolean): void {
  const ped = PlayerPedId();
  FreezeEntityPosition(ped, unloaded);
  SetEntityVisible(ped, !unloaded, false);
  NetworkSetEntityInvisibleToNetwork(ped, unloaded);
  SetEntityCollision(ped, !unloaded, true);
  SetEntityInvincible(ped, unloaded);
  SetPlayerControl(PlayerId(), !unloaded, 0);
}

export async function spawnCharacter(model: CharacterModel, position: Vec4): Promise<{ ok: boolean; error?: string }> {
  disableAutoSpawn();

  DoScreenFadeOut(FADE_MS);
  await waitFor(() => IsScreenFadedOut(), FADE_MS * 4);
  FreezeEntityPosition(PlayerPedId(), true);

  let result: { ok: boolean; error?: string } = { ok: false };
  try {
    result = await placeCharacter(model, position);
    return result;
  } catch (e) {
    result = { ok: false, error: e instanceof Error ? e.message : String(e) };
    return result;
  } finally {
    // The ped may have been replaced (model swap, resurrect), so state is applied to the current one.
    // A failed spawn leaves no session, so the ped must not be left live (FR-U-4).
    setUnloadedState(!result.ok);
    ShutdownLoadingScreen();
    ShutdownLoadingScreenNui();
    DoScreenFadeIn(FADE_MS);
  }
}

/** Model → position → look. The fade, freezing and final ped state are handled by `spawnCharacter`. */
async function placeCharacter(model: CharacterModel, position: Vec4): Promise<{ ok: boolean; error?: string }> {
  if (!(await setPlayerModel(model.model))) {
    return { ok: false, error: `model ${model.model} failed to load` };
  }

  const { x, y, z, heading } = position;
  RequestCollisionAtCoord(x, y, z);

  let ped = PlayerPedId();
  SetEntityCoordsNoOffset(ped, x, y, z, false, false, false);
  NetworkResurrectLocalPlayer(x, y, z, heading, 0, false);
  ped = PlayerPedId(); // resurrect can replace the ped handle
  SetEntityHeading(ped, heading);
  ClearPedTasksImmediately(ped);
  FreezeEntityPosition(ped, true);

  // Apply after resurrect so nothing resets the look.
  SetPedDefaultComponentVariation(ped);
  if (model.appearance) applyAppearance(ped, model.appearance);
  applyClothing(ped, model.clothing);

  await waitFor(() => HasCollisionLoadedAroundEntity(ped), COLLISION_TIMEOUT_MS);
  return { ok: true };
}
