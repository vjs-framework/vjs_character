/**
 * Internal server⇄client protocol for vjs_character. NOT part of the public contract —
 * other modules must use the exports, CharacterEvents, and the state bag instead.
 */
import type { ActiveCharacterState, CharacterModel, UnloadReason, Vec4 } from './api';

export const InternalEvents = {
  /** server → client: put this character in the world. */
  spawn: 'vjs:character:client:spawn',
  /** server → client: re-apply model/appearance/clothing on the live ped. */
  applyModel: 'vjs:character:client:applyModel',
  /** server → client: session state changed (client re-broadcasts locally). */
  sessionLoaded: 'vjs:character:client:sessionLoaded',
  sessionUnloaded: 'vjs:character:client:sessionUnloaded',
  /** server → client: the spawn for `requestId` timed out; put the ped in the unloaded state. */
  spawnAborted: 'vjs:character:client:spawnAborted',
  /** client → server: spawn finished (or failed). The only client-triggerable event. */
  spawned: 'vjs:character:server:spawned',
} as const;

export interface SpawnRequest {
  requestId: string;
  characterId: string;
  model: CharacterModel;
  position: Vec4;
}

export interface SpawnResponse {
  requestId: string;
  ok: boolean;
  error?: string;
}

export interface SpawnAborted {
  requestId: string;
}

export interface ApplyModelRequest {
  model: CharacterModel;
}

export interface SessionLoaded {
  character: ActiveCharacterState;
}

export interface SessionUnloaded {
  characterId: string;
  reason: UnloadReason;
}
