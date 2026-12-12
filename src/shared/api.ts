/**
 * vjs_character public contract.
 *
 * Other modules: `import type { … } from '@vjs/character'`, plus the `as const` values and the
 * pure helpers in "Helpers" below, which are imported as values and bundled into the consumer.
 * Data types here are plain JSON so they can cross the export / event / state bag boundary.
 * This file must stay self-contained: no imports, no natives.
 * Changes must be additive — see docs/module-interop.md §12.
 */

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

export const GENDERS = ['male', 'female', 'other'] as const;
export type Gender = (typeof GENDERS)[number];

export interface Vec4 {
  x: number;
  y: number;
  z: number;
  heading: number;
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export interface CharacterIdentity {
  firstName: string;
  lastName: string;
  /** ISO calendar date, `YYYY-MM-DD`. */
  dateOfBirth: string;
  gender: Gender;
}

// ---------------------------------------------------------------------------
// Model: appearance + clothing. Shapes map 1:1 onto GTA natives.
// ---------------------------------------------------------------------------

/** `SetPedHeadBlendData`. Parent ids 0–45, mixes 0–1. */
export interface HeadBlend {
  shapeFirst: number;
  shapeSecond: number;
  skinFirst: number;
  skinSecond: number;
  shapeMix: number;
  skinMix: number;
}

/** One entry of `SetPedHeadOverlay` + `SetPedHeadOverlayColor`. `index` 255 = none. */
export interface HeadOverlay {
  index: number;
  /** 0–1 */
  opacity: number;
  color: number;
  secondColor: number;
}

export const FACE_FEATURE_COUNT = 20;
export const HEAD_OVERLAY_COUNT = 13;

export interface Appearance {
  headBlend: HeadBlend;
  /** Exactly 20 values, each -1..1; array index = face feature id (`SetPedFaceFeature`). */
  faceFeatures: number[];
  /** Exactly 13 entries; array index = overlay id 0–12 (`SetPedHeadOverlay`). */
  headOverlays: HeadOverlay[];
  /** Hair is ped component 2 + `SetPedHairColor`. */
  hair: { style: number; texture: number; color: number; highlight: number };
  eyeColor: number;
}

/** Ped component ids that count as clothing (0 = head and 2 = hair are appearance). */
export const CLOTHING_COMPONENT_IDS = [1, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;
/** Ped prop ids: hat, glasses, ears, watch, bracelet. */
export const PROP_IDS = [0, 1, 2, 6, 7] as const;

export interface ClothingComponent {
  component: number;
  drawable: number;
  texture: number;
}

export interface ClothingProp {
  prop: number;
  /** -1 = no prop (`ClearPedProp`). */
  drawable: number;
  texture: number;
}

export interface Clothing {
  components: ClothingComponent[];
  props: ClothingProp[];
}

export interface CharacterModel {
  /** Ped model name, e.g. `mp_f_freemode_01`. */
  model: string;
  /** Only meaningful for freemode peds; `null` for other models. */
  appearance: Appearance | null;
  clothing: Clothing;
}

// ---------------------------------------------------------------------------
// Character
// ---------------------------------------------------------------------------

/**
 * Free-form per-character data. Convention: top-level keys are namespaced by the
 * owning module (`metadata.vjs_inventory`); only that module writes its key.
 */
export type CharacterMetadata = Record<string, unknown>;

export interface Character {
  /** UUID v4. */
  id: string;
  /** Account identifier, e.g. `license:abc…` (type set by `vjs_character_identifier`). */
  account: string;
  identity: CharacterIdentity;
  model: CharacterModel;
  metadata: CharacterMetadata;
  /** Last saved world position; `null` until the character has been played. */
  position: Vec4 | null;
  /** ISO-8601 UTC timestamps. */
  createdAt: string;
  updatedAt: string;
  lastPlayedAt: string | null;
}

export interface CharacterSummary {
  id: string;
  identity: CharacterIdentity;
  /** Ped model name. */
  model: string;
  lastPlayedAt: string | null;
  /** The full model (appearance and clothing). Present only when listed with `{ includeModel: true }`. */
  characterModel?: CharacterModel;
  /** Non-expired statuses from all modules, most severe first, then most recently updated. */
  statuses: CharacterStatus[];
}

export interface ListCharactersOptions {
  /** Include each character's full `CharacterModel` (e.g. to render a lineup). Default `false`. */
  includeModel?: boolean;
}

export interface CreateCharacterInput {
  identity: CharacterIdentity;
  model: CharacterModel;
  metadata?: CharacterMetadata;
}

export interface CreateCharacterOptions {
  /**
   * Maximum number of live characters the account may have, enforced atomically with the insert.
   * Integer ≥ 1. Selectors pass their slot count here. When omitted, the deprecated
   * `vjs_character_max_per_account` convar applies.
   */
  limit?: number;
}

export interface LoadCharacterOptions {
  /** Overrides the saved position / default spawn. */
  spawn?: Vec4;
  /** Admin tooling only: load even if a status has `blocksLoad`. Selectors must never set this. */
  ignoreBlocks?: boolean;
}

export interface RestoreCharacterOptions {
  /** Maximum live characters for the account, checked atomically like `createCharacter`'s `limit`. */
  limit?: number;
}

export interface DeleteCharacterOptions {
  /** Admin tooling only: delete even if a status has `blocksDelete`. Selectors must never set this. */
  ignoreBlocks?: boolean;
}

// ---------------------------------------------------------------------------
// Statuses: per-character annotations owned by other modules (jail, medical…)
// ---------------------------------------------------------------------------

export const STATUS_SEVERITIES = ['info', 'warning', 'danger'] as const;
export type StatusSeverity = (typeof STATUS_SEVERITIES)[number];

export const STATUS_LABEL_MAX_LENGTH = 100;
export const STATUS_DETAIL_MAX_LENGTH = 500;
export const STATUS_MAX_PER_CHARACTER = 32;

/** What an owner passes to `setStatus`. */
export interface CharacterStatusInput {
  /** Plain text shown to the player, 1–100 chars. Not a localisation key, never markup. */
  label: string;
  /** Optional plain text, ≤ 500 chars. */
  detail?: string | null;
  severity: StatusSeverity;
  /** Prevents `loadCharacter` (default `false`). */
  blocksLoad?: boolean;
  /** Prevents `deleteCharacter` (default `false`). */
  blocksDelete?: boolean;
  /** ISO-8601 UTC (`…Z`), in the future. `null`/omitted = until cleared. Expired statuses vanish by themselves. */
  expiresAt?: string | null;
}

/**
 * A status on a character, identified by `(characterId, owner, key)`.
 *
 * ⚠️ **Statuses are public to the character's player.** `label` and `detail` are sent to that
 * player's client (e.g. by the character selector). Never put secrets, internal ids or staff-only
 * notes in them; keep private data in the owning module's own storage.
 */
export interface CharacterStatus {
  /** Resource that set it (from `GetInvokingResource()`). */
  owner: string;
  /** Chosen by the owner, `[a-z0-9_:-]{1,64}`. */
  key: string;
  label: string;
  detail: string | null;
  severity: StatusSeverity;
  blocksLoad: boolean;
  blocksDelete: boolean;
  /** ISO-8601 UTC, or `null` = until cleared. */
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Admin: search and audit log
// ---------------------------------------------------------------------------

export interface SearchCharactersOptions {
  /** Exact character id, or a case-insensitive prefix of the first, last or full name. ≤ 100 chars. */
  query?: string;
  /** Only characters of this account identifier. */
  account?: string;
  /** Include soft-deleted characters (not yet purged). Default `false`. */
  includeDeleted?: boolean;
  /** Default 50, max 200. */
  limit?: number;
}

/** A summary for admin tools. Soft-deleted characters have `deletedAt` set and no statuses. */
export interface AdminCharacterSummary extends CharacterSummary {
  account: string;
  createdAt: string;
  deletedAt: string | null;
}

export const AUDIT_ACTIONS = [
  'created',
  'identity_updated',
  'model_updated',
  'deleted',
  'restored',
  'purged',
  'status_set',
  'status_cleared',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEntry {
  id: number;
  characterId: string;
  account: string;
  action: AuditAction;
  /** The resource that called the export (`vjs_character` for its own actions, e.g. purge). */
  actorResource: string;
  /** The player's server id when the export took one (`createCharacter`), else `null`. */
  actorSrc: number | null;
  /** What changed. The shape depends on `action`. */
  details: unknown;
  createdAt: string;
}

export interface GetAuditLogOptions {
  /** Default 50, max 500. */
  limit?: number;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type CharacterError =
  | 'no_account' // player lacks the configured identifier type
  | 'not_found'
  | 'not_owner'
  | 'limit_reached'
  | 'invalid' // validation failed; see `message`
  | 'already_active' // character is loaded (by this or another player)
  | 'not_loaded'
  | 'busy' // a load is already in progress for this player
  | 'spawn_failed'
  | 'spawn_timeout'
  | 'db_error'
  | 'blocked' // a status blocks this load/delete; `message` lists the labels
  | 'not_ready'; // vjs_character hasn't finished starting (see CHARACTER_GLOBAL_STATE_KEY)

export type Result<T> = { ok: true; value: T } | { ok: false; reason: CharacterError; message?: string };

// ---------------------------------------------------------------------------
// State bag
// ---------------------------------------------------------------------------

/** `Player(src).state[CHARACTER_STATE_KEY]` — replicated. Present ⇔ a character is in the world. */
export const CHARACTER_STATE_KEY = 'vjs_character' as const;

export interface ActiveCharacterState {
  id: string;
  identity: CharacterIdentity;
}

/**
 * `GlobalState[CHARACTER_GLOBAL_STATE_KEY]`, replicated. `ready` turns `true` once migrations and
 * rehydration are done, and goes back to `false` while the resource stops or restarts. Until it's
 * `true`, async exports fail with `not_ready`. Wait for it with a state bag change handler on the
 * `global` bag rather than polling.
 */
export const CHARACTER_GLOBAL_STATE_KEY = 'vjs_character' as const;

export interface CharacterGlobalState {
  ready: boolean;
}

// ---------------------------------------------------------------------------
// Events. `<side>` = the side that HANDLES the event.
// ---------------------------------------------------------------------------

export const CharacterEvents = {
  /** Server-local broadcasts (`on`). */
  serverCreated: 'vjs:character:server:created',
  serverUpdated: 'vjs:character:server:updated',
  serverDeleted: 'vjs:character:server:deleted',
  serverLoaded: 'vjs:character:server:loaded',
  serverUnloaded: 'vjs:character:server:unloaded',
  serverStatusChanged: 'vjs:character:server:statusChanged',
  serverRestored: 'vjs:character:server:restored',

  /** Client-local broadcasts (`on`), emitted by vjs_character's client script. */
  clientLoaded: 'vjs:character:client:loaded',
  clientUnloaded: 'vjs:character:client:unloaded',
} as const;

export interface CharacterCreatedPayload {
  account: string;
  character: CharacterSummary;
}

export type CharacterUpdatedField = 'identity' | 'model' | 'metadata';

export interface CharacterUpdatedPayload {
  id: string;
  fields: CharacterUpdatedField[];
  /** For `fields: ['metadata']`: the metadata key(s) written, so listeners can skip keys they don't own. */
  keys?: string[];
}

export interface CharacterDeletedPayload {
  id: string;
  account: string;
}

export interface CharacterRestoredPayload {
  id: string;
  account: string;
}

export interface CharacterLoadedPayload {
  src: number;
  character: Character;
}

export type UnloadReason = 'unload' | 'switch' | 'dropped';

export interface CharacterUnloadedPayload {
  src: number;
  characterId: string;
  reason: UnloadReason;
}

/** A status was set (`status`) or cleared (`status: null`). Not emitted when a status expires. */
export interface CharacterStatusChangedPayload {
  characterId: string;
  owner: string;
  key: string;
  status: CharacterStatus | null;
}

export interface ClientCharacterLoadedPayload {
  character: ActiveCharacterState;
}

export interface ClientCharacterUnloadedPayload {
  characterId: string;
  reason: UnloadReason;
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

/** `exports.vjs_character` on the server. */
export interface VjsCharacterServerExports {
  // CRUD
  createCharacter(src: number, input: CreateCharacterInput, options?: CreateCharacterOptions): Promise<Result<Character>>;
  /** @deprecated Use `findCharacter`, which reports DB errors instead of returning `null`. */
  getCharacter(id: string): Promise<Character | null>;
  /** `ok(null)` when not found (or soft-deleted); `db_error` / `not_ready` on failure. */
  findCharacter(id: string): Promise<Result<Character | null>>;
  listCharacters(src: number, options?: ListCharactersOptions): Promise<Result<CharacterSummary[]>>;
  /** @deprecated Use `findCharactersByAccount`, which reports DB errors instead of returning `[]`. */
  listCharactersByAccount(account: string): Promise<CharacterSummary[]>;
  /** Like `listCharacters`, but by account identifier (e.g. `license:…`) instead of a connected player. */
  findCharactersByAccount(account: string, options?: ListCharactersOptions): Promise<Result<CharacterSummary[]>>;
  updateIdentity(id: string, patch: Partial<CharacterIdentity>): Promise<Result<Character>>;
  updateModel(id: string, patch: Partial<CharacterModel>): Promise<Result<Character>>;
  deleteCharacter(id: string, options?: DeleteCharacterOptions): Promise<Result<null>>;

  /** Admin tooling: undo a soft delete (not possible once purged). */
  restoreCharacter(id: string, options?: RestoreCharacterOptions): Promise<Result<CharacterSummary>>;

  // Lifecycle
  loadCharacter(src: number, id: string, options?: LoadCharacterOptions): Promise<Result<Character>>;
  unloadCharacter(src: number): Promise<Result<null>>;

  // Sync reads (memory)
  getActiveCharacter(src: number): Character | null;
  getActiveCharacterId(src: number): string | null;
  getPlayerByCharacterId(id: string): number | null;
  getAccount(src: number): string | null;

  // Statuses. The owner is always the calling resource.
  setStatus(characterId: string, key: string, input: CharacterStatusInput): Promise<Result<CharacterStatus>>;
  /** Idempotent: clearing a missing status succeeds. */
  clearStatus(characterId: string, key: string): Promise<Result<null>>;
  /** Non-expired statuses from all owners, most severe first. */
  getStatuses(characterId: string): Promise<Result<CharacterStatus[]>>;
  /** Admin tooling: clears any owner's status (e.g. after uninstalling a module). */
  adminClearStatus(characterId: string, owner: string, key: string): Promise<Result<null>>;

  // Admin
  /** Search across accounts, including soft-deleted characters if asked. */
  searchCharacters(options?: SearchCharactersOptions): Promise<Result<AdminCharacterSummary[]>>;
  /** Newest first. Works for purged characters too. */
  getAuditLog(characterId: string, options?: GetAuditLogOptions): Promise<Result<AuditEntry[]>>;

  // Metadata of the active character (write-through)
  getMetadata(src: number, key: string): unknown;
  setMetadata(src: number, key: string, value: unknown): Promise<Result<null>>;
  /** Like `setMetadata`, for any live character, loaded or not (e.g. an admin paying someone offline). */
  setMetadataById(characterId: string, key: string, value: unknown): Promise<Result<null>>;
}

/** `exports.vjs_character` on the client. */
export interface VjsCharacterClientExports {
  /** Applies a model to the local ped (previews in creators / shops). Does not persist. */
  applyCharacterModel(model: CharacterModel): Promise<boolean>;
  /**
   * Dresses any ped (e.g. a local lineup ped) with appearance and clothing. It can't change the
   * ped's model: create the ped with `model.model` first. Returns `false` (and logs why) if the
   * model is invalid, the ped doesn't exist, or the ped's model doesn't match. Does not persist.
   */
  applyCharacterModelToPed(ped: number, model: CharacterModel): boolean;
  /** Reads the local ped's current model, appearance and clothing. */
  readCharacterModel(): CharacterModel;
  isLoaded(): boolean;
}

// ---------------------------------------------------------------------------
// Helpers: pure, dependency-free runtime code (docs/module-interop.md §9).
// Consumers bundle their own copy, so these must never touch natives, I/O or shared state,
// and must return fresh objects so callers can mutate the result safely.
// ---------------------------------------------------------------------------

export const FREEMODE_MALE = 'mp_m_freemode_01' as const;
export const FREEMODE_FEMALE = 'mp_f_freemode_01' as const;

/** True for the two freemode models, the only ones that take an `Appearance` (case-insensitive). */
export function isFreemodeModel(model: string): boolean {
  const m = model.toLowerCase();
  return m === FREEMODE_MALE || m === FREEMODE_FEMALE;
}

/** A neutral, valid freemode appearance: mixed parents, no overlays, default hair and eyes. */
export function defaultAppearance(): Appearance {
  return {
    headBlend: { shapeFirst: 0, shapeSecond: 0, skinFirst: 0, skinSecond: 0, shapeMix: 0.5, skinMix: 0.5 },
    faceFeatures: Array.from({ length: FACE_FEATURE_COUNT }, () => 0),
    headOverlays: Array.from({ length: HEAD_OVERLAY_COUNT }, () => ({ index: 255, opacity: 1, color: 0, secondColor: 0 })),
    hair: { style: 0, texture: 0, color: 0, highlight: 0 },
    eyeColor: 0,
  };
}

/** Empty clothing = the ped's default component variation. */
export function emptyClothing(): Clothing {
  return { components: [], props: [] };
}

/**
 * A minimal valid model for a gender: the female freemode model for `female`, else the male one
 * (`other` included), with the default appearance and empty clothing. Used by creators as a
 * starting point and by the dev commands.
 */
export function defaultCharacterModel(gender: Gender): CharacterModel {
  return {
    model: gender === 'female' ? FREEMODE_FEMALE : FREEMODE_MALE,
    appearance: defaultAppearance(),
    clothing: emptyClothing(),
  };
}
