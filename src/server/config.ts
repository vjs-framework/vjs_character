import type { Vec4 } from '../shared/api';

export const IDENTIFIER_TYPES = ['license', 'license2', 'discord', 'steam', 'fivem', 'xbl', 'live'] as const;
export type IdentifierType = (typeof IDENTIFIER_TYPES)[number];

export interface Config {
  identifier: IdentifierType;
  /**
   * @deprecated Fallback limit when `createCharacter` gets no `{ limit }`. Selectors own the limit
   * now (vjs_multicharacter slots). Will be removed in a later release.
   */
  maxPerAccount: number;
  /** `null` = any model allowed (`*`). */
  allowedModels: Set<string> | null;
  defaultSpawn: Vec4;
  positionIntervalMs: number;
  /** Hard-delete characters this many days after a soft delete (DATA-P-6). 0 = never. */
  purgeDays: number;
  spawnTimeoutMs: number;
  dev: boolean;
}

const FALLBACK_SPAWN: Vec4 = { x: -1037.7, y: -2737.8, z: 20.2, heading: 330.0 };

function parseSpawn(raw: string): Vec4 {
  const parts = raw.split(',').map((p) => Number(p.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    console.warn(`[vjs_character] invalid vjs_character_default_spawn "${raw}", using fallback`);
    return FALLBACK_SPAWN;
  }
  const [x, y, z, heading] = parts;
  return { x, y, z, heading };
}

/** Reads convars once at start. Changing them requires a resource restart. */
export function loadConfig(): Config {
  const identifier = GetConvar('vjs_character_identifier', 'license').trim().toLowerCase();
  if (!(IDENTIFIER_TYPES as readonly string[]).includes(identifier)) {
    throw new Error(`[vjs_character] vjs_character_identifier must be one of ${IDENTIFIER_TYPES.join(', ')}`);
  }

  const models = GetConvar('vjs_character_allowed_models', 'mp_m_freemode_01,mp_f_freemode_01').trim();

  if (GetConvar('vjs_character_max_per_account', '') !== '') {
    console.warn(
      '[vjs_character] vjs_character_max_per_account is deprecated: the character limit belongs to the selector ' +
        '(e.g. vjs_multicharacter_slots), which passes it to createCharacter. It only applies when no limit is passed.',
    );
  }

  return {
    identifier: identifier as IdentifierType,
    maxPerAccount: Math.max(1, GetConvarInt('vjs_character_max_per_account', 5)),
    allowedModels:
      models === '*' ? null : new Set(models.split(',').map((m) => m.trim().toLowerCase()).filter(Boolean)),
    defaultSpawn: parseSpawn(GetConvar('vjs_character_default_spawn', '-1037.7,-2737.8,20.2,330.0')),
    positionIntervalMs: Math.max(5, GetConvarInt('vjs_character_position_interval', 30)) * 1000, // Q16: was 60
    purgeDays: Math.max(0, GetConvarInt('vjs_character_purge_days', 0)),
    spawnTimeoutMs: 30_000,
    dev: GetConvar('vjs_character_dev', 'false') === 'true',
  };
}
