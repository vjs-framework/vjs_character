import {
  CHARACTER_STATE_KEY,
  CharacterEvents,
  type ClientCharacterLoadedPayload,
  type ClientCharacterUnloadedPayload,
  type VjsCharacterClientExports,
} from '../shared/api';
import {
  InternalEvents,
  type ApplyModelRequest,
  type SessionLoaded,
  type SessionUnloaded,
  type SpawnAborted,
  type SpawnRequest,
  type SpawnResponse,
} from '../shared/internal';
import { validateCharacterModel } from '../shared/validation';
import { applyCharacterModel, disableAutoSpawn, dressPed, readCharacterModel, setUnloadedState, spawnCharacter } from './spawn';

// ---------------------------------------------------------------- server → client

/** The spawn in progress, and the last one that finished, so a late `spawnAborted` can find its spawn. */
let currentSpawn: { requestId: string; aborted: boolean } | null = null;
let lastFinishedSpawn: string | null = null;

onNet(InternalEvents.spawn, async (request: SpawnRequest) => {
  const spawn = { requestId: request.requestId, aborted: false };
  currentSpawn = spawn;
  const result = await spawnCharacter(request.model, request.position);
  if (currentSpawn === spawn) currentSpawn = null;
  lastFinishedSpawn = request.requestId;
  // The server gave up on this spawn while it ran (FR-S-6): no session will exist for it.
  if (spawn.aborted) setUnloadedState(true);
  const response: SpawnResponse = { requestId: request.requestId, ...result };
  emitNet(InternalEvents.spawned, response);
});

onNet(InternalEvents.spawnAborted, ({ requestId }: SpawnAborted) => {
  if (currentSpawn?.requestId === requestId) currentSpawn.aborted = true; // still running: handled when it ends
  else if (lastFinishedSpawn === requestId) setUnloadedState(true); // finished just before the abort arrived
});

onNet(InternalEvents.applyModel, (request: ApplyModelRequest) => {
  void applyCharacterModel(request.model);
});

// Re-broadcast locally so other client modules can use plain `on(CharacterEvents.clientLoaded)`.
onNet(InternalEvents.sessionLoaded, (payload: SessionLoaded) => {
  const local: ClientCharacterLoadedPayload = { character: payload.character };
  emit(CharacterEvents.clientLoaded, local);
});

onNet(InternalEvents.sessionUnloaded, (payload: SessionUnloaded) => {
  setUnloadedState(true); // FR-U-4: no live ped without a session
  const local: ClientCharacterUnloadedPayload = { characterId: payload.characterId, reason: payload.reason };
  emit(CharacterEvents.clientUnloaded, local);
});

// ---------------------------------------------------------------- exports

const api: VjsCharacterClientExports = {
  applyCharacterModel: async (model) => {
    const err = validateCharacterModel(model);
    if (err) {
      console.warn(`[vjs_character] applyCharacterModel rejected: ${err}`);
      return false;
    }
    return applyCharacterModel(model);
  },
  applyCharacterModelToPed: (ped, model) => {
    const err = validateCharacterModel(model) ?? dressPed(Number(ped), model);
    if (err) {
      console.warn(`[vjs_character] applyCharacterModelToPed rejected: ${err}`);
      return false;
    }
    return true;
  },
  readCharacterModel: () => readCharacterModel(),
  // The replicated state bag is the source of truth, so this survives a resource restart.
  isLoaded: () => !!LocalPlayer.state[CHARACTER_STATE_KEY],
};

// `globalThis.exports`, never bare `exports`: esbuild treats a file with a bare `exports` as
// CommonJS and wraps it, shadowing FiveM's global (see docs/module-interop.md §5).
for (const [name, fn] of Object.entries(api)) globalThis.exports(name, fn);

// ---------------------------------------------------------------- startup

disableAutoSpawn();
