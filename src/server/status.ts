/**
 * Character statuses (requirements §10): annotations owned by other modules that can block
 * loading and/or deleting a character. Writes share the per-character queue with CharacterService,
 * so a status set while a delete is queued is honoured (ST-L-6) and the cap can't be raced.
 */
import {
  CharacterEvents,
  STATUS_MAX_PER_CHARACTER,
  type CharacterStatus,
  type CharacterStatusChangedPayload,
  type CharacterStatusInput,
  type Result,
} from '../shared/api';
import { validateStatusInput, validateStatusKey, validateStatusOwner } from '../shared/validation';
import { AuditLog, type Actor } from './audit';
import type { Repository } from './repository';
import { dbError, fail, type KeyedQueue, ok } from './util';

/** Blocking statuses for an action; `message` for a `blocked` result. */
export function blockingMessage(statuses: CharacterStatus[], flag: 'blocksLoad' | 'blocksDelete'): string | null {
  const labels = statuses.filter((s) => s[flag]).map((s) => s.label);
  return labels.length === 0 ? null : labels.join(', ');
}

export class StatusService {
  constructor(
    private readonly repo: Repository,
    private readonly writes: KeyedQueue,
    private readonly audit: AuditLog = new AuditLog(repo),
  ) {}

  private emitChanged(characterId: string, owner: string, key: string, status: CharacterStatus | null): void {
    const payload: CharacterStatusChangedPayload = { characterId, owner, key, status };
    emit(CharacterEvents.serverStatusChanged, payload);
  }

  /** ST-E-1. `owner` comes from GetInvokingResource() in main.ts, never from the caller. */
  async set(
    owner: string,
    characterId: string,
    key: string,
    input: CharacterStatusInput,
    actor: Actor = { resource: owner, src: null },
  ): Promise<Result<CharacterStatus>> {
    if (typeof characterId !== 'string') return fail('invalid', 'characterId must be a string');
    const err = validateStatusKey(key) ?? validateStatusInput(input);
    if (err) return fail('invalid', err);
    const clean: CharacterStatusInput = {
      label: input.label.trim(),
      detail: typeof input.detail === 'string' && input.detail.trim() !== '' ? input.detail.trim() : null,
      severity: input.severity,
      blocksLoad: input.blocksLoad === true,
      blocksDelete: input.blocksDelete === true,
      expiresAt: input.expiresAt ?? null,
    };

    return this.writes.run(characterId, async () => {
      try {
        const account = await this.repo.findAccount(characterId);
        if (!account) return fail('not_found');
        const others = await this.repo.countOtherActiveStatuses(characterId, owner, key);
        if (others >= STATUS_MAX_PER_CHARACTER) {
          return fail('limit_reached', `a character can have at most ${STATUS_MAX_PER_CHARACTER} statuses`);
        }
        const status = await this.repo.upsertStatus(characterId, owner, key, clean);
        if (!status) return fail('db_error', 'status vanished after write');
        this.emitChanged(characterId, owner, key, status);
        this.audit.record({ characterId, account, action: 'status_set', actor, details: { owner, key, status } });
        return ok(status);
      } catch (e) {
        return dbError(e);
      }
    });
  }

  /** ST-E-2 / ST-E-4. Idempotent; only broadcasts when something was actually removed. */
  async clear(owner: string, characterId: string, key: string, actor: Actor = { resource: owner, src: null }): Promise<Result<null>> {
    if (typeof characterId !== 'string') return fail('invalid', 'characterId must be a string');
    const err = validateStatusOwner(owner) ?? validateStatusKey(key);
    if (err) return fail('invalid', err);

    return this.writes.run(characterId, async () => {
      try {
        if (await this.repo.deleteStatus(characterId, owner, key)) {
          this.emitChanged(characterId, owner, key, null);
          // An admin may clear a soft-deleted character's leftovers, so fall back to its account.
          const account = (await this.repo.findAccount(characterId)) ?? (await this.repo.findDeletedAccount(characterId)) ?? '';
          this.audit.record({ characterId, account, action: 'status_cleared', actor, details: { owner, key, admin: actor.resource !== owner } });
        }
        return ok(null);
      } catch (e) {
        return dbError(e);
      }
    });
  }

  /** ST-E-3. Result-returning (Q12), so "none" and "DB down" stay distinguishable. */
  async list(characterId: string): Promise<Result<CharacterStatus[]>> {
    if (typeof characterId !== 'string') return fail('invalid', 'characterId must be a string');
    try {
      if (!(await this.repo.exists(characterId))) return fail('not_found');
      return ok(await this.repo.findStatuses(characterId));
    } catch (e) {
      return dbError(e);
    }
  }
}
