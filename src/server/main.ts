import { join } from 'path';
import { oxmysql } from '@overextended/oxmysql';
import {
  CHARACTER_GLOBAL_STATE_KEY,
  type CharacterGlobalState,
  type Result,
  type VjsCharacterServerExports,
} from '../shared/api';
import { InternalEvents } from '../shared/internal';
import { AccountResolver } from './account';
import { AuditLog, type Actor } from './audit';
import { loadConfig } from './config';
import { registerDevCommands } from './dev';
import { runMigrations } from './migrations';
import { repository } from './repository';
import { CharacterService } from './service';
import { Sessions } from './session';
import { StatusService } from './status';
import { fail, KeyedQueue } from './util';

const RESOURCE = GetCurrentResourceName();

const config = loadConfig();
const accounts = new AccountResolver(config.identifier);
const writes = new KeyedQueue(); // per-character write order, shared by sessions, characters and statuses
const sessions = new Sessions(repository, config, accounts, writes);
const audit = new AuditLog(repository);
const service = new CharacterService(repository, config, accounts, sessions, writes, audit);
const statuses = new StatusService(repository, writes, audit);

/**
 * The resource calling an export (ST-E-1). Must be read synchronously inside the export handler,
 * before any await. Falls back to ourselves for internal calls (e.g. dev commands).
 */
const caller = (): string => GetInvokingResource() || RESOURCE;

/** The audit actor for an export call (AUD-2). Same rule as `caller`: read it before any await. */
const actorOf = (src: number | null = null): Actor => ({ resource: caller(), src });

/** For exports that need the caller: capture it synchronously, then apply the readiness guard. */
function withActor<A extends unknown[], T>(
  fn: (actor: Actor, ...args: A) => Promise<Result<T>>,
  srcOf?: (...args: A) => number,
): (...args: A) => Promise<Result<T>> {
  return (...args) => {
    const actor = actorOf(srcOf ? srcOf(...args) : null);
    return guarded((...inner: A) => fn(actor, ...inner))(...args);
  };
}

// ---------------------------------------------------------------- readiness (INT-EX-4)
// GlobalState survives resource restarts, so a stale `true` from a previous run must be cleared
// before anything else, and again on stop.

let ready = false;

function setReady(value: boolean): void {
  ready = value;
  const state: CharacterGlobalState = { ready: value };
  GlobalState.set(CHARACTER_GLOBAL_STATE_KEY, state, true);
}

setReady(false);

const isReady = (): boolean => ready;

/** Wraps a Result-returning async export so it fails with `not_ready` until startup completes. */
function guarded<A extends unknown[], T>(fn: (...args: A) => Promise<Result<T>>): (...args: A) => Promise<Result<T>> {
  return (...args) => (ready ? fn(...args) : Promise.resolve(fail<T>('not_ready', 'vjs_character is still starting')));
}

// ---------------------------------------------------------------- exports
// Registered at top level so they exist as soon as the resource starts. Server ids may arrive
// as strings from other runtimes, so they're normalised with Number(). Async exports are guarded
// by readiness. Sync memory reads aren't: before startup they simply find nothing.

