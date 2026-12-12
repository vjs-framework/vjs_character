/**
 * Character CRUD rules: validation, model allowlist, per-account limit, write ordering,
 * keeping active sessions in sync, and broadcasting change events.
 */
import { randomUUID } from 'crypto';
import {
  CharacterEvents,
  type Character,
  type CharacterCreatedPayload,
  type CharacterDeletedPayload,
  type CharacterIdentity,
  type CharacterMetadata,
  type CharacterModel,
  type CharacterSummary,
  type CharacterUpdatedField,
  type CharacterUpdatedPayload,
  type CreateCharacterInput,
  type AdminCharacterSummary,
  type AuditEntry,
  type CharacterRestoredPayload,
  type CreateCharacterOptions,
  type GetAuditLogOptions,
  type RestoreCharacterOptions,
  type SearchCharactersOptions,
  type DeleteCharacterOptions,
  type ListCharactersOptions,
  type Result,
} from '../shared/api';
import { InternalEvents, type ApplyModelRequest } from '../shared/internal';
import {
  normaliseName,
  validateAppearanceForModel,
  validateCharacterModel,
  validateIdentity,
  validateMetadata,
} from '../shared/validation';
import type { AccountResolver } from './account';
import { AuditLog, SYSTEM_ACTOR, type Actor } from './audit';
import type { Config } from './config';
import type { Repository } from './repository';
import { nowIso, type Sessions } from './session';
import { blockingMessage } from './status';
import { dbError, fail, KeyedQueue, ok } from './util';

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function normaliseIdentity(identity: CharacterIdentity): CharacterIdentity {
  return {
    firstName: normaliseName(identity.firstName),
    lastName: normaliseName(identity.lastName),
    dateOfBirth: identity.dateOfBirth,
    gender: identity.gender,
  };
}

/** Rebuilds a model with only known keys, so unexpected client/caller fields never get persisted. */
function normaliseModel(model: CharacterModel): CharacterModel {
  const a = model.appearance;
  return {
    model: model.model.toLowerCase(),
    appearance:
      a === null
        ? null
        : {
            headBlend: {
              shapeFirst: a.headBlend.shapeFirst,
              shapeSecond: a.headBlend.shapeSecond,
              skinFirst: a.headBlend.skinFirst,
              skinSecond: a.headBlend.skinSecond,
              shapeMix: a.headBlend.shapeMix,
              skinMix: a.headBlend.skinMix,
            },
            faceFeatures: [...a.faceFeatures],
            headOverlays: a.headOverlays.map((o) => ({
              index: o.index,
              opacity: o.opacity,
              color: o.color,
              secondColor: o.secondColor,
            })),
            hair: { style: a.hair.style, texture: a.hair.texture, color: a.hair.color, highlight: a.hair.highlight },
            eyeColor: a.eyeColor,
          },
    clothing: {
      components: model.clothing.components.map((c) => ({ component: c.component, drawable: c.drawable, texture: c.texture })),
      props: model.clothing.props.map((p) => ({ prop: p.prop, drawable: p.drawable, texture: p.texture })),
    },
  };
}

export class CharacterService {
  private readonly creating = new Set<string>();

  constructor(
    private readonly repo: Repository,
    private readonly config: Config,
    private readonly accounts: AccountResolver,
    private readonly sessions: Sessions,
    /** Per-character write queue, shared with Sessions and StatusService. */
    private readonly writes: KeyedQueue = new KeyedQueue(),
    private readonly audit: AuditLog = new AuditLog(repo),
  ) {}

  private isModelAllowed(model: string): boolean {
    return this.config.allowedModels === null || this.config.allowedModels.has(model.toLowerCase());
  }

  /** Active in-memory copy if loaded (freshest), else the DB. */
  private async current(id: string): Promise<Character | null> {
    const src = this.sessions.getPlayerByCharacterId(id);
    const active = src === null ? null : this.sessions.getActive(src);
    return active ?? (await this.repo.findById(id));
  }

  private emitUpdated(id: string, fields: CharacterUpdatedField[], keys?: string[]): void {
    const payload: CharacterUpdatedPayload = keys ? { id, fields, keys } : { id, fields };
    emit(CharacterEvents.serverUpdated, payload);
  }

  // ---------------------------------------------------------------- create / read

  async create(
    src: number,
    input: CreateCharacterInput,
    options: CreateCharacterOptions = {},
    actor: Actor = { ...SYSTEM_ACTOR, src },
  ): Promise<Result<Character>> {
    const account = this.accounts.get(src);
    if (!account) return fail('no_account', `player has no ${this.config.identifier} identifier`);
    if (!isObject(input)) return fail('invalid', 'input must be an object');
    if (!isObject(options)) return fail('invalid', 'options must be an object');
    const { limit = this.config.maxPerAccount } = options;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) {
      return fail('invalid', 'options.limit must be an integer of at least 1');
    }

