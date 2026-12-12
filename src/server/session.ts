/**
 * Active sessions: which player has which character in the world.
 *
 * Source of truth for "loaded" is the replicated state bag `Player(src).state.vjs_character`.
 * It's written only after the client confirms the ped exists, and it survives a resource
 * restart, so `rehydrate()` rebuilds the in-memory maps from it (docs/module-interop.md §4).
 */
import { randomUUID } from 'crypto';
import {
  CHARACTER_STATE_KEY,
  CharacterEvents,
  type ActiveCharacterState,
  type Character,
  type CharacterLoadedPayload,
  type CharacterUnloadedPayload,
  type LoadCharacterOptions,
  type Result,
  type UnloadReason,
  type Vec4,
} from '../shared/api';
import {
  InternalEvents,
  type SessionLoaded,
  type SessionUnloaded,
  type SpawnAborted,
  type SpawnRequest,
  type SpawnResponse,
} from '../shared/internal';
import { validateVec4 } from '../shared/validation';
import type { AccountResolver } from './account';
import type { Config } from './config';
import type { Repository } from './repository';
import { blockingMessage } from './status';
import { dbError, fail, KeyedQueue, ok, playerExists } from './util';

interface ActiveSession {
  character: Character;
  lastPosition: Vec4 | null;
}

interface PendingLoad {
  requestId: string;
  /** Snapshot from the start of the load; re-read on activation (see `activate`). */
  character: Character;
  /** The client confirmed the spawn; activation is running. Further confirmations are ignored. */
  confirmed: boolean;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: Result<Character>) => void;
}

