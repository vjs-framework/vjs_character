/**
 * Pure validators shared by server and client. Each returns `null` when valid or a
 * human-readable error message. The server ALWAYS re-validates; client use is for UX only.
 */
import {
  CLOTHING_COMPONENT_IDS,
  FACE_FEATURE_COUNT,
  GENDERS,
  isFreemodeModel,
  HEAD_OVERLAY_COUNT,
  PROP_IDS,
  STATUS_DETAIL_MAX_LENGTH,
  STATUS_LABEL_MAX_LENGTH,
  STATUS_SEVERITIES,
  type CharacterStatusInput,
  type Appearance,
  type CharacterIdentity,
  type CharacterModel,
  type Clothing,
  type Vec4,
} from './api';

export const NAME_MAX_LENGTH = 50;
export const METADATA_MAX_BYTES = 64 * 1024;
const NAME_PATTERN = /^[\p{L}][\p{L} '\-]*$/u;
/** Two separators in a row (any mix of space, apostrophe, hyphen), checked after normalising. */
const REPEATED_SEPARATORS = /[ '\-]{2}/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

type Check = string | null;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

const isNum = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

const first = (...checks: Check[]): Check => checks.find((c) => c !== null) ?? null;

/**
 * The stored form of a name: trimmed, with every run of whitespace collapsed to one space
 * (DATA-ID-2). Capitalisation is kept as entered. Validation runs on this form.
 */
export function normaliseName(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

export function validateName(value: unknown, field: string): Check {
  if (typeof value !== 'string') return `${field} must be a string`;
  const name = normaliseName(value);
  if (name.length < 1 || name.length > NAME_MAX_LENGTH) return `${field} must be 1–${NAME_MAX_LENGTH} characters`;
  if (!NAME_PATTERN.test(name)) return `${field} may only contain letters, spaces, apostrophes and hyphens`;
  if (REPEATED_SEPARATORS.test(name)) return `${field} may not have two spaces, apostrophes or hyphens in a row`;
  return null;
}

export function validateDateOfBirth(value: unknown, today: Date = new Date()): Check {
  if (typeof value !== 'string') return 'dateOfBirth must be a string';
  const m = DATE_PATTERN.exec(value);
  if (!m) return 'dateOfBirth must be YYYY-MM-DD';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) {
    return 'dateOfBirth is not a real date';
  }
  if (y < 1900 || date.getTime() > today.getTime()) return 'dateOfBirth must be between 1900 and today';
  return null;
}

export function validateGender(value: unknown): Check {
  return (GENDERS as readonly unknown[]).includes(value) ? null : `gender must be one of ${GENDERS.join(', ')}`;
}

/** Validates a full identity, or only the provided fields when `partial` is true. */
export function validateIdentity(value: unknown, partial = false): Check {
  if (!isObject(value)) return 'identity must be an object';
  const has = (k: keyof CharacterIdentity) => !partial || value[k] !== undefined;
  return first(
    has('firstName') ? validateName(value.firstName, 'firstName') : null,
    has('lastName') ? validateName(value.lastName, 'lastName') : null,
    has('dateOfBirth') ? validateDateOfBirth(value.dateOfBirth) : null,
    has('gender') ? validateGender(value.gender) : null,
  );
}

export function validateAppearance(value: unknown): Check {
  if (value === null) return null;
  if (!isObject(value)) return 'appearance must be an object or null';
  const a = value as Partial<Appearance>;

  const hb = a.headBlend;
  if (!isObject(hb)) return 'appearance.headBlend is required';
  for (const k of ['shapeFirst', 'shapeSecond', 'skinFirst', 'skinSecond'] as const) {
    if (!isInt(hb[k], 0, 45)) return `appearance.headBlend.${k} must be an integer 0–45`;
  }
  for (const k of ['shapeMix', 'skinMix'] as const) {
    if (!isNum(hb[k], 0, 1)) return `appearance.headBlend.${k} must be 0–1`;
  }

  if (!Array.isArray(a.faceFeatures) || a.faceFeatures.length !== FACE_FEATURE_COUNT) {
    return `appearance.faceFeatures must have ${FACE_FEATURE_COUNT} entries`;
  }
  if (!a.faceFeatures.every((f) => isNum(f, -1, 1))) return 'appearance.faceFeatures values must be -1..1';

  if (!Array.isArray(a.headOverlays) || a.headOverlays.length !== HEAD_OVERLAY_COUNT) {
    return `appearance.headOverlays must have ${HEAD_OVERLAY_COUNT} entries`;
  }
  for (const [i, o] of a.headOverlays.entries()) {
    if (!isObject(o)) return `appearance.headOverlays[${i}] must be an object`;
    if (!isInt(o.index, 0, 255)) return `appearance.headOverlays[${i}].index must be 0–255`;
    if (!isNum(o.opacity, 0, 1)) return `appearance.headOverlays[${i}].opacity must be 0–1`;
    if (!isInt(o.color, 0, 255) || !isInt(o.secondColor, 0, 255)) {
      return `appearance.headOverlays[${i}] colors must be 0–255`;
    }
  }

  const h = a.hair;
  if (!isObject(h)) return 'appearance.hair is required';
  for (const k of ['style', 'texture', 'color', 'highlight'] as const) {
    if (!isInt(h[k], 0, 1023)) return `appearance.hair.${k} must be a non-negative integer`;
  }
  if (!isInt(a.eyeColor, 0, 63)) return 'appearance.eyeColor must be 0–63';
  return null;
}

export function validateClothing(value: unknown): Check {
  if (!isObject(value)) return 'clothing must be an object';
  const c = value as Partial<Clothing>;
  if (!Array.isArray(c.components) || !Array.isArray(c.props)) return 'clothing.components and clothing.props must be arrays';

  const seenComponents = new Set<number>();
  for (const [i, comp] of c.components.entries()) {
    if (!isObject(comp)) return `clothing.components[${i}] must be an object`;
    if (!(CLOTHING_COMPONENT_IDS as readonly unknown[]).includes(comp.component)) {
      return `clothing.components[${i}].component must be one of ${CLOTHING_COMPONENT_IDS.join(', ')}`;
    }
    if (seenComponents.has(comp.component as number)) return `clothing.components has duplicate component ${comp.component}`;
    seenComponents.add(comp.component as number);
    if (!isInt(comp.drawable, 0, 4095) || !isInt(comp.texture, 0, 255)) {
      return `clothing.components[${i}] drawable/texture out of range`;
    }
  }

  const seenProps = new Set<number>();
  for (const [i, prop] of c.props.entries()) {
    if (!isObject(prop)) return `clothing.props[${i}] must be an object`;
    if (!(PROP_IDS as readonly unknown[]).includes(prop.prop)) {
      return `clothing.props[${i}].prop must be one of ${PROP_IDS.join(', ')}`;
    }
    if (seenProps.has(prop.prop as number)) return `clothing.props has duplicate prop ${prop.prop}`;
    seenProps.add(prop.prop as number);
    if (!isInt(prop.drawable, -1, 4095) || !isInt(prop.texture, 0, 255)) {
      return `clothing.props[${i}] drawable/texture out of range`;
    }
  }
  return null;
}

export function validateModelName(value: unknown): Check {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(value)) {
    return 'model must be 1–64 characters of letters, digits and underscores';
  }
  return null;
}

/**
 * Appearance only applies to the freemode models (DATA-M-3). Run on a complete model: on create,
 * and on the merged result of a partial update.
 */
export function validateAppearanceForModel(model: Pick<CharacterModel, 'model' | 'appearance'>): Check {
  if (model.appearance !== null && !isFreemodeModel(model.model)) {
    return `appearance must be null for non-freemode model ${model.model}`;
  }
  return null;
}

/**
 * Validates a full model, or only the provided fields when `partial` is true. A partial
 * patch can't be checked against DATA-M-3 on its own: callers re-check the merged model
 * with `validateAppearanceForModel`.
 */
export function validateCharacterModel(value: unknown, partial = false): Check {
  if (!isObject(value)) return 'model must be an object';
  const has = (k: keyof CharacterModel) => !partial || value[k] !== undefined;
  return (
    first(
      has('model') ? validateModelName(value.model) : null,
      has('appearance') ? validateAppearance(value.appearance) : null,
      has('clothing') ? validateClothing(value.clothing) : null,
    ) ?? (partial ? null : validateAppearanceForModel(value as unknown as CharacterModel))
  );
}

/** Must be a plain object, JSON-serialisable, under METADATA_MAX_BYTES. */
export function validateMetadata(value: unknown): Check {
  if (!isObject(value)) return 'metadata must be a plain object';
  let json: string;
  try {
    json = JSON.stringify(value);
  } catch {
    return 'metadata must be JSON-serialisable';
  }
  if (utf8Length(json) > METADATA_MAX_BYTES) return `metadata must be under ${METADATA_MAX_BYTES} bytes`;
  return null;
}

export function validateVec4(value: unknown): Check {
  if (!isObject(value)) return 'position must be an object';
  const v = value as Partial<Vec4>;
  for (const k of ['x', 'y', 'z', 'heading'] as const) {
    if (!isNum(v[k], -100000, 100000)) return `position.${k} must be a finite number`;
  }
  return null;
}

const STATUS_KEY_PATTERN = /^[a-z0-9_:-]{1,64}$/;
const ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** ST-D-1: owner-chosen key. */
export function validateStatusKey(value: unknown): Check {
  return typeof value === 'string' && STATUS_KEY_PATTERN.test(value) ? null : 'key must match [a-z0-9_:-]{1,64}';
}

/** A resource name, as passed to `adminClearStatus`. */
export function validateStatusOwner(value: unknown): Check {
  return typeof value === 'string' && value.length >= 1 && value.length <= 64 ? null : 'owner must be a resource name (1–64 chars)';
}

/**
 * Strict ISO-8601 UTC timestamp (`YYYY-MM-DDTHH:MM:SS[.mmm]Z`) for a real calendar time.
 * Returns the time in ms, or null if invalid.
 */
export function parseIsoUtc(value: string): number | null {
  if (!ISO_UTC_PATTERN.test(value)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  // Reject rollovers such as 2026-02-30 by comparing the canonical form.
  return new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19) ? ms : null;
}

/** ST-D-2: validates what an owner passes to `setStatus`. */
export function validateStatusInput(value: unknown, now: number = Date.now()): Check {
  if (!isObject(value)) return 'status must be an object';
  const s = value as Partial<CharacterStatusInput>;
  if (typeof s.label !== 'string') return 'label must be a string';
  const label = s.label.trim();
  if (label.length < 1 || label.length > STATUS_LABEL_MAX_LENGTH) return `label must be 1–${STATUS_LABEL_MAX_LENGTH} characters`;
  if (s.detail !== undefined && s.detail !== null) {
    if (typeof s.detail !== 'string') return 'detail must be a string or null';
    if (s.detail.trim().length > STATUS_DETAIL_MAX_LENGTH) return `detail must be at most ${STATUS_DETAIL_MAX_LENGTH} characters`;
  }
  if (!(STATUS_SEVERITIES as readonly unknown[]).includes(s.severity)) return `severity must be one of ${STATUS_SEVERITIES.join(', ')}`;
  if (s.blocksLoad !== undefined && typeof s.blocksLoad !== 'boolean') return 'blocksLoad must be a boolean';
  if (s.blocksDelete !== undefined && typeof s.blocksDelete !== 'boolean') return 'blocksDelete must be a boolean';
  if (s.expiresAt !== undefined && s.expiresAt !== null) {
    if (typeof s.expiresAt !== 'string') return 'expiresAt must be an ISO-8601 UTC string or null';
    const at = parseIsoUtc(s.expiresAt);
    if (at === null) return 'expiresAt must be an ISO-8601 UTC timestamp (YYYY-MM-DDTHH:MM:SSZ)';
    if (at <= now) return 'expiresAt must be in the future';
  }
  return null;
}

function utf8Length(s: string): number {
  let bytes = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return bytes;
}