const api: VjsCharacterServerExports = {
  // Lua callers may pass `nil` for options, which arrives as null.
  createCharacter: withActor(
    (actor, src: number, input, options) => service.create(Number(src), input, options ?? {}, actor),
    (src) => Number(src),
  ),
  // Deprecated non-Result reads (Q12): before startup they report "nothing", like a DB error.
  getCharacter: (id) => (ready ? service.get(id) : Promise.resolve(null)),
  findCharacter: guarded((id) => service.find(id)),
  listCharacters: guarded((src, options) => service.listForPlayer(Number(src), options ?? {})),
  listCharactersByAccount: (account) => (ready ? service.listForAccount(account) : Promise.resolve([])),
  findCharactersByAccount: guarded((account, options) => service.findForAccount(account, options ?? {})),
  updateIdentity: withActor((actor, id: string, patch) => service.updateIdentity(id, patch, actor)),
  updateModel: withActor((actor, id: string, patch) => service.updateModel(id, patch, actor)),
  deleteCharacter: withActor((actor, id: string, options) => service.delete(id, options ?? {}, actor)),
  restoreCharacter: withActor((actor, id: string, options) => service.restore(id, options ?? {}, actor)),

  loadCharacter: guarded((src, id, options) => sessions.load(Number(src), id, options ?? {})),
  unloadCharacter: guarded((src) => sessions.unload(Number(src), 'unload')),

  getActiveCharacter: (src) => sessions.getActive(Number(src)),
  getActiveCharacterId: (src) => sessions.getActive(Number(src))?.id ?? null,
  getPlayerByCharacterId: (id) => sessions.getPlayerByCharacterId(id),
  getAccount: (src) => accounts.get(Number(src)),

  // The owner is the calling resource, captured before `guarded` defers anything.
  setStatus: withActor((actor, characterId: string, key: string, input) => statuses.set(actor.resource, characterId, key, input, actor)),
  clearStatus: withActor((actor, characterId: string, key: string) => statuses.clear(actor.resource, characterId, key, actor)),
  getStatuses: guarded((characterId) => statuses.list(characterId)),
  adminClearStatus: withActor((actor, characterId: string, owner: string, key: string) => statuses.clear(owner, characterId, key, actor)),

  searchCharacters: guarded((options) => service.search(options ?? {})),
  getAuditLog: guarded((characterId, options) => service.auditLog(characterId, options ?? {})),

  getMetadata: (src, key) => service.getMetadata(Number(src), key),
  setMetadata: guarded((src, key, value) => service.setMetadata(Number(src), key, value)),
  setMetadataById: guarded((characterId, key, value) => service.setMetadataById(characterId, key, value)),
};

// `globalThis.exports`, never bare `exports`: esbuild treats a file with a bare `exports` as
// CommonJS and wraps it, shadowing FiveM's global (see docs/module-interop.md §5).
for (const [name, fn] of Object.entries(api)) globalThis.exports(name, fn);

// ---------------------------------------------------------------- events

onNet(InternalEvents.spawned, (response: unknown) => {
  sessions.onSpawned(Number(source), response);
});

on('playerDropped', () => {
  void sessions.drop(Number(source));
});

on('onResourceStop', (resource: string) => {
  if (resource !== RESOURCE) return;
  setReady(false);
  if (purgeTimer) clearInterval(purgeTimer);
  sessions.stopPositionTracking();
  // Best effort: the queries are handed to oxmysql (a separate resource) synchronously,
  // so they usually complete even though our callbacks won't run.
  void sessions.savePositions();
});

// ---------------------------------------------------------------- purge (DATA-P-6)

const PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;
let purgeTimer: ReturnType<typeof setInterval> | null = null;

async function purgeDeleted(): Promise<void> {
  if (config.purgeDays <= 0) return;
  try {
    const n = await service.purgeDeleted(config.purgeDays);
    if (n > 0) console.log(`[vjs_character] purged ${n} character(s) deleted over ${config.purgeDays} day(s) ago`);
  } catch (e) {
    console.error('[vjs_character] purging deleted characters failed', e);
  }
}

// ---------------------------------------------------------------- startup

oxmysql.ready(() => {
  void (async () => {
    try {
      // Fixed module key (not RESOURCE), so renaming the resource folder doesn't re-run migrations.
      await runMigrations('vjs_character', join(GetResourcePath(RESOURCE), 'sql'));
    } catch (e) {
      // DATA-P-2: a failed migration stops startup. No rehydration, no position tracking, and
      // `ready` stays false, so dependants see `not_ready` instead of half-working calls.
      console.error('[vjs_character] startup aborted: database migration failed', e);
      return;
    }

    try {
      const purged = await repository.purgeExpiredStatuses();
      if (purged > 0) console.log(`[vjs_character] purged ${purged} expired status(es)`);
    } catch (e) {
      // Not fatal: expired statuses are ignored by every read anyway (ST-D-4).
      console.error('[vjs_character] purging expired statuses failed', e);
    }

    // DATA-P-6: purge long-deleted characters now and then every 24 h. Never fatal.
    void purgeDeleted();
    purgeTimer = setInterval(() => void purgeDeleted(), PURGE_INTERVAL_MS);

    // ST-L-5: rehydration never checks blocks; those characters are already in the world.
    await sessions.rehydrate();
    sessions.startPositionTracking();
    setReady(true);
    console.log(`[vjs_character] ready (identifier: ${config.identifier})`);
  })();
});

if (config.dev) registerDevCommands(service, sessions, statuses, isReady);