export class Sessions {
  private readonly active = new Map<number, ActiveSession>();
  private readonly byCharacter = new Map<string, number>();
  private readonly pending = new Map<number, PendingLoad>();
  /** Players with a load in progress (covers the DB fetch before `pending` is set). */
  private readonly loading = new Set<number>();
  private positionTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly repo: Repository,
    private readonly config: Config,
    private readonly accounts: AccountResolver,
    /** Per-character write queue shared with CharacterService and StatusService. */
    private readonly writes: KeyedQueue = new KeyedQueue(),
  ) {}

  // ---------------------------------------------------------------- reads

  getActive(src: number): Character | null {
    return this.active.get(src)?.character ?? null;
  }

  getPlayerByCharacterId(id: string): number | null {
    return this.byCharacter.get(id) ?? null;
  }

  /** Loaded, or currently being loaded, by anyone. */
  isInUse(characterId: string): boolean {
    if (this.byCharacter.has(characterId)) return true;
    for (const p of this.pending.values()) if (p.character.id === characterId) return true;
    return false;
  }

  /** Replaces the in-memory copy after an update (and refreshes the bag if identity changed). */
  replaceActive(character: Character): void {
    const src = this.byCharacter.get(character.id);
    if (src === undefined) return;
    const session = this.active.get(src);
    if (!session) return;
    session.character = character;
    this.writeBag(src, character);
  }

  // ---------------------------------------------------------------- load

  async load(src: number, characterId: string, options: LoadCharacterOptions = {}): Promise<Result<Character>> {
    if (!playerExists(src)) return fail('invalid', 'player is not connected');
    if (typeof options !== 'object' || options === null) return fail('invalid', 'options must be an object');
    if (options.spawn !== undefined) {
      const err = validateVec4(options.spawn);
      if (err) return fail('invalid', err);
    }
    if (options.ignoreBlocks !== undefined && typeof options.ignoreBlocks !== 'boolean') {
      return fail('invalid', 'options.ignoreBlocks must be a boolean');
    }
    const account = this.accounts.get(src);
    if (!account) return fail('no_account', `player has no ${this.config.identifier} identifier`);
    if (this.loading.has(src)) return fail('busy');
    // FR-S-11: server ids are reused after a disconnect, so after every await make sure `src` is
    // still the same connection, or another player's character could be spawned onto them.
    const token = this.accounts.token(src);
    const gone = (): boolean => this.accounts.token(src) !== token || !playerExists(src);

    this.loading.add(src);
    try {
      let character: Character | null;
      try {
        character = await this.repo.findById(characterId);
      } catch (e) {
        return dbError(e);
      }
      if (gone()) return fail('invalid', 'player disconnected');
      if (!character) return fail('not_found');
      if (character.account !== account) return fail('not_owner');
      // ST-L-1 / ST-L-3: fail closed, whether or not the status owner is running.
      if (options.ignoreBlocks !== true) {
        try {
          const blocked = blockingMessage(await this.repo.findStatuses(characterId), 'blocksLoad');
          if (blocked) return fail('blocked', blocked);
        } catch (e) {
          return dbError(e);
        }
      }
      if (gone()) return fail('invalid', 'player disconnected');

      const holder = this.byCharacter.get(characterId);
      if (holder !== undefined) return fail('already_active', holder === src ? 'already loaded by this player' : undefined);
      if (this.isInUse(characterId)) return fail('already_active', 'being loaded by another player');

      if (this.active.has(src)) {
        await this.unload(src, 'switch');
        if (gone()) return fail('invalid', 'player disconnected');
      }

      const position = options.spawn ?? character.position ?? this.config.defaultSpawn;
      return await this.requestSpawn(src, character, position);
    } finally {
      this.loading.delete(src);
    }
  }

  private requestSpawn(src: number, character: Character, position: Vec4): Promise<Result<Character>> {
    return new Promise((resolve) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => {
        if (this.pending.get(src)?.requestId !== requestId) return;
        this.pending.delete(src);
        // FR-S-6: the client may still finish later; tell it to hide the ped instead of leaving it live.
        const aborted: SpawnAborted = { requestId };
        emitNet(InternalEvents.spawnAborted, src, aborted);
        resolve(fail('spawn_timeout'));
      }, this.config.spawnTimeoutMs);

      this.pending.set(src, { requestId, character, confirmed: false, timer, resolve });

      const request: SpawnRequest = { requestId, characterId: character.id, model: character.model, position };
      emitNet(InternalEvents.spawn, src, request);
    });
  }

  /** Client → server confirmation. `response` is untrusted. */
  onSpawned(src: number, response: unknown): void {
    if (typeof response !== 'object' || response === null) return;
    const { requestId, ok: spawnedOk, error } = response as Partial<SpawnResponse>;
    const pending = this.pending.get(src);
    if (!pending || pending.confirmed || typeof requestId !== 'string' || pending.requestId !== requestId) return;

    clearTimeout(pending.timer);

    if (spawnedOk !== true) {
      this.pending.delete(src);
      pending.resolve(fail('spawn_failed', typeof error === 'string' ? error.slice(0, 200) : undefined));
      return;
    }

    pending.confirmed = true;
    void this.activate(src, pending);
  }

  /**
   * Makes a confirmed load active. Runs in the per-character write queue and re-reads the
   * character, because the snapshot in `pending` is from the start of the load and writes may
   * have landed since (identity, model, metadata by id). Any write either completed before this
   * re-read or is queued behind it and then sees the session. `pending` stays registered until
   * the end, so `isInUse` keeps blocking deletes and `drop` can still cancel.
   */
  private activate(src: number, pending: PendingLoad): Promise<void> {
    return this.writes.run(pending.character.id, async () => {
      let fresh: Character | null = pending.character;
      try {
        fresh = await this.repo.findById(pending.character.id);
      } catch (e) {
        // The ped is already in the world: fall back to the snapshot rather than fail the load.
        console.error('[vjs_character] re-reading character on activation failed; using the load snapshot', e);
      }
      // Dropped (or superseded) while we waited: `drop` already resolved the load.
      if (this.pending.get(src) !== pending) return;
      this.pending.delete(src);
      if (!fresh) {
        pending.resolve(fail('not_found', 'character vanished during load'));
        return;
      }
      this.activateNow(src, fresh, pending);
    });
  }

  private activateNow(src: number, loaded: Character, pending: PendingLoad): void {
    const character: Character = { ...loaded, lastPlayedAt: nowIso() };
    this.active.set(src, { character, lastPosition: character.position });
    this.byCharacter.set(character.id, src);
    this.writeBag(src, character);

    this.repo.touchLastPlayed(character.id).catch((e) => console.error('[vjs_character] touchLastPlayed failed', e));

    const payload: CharacterLoadedPayload = { src, character };
    emit(CharacterEvents.serverLoaded, payload);
    const clientPayload: SessionLoaded = { character: toState(character) };
    emitNet(InternalEvents.sessionLoaded, src, clientPayload);

    pending.resolve(ok(character));
  }

  // ---------------------------------------------------------------- unload

  async unload(src: number, reason: UnloadReason): Promise<Result<null>> {
    const session = this.active.get(src);
    if (!session) return fail('not_loaded');

    const position = readPosition(src) ?? session.lastPosition;
    const characterId = session.character.id;

    // Update memory first so concurrent calls see a consistent state.
    this.active.delete(src);
    this.byCharacter.delete(characterId);

    if (reason !== 'dropped') {
      Player(src).state.set(CHARACTER_STATE_KEY, null, true);
      const clientPayload: SessionUnloaded = { characterId, reason };
      emitNet(InternalEvents.sessionUnloaded, src, clientPayload);
    }

    const payload: CharacterUnloadedPayload = { src, characterId, reason };
    emit(CharacterEvents.serverUnloaded, payload);

    if (position) {
      try {
        await this.repo.updatePosition(characterId, position);
      } catch (e) {
        console.error(`[vjs_character] failed to save position for ${characterId}`, e);
      }
    }
    return ok(null);
  }

  /** `playerDropped`: cancel any pending (or activating) load and unload. The bag is discarded by the server. */
  async drop(src: number): Promise<void> {
    // First, synchronously: invalidates the connection token so in-flight work for this player
    // stops before the server id is handed to someone else (FR-S-11).
    this.accounts.forget(src);
    const pending = this.pending.get(src);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(src);
      pending.resolve(fail('spawn_failed', 'player dropped'));
    }
    await this.unload(src, 'dropped');
  }

  // ---------------------------------------------------------------- restart support

  /**
   * After a resource restart, players still carry the state bag. Reload their characters
   * from the DB into memory — no respawn, no events (other modules never lost track).
   */
  async rehydrate(): Promise<void> {
    for (const id of getPlayers()) {
      const src = Number(id);
      const bag = Player(src).state[CHARACTER_STATE_KEY] as ActiveCharacterState | null | undefined;
      if (!bag?.id) continue;

      try {
        const character = await this.repo.findById(bag.id);
        // The player may have dropped while we waited on the DB; their bag is gone with them.
        if (!playerExists(src)) continue;
        const account = this.accounts.get(src);
        if (!character || character.account !== account || this.byCharacter.has(character.id)) {
          Player(src).state.set(CHARACTER_STATE_KEY, null, true);
          continue;
        }
        this.active.set(src, { character, lastPosition: readPosition(src) ?? character.position });
        this.byCharacter.set(character.id, src);
        this.writeBag(src, character);
      } catch (e) {
        // Keep the bag: a later restart (or the DB coming back) can still rehydrate.
        console.error(`[vjs_character] rehydrate failed for player ${src}`, e);
      }
    }
    if (this.active.size > 0) console.log(`[vjs_character] rehydrated ${this.active.size} active character(s)`);
  }

  // ---------------------------------------------------------------- positions

  startPositionTracking(): void {
    this.stopPositionTracking();
    this.positionTimer = setInterval(() => void this.savePositions(), this.config.positionIntervalMs);
  }

  stopPositionTracking(): void {
    if (this.positionTimer) clearInterval(this.positionTimer);
    this.positionTimer = null;
  }

  async savePositions(): Promise<void> {
    for (const [src, session] of this.active) {
      const position = readPosition(src);
      if (!position) continue;
      session.lastPosition = position;
      session.character = { ...session.character, position };
      try {
        await this.repo.updatePosition(session.character.id, position);
      } catch (e) {
        console.error(`[vjs_character] failed to save position for ${session.character.id}`, e);
      }
    }
  }

  // ---------------------------------------------------------------- helpers

  private writeBag(src: number, character: Character): void {
    Player(src).state.set(CHARACTER_STATE_KEY, toState(character), true);
  }
}

function toState(character: Character): ActiveCharacterState {
  return { id: character.id, identity: character.identity };
}

/** Server-side read via OneSync. Returns null when the ped doesn't exist or sits at the origin. */
function readPosition(src: number): Vec4 | null {
  const ped = GetPlayerPed(String(src));
  if (!ped || !DoesEntityExist(ped)) return null;
  const [x, y, z] = GetEntityCoords(ped);
  if (x === 0 && y === 0 && z === 0) return null;
  const round = (n: number) => Math.round(n * 100) / 100;
  return { x: round(x), y: round(y), z: round(z), heading: round(GetEntityHeading(ped)) };
}

export function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}