    const metadata = input.metadata ?? {};
    const err =
      validateIdentity(input.identity) ?? validateCharacterModel(input.model) ?? validateMetadata(metadata);
    if (err) return fail('invalid', err);
    if (!this.isModelAllowed(input.model.model)) return fail('invalid', `model ${input.model.model} is not allowed`);

    // Per-account guard so two concurrent creates can't both pass the limit check, whichever
    // limit each caller passes.
    if (this.creating.has(account)) return fail('busy');
    this.creating.add(account);
    try {
      const count = await this.repo.countByAccount(account);
      if (count >= limit) {
        return fail('limit_reached', `maximum of ${limit} characters`);
      }

      const id = randomUUID();
      await this.repo.insert({
        id,
        account,
        identity: normaliseIdentity(input.identity),
        model: normaliseModel(input.model),
        metadata: JSON.parse(JSON.stringify(metadata)) as CharacterMetadata,
      });
      const character = await this.repo.findById(id);
      if (!character) return fail('db_error', 'character vanished after insert');

      const payload: CharacterCreatedPayload = { account, character: toSummary(character) };
      emit(CharacterEvents.serverCreated, payload);
      this.audit.record({ characterId: id, account, action: 'created', actor, details: { identity: character.identity, model: character.model.model } });
      return ok(character);
    } catch (e) {
      return dbError(e);
    } finally {
      this.creating.delete(account);
    }
  }

  /** Freshest copy (FR-C-5): `ok(null)` for not found, `db_error` on failure (Q12). */
  async find(id: string): Promise<Result<Character | null>> {
    if (typeof id !== 'string') return fail('invalid', 'id must be a string');
    try {
      return ok(await this.current(id));
    } catch (e) {
      return dbError(e);
    }
  }

  /** @deprecated `find` without the error: `null` for not found **and** on failure. */
  async get(id: string): Promise<Character | null> {
    const result = await this.find(id);
    return result.ok ? result.value : null;
  }

  async listForPlayer(src: number, options: ListCharactersOptions = {}): Promise<Result<CharacterSummary[]>> {
    const account = this.accounts.get(src);
    if (!account) return fail('no_account', `player has no ${this.config.identifier} identifier`);
    const token = this.accounts.token(src);
    const result = await this.findForAccount(account, options);
    // FR-S-11: the caller will show this to `src`; if that's now a different player, don't.
    if (this.accounts.token(src) !== token) return fail('invalid', 'player disconnected');
    return result;
  }

  /** FR-C-6 by account identifier, reporting DB errors (Q12). */
  async findForAccount(account: string, options: ListCharactersOptions = {}): Promise<Result<CharacterSummary[]>> {
    if (typeof account !== 'string' || account === '') return fail('invalid', 'account must be a non-empty string');
    if (!isObject(options)) return fail('invalid', 'options must be an object');
    const { includeModel = false } = options;
    if (typeof includeModel !== 'boolean') return fail('invalid', 'options.includeModel must be a boolean');
    try {
      return ok(await this.repo.listByAccount(account, includeModel));
    } catch (e) {
      return dbError(e);
    }
  }

  /** @deprecated `findForAccount` without the error: `[]` for none **and** on failure. */
  async listForAccount(account: string): Promise<CharacterSummary[]> {
    const result = await this.findForAccount(account);
    return result.ok ? result.value : [];
  }

  // ---------------------------------------------------------------- update

  async updateIdentity(id: string, patch: Partial<CharacterIdentity>, actor: Actor = SYSTEM_ACTOR): Promise<Result<Character>> {
    const err = validateIdentity(patch, true);
    if (err) return fail('invalid', err);

    return this.writes.run(id, async () => {
      try {
        const existing = await this.current(id);
        if (!existing) return fail('not_found');
        const identity = normaliseIdentity({ ...existing.identity, ...pickDefined(patch) });
        if (!(await this.repo.updateIdentity(id, identity))) return fail('not_found');

        const updated: Character = { ...existing, identity, updatedAt: nowIso() };
        this.sessions.replaceActive(updated);
        this.emitUpdated(id, ['identity']);
        this.audit.record({ characterId: id, account: existing.account, action: 'identity_updated', actor, details: { before: existing.identity, after: identity } });
        return ok(updated);
      } catch (e) {
        return dbError(e);
      }
    });
  }

  async updateModel(id: string, patch: Partial<CharacterModel>, actor: Actor = SYSTEM_ACTOR): Promise<Result<Character>> {
    const err = validateCharacterModel(patch, true);
    if (err) return fail('invalid', err);

    return this.writes.run(id, async () => {
      try {
        const existing = await this.current(id);
        if (!existing) return fail('not_found');
        const model = normaliseModel({ ...existing.model, ...pickDefined(patch) });
        if (!this.isModelAllowed(model.model)) return fail('invalid', `model ${model.model} is not allowed`);
        // DATA-M-3 on the merged result, e.g. switching to a non-freemode model requires `appearance: null`.
        const appearanceErr = validateAppearanceForModel(model);
        if (appearanceErr) return fail('invalid', appearanceErr);
        if (!(await this.repo.updateModel(id, model))) return fail('not_found');

        const updated: Character = { ...existing, model, updatedAt: nowIso() };
        this.sessions.replaceActive(updated);

        const src = this.sessions.getPlayerByCharacterId(id);
        if (src !== null) {
          const request: ApplyModelRequest = { model };
          emitNet(InternalEvents.applyModel, src, request);
        }
        this.emitUpdated(id, ['model']);
        // AUD-3: which parts changed and the model names, not full appearance dumps.
        this.audit.record({
          characterId: id,
          account: existing.account,
          action: 'model_updated',
          actor,
          details: { fields: Object.keys(pickDefined(patch)), from: existing.model.model, to: model.model },
        });
        return ok(updated);
      } catch (e) {
        return dbError(e);
      }
    });
  }

  // ---------------------------------------------------------------- metadata (active characters)

  getMetadata(src: number, key: string): unknown {
    const character = this.sessions.getActive(src);
    if (!character || typeof key !== 'string') return null;
    return character.metadata[key] ?? null;
  }

  async setMetadata(src: number, key: string, value: unknown): Promise<Result<null>> {
    if (typeof key !== 'string' || key === '') return fail('invalid', 'key must be a non-empty string');
    const initial = this.sessions.getActive(src);
    if (!initial) return fail('not_loaded');
    const id = initial.id;

    return this.writes.run(id, async () => {
      // Re-read inside the queue: earlier queued writes may have changed it, or it was unloaded.
      const character = this.sessions.getActive(src);
      if (!character || character.id !== id) return fail('not_loaded');
      return this.writeMetadata(character, key, value);
    });
  }

  /** FR-MD-5 (Q7): any live character, loaded or not. Same rules and queue as `setMetadata`. */
  async setMetadataById(characterId: string, key: string, value: unknown): Promise<Result<null>> {
    if (typeof characterId !== 'string') return fail('invalid', 'characterId must be a string');
    if (typeof key !== 'string' || key === '') return fail('invalid', 'key must be a non-empty string');

    return this.writes.run(characterId, async () => {
      let character: Character | null;
      try {
        character = await this.current(characterId); // in-memory copy if loaded, else the DB
      } catch (e) {
        return dbError(e);
      }
      if (!character) return fail('not_found');
      return this.writeMetadata(character, key, value);
    });
  }

  /** Must run inside `writes` for `character.id`. Writes the DB first, then memory, then broadcasts. */
  private async writeMetadata(character: Character, key: string, value: unknown): Promise<Result<null>> {
    const metadata: CharacterMetadata = { ...character.metadata };
    if (value === undefined || value === null) delete metadata[key];
    else metadata[key] = value;

    const err = validateMetadata(metadata);
    if (err) return fail('invalid', err);
    const clean = JSON.parse(JSON.stringify(metadata)) as CharacterMetadata;

    try {
      if (!(await this.repo.updateMetadata(character.id, clean))) return fail('not_found');
    } catch (e) {
      return dbError(e);
    }
    this.sessions.replaceActive({ ...character, metadata: clean, updatedAt: nowIso() }); // no-op if not loaded
    this.emitUpdated(character.id, ['metadata'], [key]);
    return ok(null);
  }

  // ---------------------------------------------------------------- delete

  async delete(id: string, options: DeleteCharacterOptions = {}, actor: Actor = SYSTEM_ACTOR): Promise<Result<null>> {
    if (typeof id !== 'string') return fail('invalid', 'id must be a string');
    if (!isObject(options)) return fail('invalid', 'options must be an object');
    const { ignoreBlocks = false } = options;
    if (typeof ignoreBlocks !== 'boolean') return fail('invalid', 'options.ignoreBlocks must be a boolean');
    if (this.sessions.isInUse(id)) return fail('already_active', 'unload the character before deleting it');

    return this.writes.run(id, async () => {
      try {
        const existing = await this.repo.findById(id);
        if (!existing) return fail('not_found');
        if (this.sessions.isInUse(id)) return fail('already_active');
        // ST-L-6: checked inside the queue, so a status set while this delete waited counts.
        if (!ignoreBlocks) {
          const blocked = blockingMessage(await this.repo.findStatuses(id), 'blocksDelete');
          if (blocked) return fail('blocked', blocked);
        }
        if (!(await this.repo.softDelete(id))) return fail('not_found');

        const payload: CharacterDeletedPayload = { id, account: existing.account };
        emit(CharacterEvents.serverDeleted, payload);
        this.audit.record({ characterId: id, account: existing.account, action: 'deleted', actor, details: { ignoreBlocks } });
        return ok(null);
      } catch (e) {
        return dbError(e);
      }
    });
  }

  // ---------------------------------------------------------------- restore / purge (DATA-P-5, DATA-P-6)

  /** Admin: undo a soft delete. With `limit`, checked under the same per-account guard as create. */
  async restore(id: string, options: RestoreCharacterOptions = {}, actor: Actor = SYSTEM_ACTOR): Promise<Result<CharacterSummary>> {
    if (typeof id !== 'string') return fail('invalid', 'id must be a string');
    if (!isObject(options)) return fail('invalid', 'options must be an object');
    const { limit } = options;
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1)) {
      return fail('invalid', 'options.limit must be an integer of at least 1');
    }

    return this.writes.run(id, async () => {
      try {
        const account = await this.repo.findDeletedAccount(id);
        if (!account) return fail('not_found', 'no soft-deleted character with this id (live, purged or unknown)');
        if (this.creating.has(account)) return fail('busy');
        this.creating.add(account);
        try {
          if (limit !== undefined && (await this.repo.countByAccount(account)) >= limit) {
            return fail('limit_reached', `maximum of ${limit} characters`);
          }
          if (!(await this.repo.restore(id))) return fail('not_found');
        } finally {
          this.creating.delete(account);
        }
        const summary = await this.repo.findSummary(id);
        if (!summary) return fail('db_error', 'character vanished after restore');
        const payload: CharacterRestoredPayload = { id, account };
        emit(CharacterEvents.serverRestored, payload);
        this.audit.record({ characterId: id, account, action: 'restored', actor });
        return ok(summary);
      } catch (e) {
        return dbError(e);
      }
    });
  }

  /**
   * Hard-deletes characters soft-deleted at least `days` days ago (0 = never). Each one goes through
   * its write queue, so a concurrent restore either wins or finds nothing. Statuses cascade; audit
   * rows stay. Returns how many were purged.
   */
  async purgeDeleted(days: number): Promise<number> {
    if (!(days > 0)) return 0;
    const BATCH = 500;
    let total = 0;
    for (;;) {
      const batch = await this.repo.listPurgeable(days, BATCH);
      let purged = 0;
      for (const row of batch) {
        const n = await this.writes.run(row.id, () => this.repo.hardDelete([row.id]));
        if (n > 0) {
          purged++;
          this.audit.record({ characterId: row.id, account: row.account, action: 'purged', actor: SYSTEM_ACTOR, details: { deletedAt: row.deleted_at } });
        }
      }
      total += purged;
      if (batch.length < BATCH || purged === 0) break;
    }
    return total;
  }

  // ---------------------------------------------------------------- admin (ADM-1, ADM-2)

  async search(options: SearchCharactersOptions = {}): Promise<Result<AdminCharacterSummary[]>> {
    if (!isObject(options)) return fail('invalid', 'options must be an object');
    const { query, account, includeDeleted = false, limit = 50 } = options;
    if (query !== undefined && (typeof query !== 'string' || query.trim() === '' || query.trim().length > 100)) {
      return fail('invalid', 'query must be 1–100 characters');
    }
    if (account !== undefined && (typeof account !== 'string' || account === '')) return fail('invalid', 'account must be a non-empty string');
    if (typeof includeDeleted !== 'boolean') return fail('invalid', 'includeDeleted must be a boolean');
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200) return fail('invalid', 'limit must be an integer 1–200');
    try {
      return ok(await this.repo.search({ query: query?.trim() ?? null, account: account ?? null, includeDeleted, limit }));
    } catch (e) {
      return dbError(e);
    }
  }

  async auditLog(characterId: string, options: GetAuditLogOptions = {}): Promise<Result<AuditEntry[]>> {
    if (typeof characterId !== 'string' || characterId === '') return fail('invalid', 'characterId must be a non-empty string');
    if (!isObject(options)) return fail('invalid', 'options must be an object');
    const { limit = 50 } = options;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 500) return fail('invalid', 'limit must be an integer 1–500');
    try {
      return ok(await this.repo.findAudit(characterId, limit));
    } catch (e) {
      return dbError(e);
    }
  }
}

function toSummary(c: Character): CharacterSummary {
  // A brand-new character has no statuses yet.
  return { id: c.id, identity: c.identity, model: c.model.model, lastPlayedAt: c.lastPlayedAt, statuses: [] };
}

/** Drops `undefined` values so a partial patch never overwrites fields with undefined. */
function pickDefined<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<T>;
}
