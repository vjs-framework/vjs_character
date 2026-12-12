/**
 * SQL only. Maps `vjs_characters` rows ⇄ plain `Character` objects. No business rules here.
 * Timestamps are written with UTC_TIMESTAMP() and read back formatted as ISO-8601 so we never
 * depend on oxmysql's date type casting or the DB session time zone.
 */
import { oxmysql } from '@overextended/oxmysql';
import type { AuditRecord } from './audit';
import type {
  AdminCharacterSummary,
  AuditAction,
  AuditEntry,
  Character,
  CharacterIdentity,
  CharacterMetadata,
  CharacterModel,
  CharacterStatus,
  CharacterStatusInput,
  CharacterSummary,
  Vec4,
} from '../shared/api';

const TABLE = 'vjs_characters';
const STATUS_TABLE = 'vjs_character_statuses';
const AUDIT_TABLE = 'vjs_character_audit';

interface AuditRow {
  id: number | string;
  character_id: string;
  account: string;
  action: string;
  actor_resource: string;
  actor_src: number | string | null;
  details: unknown;
  created_at: string;
}
const ISO = `'%Y-%m-%dT%H:%i:%sZ'`;

const SELECT_COLUMNS = `
  id, account, first_name, last_name,
  DATE_FORMAT(date_of_birth, '%Y-%m-%d') AS date_of_birth,
  gender, model, appearance, clothing, metadata, position,
  DATE_FORMAT(created_at, ${ISO}) AS created_at,
  DATE_FORMAT(updated_at, ${ISO}) AS updated_at,
  DATE_FORMAT(last_played_at, ${ISO}) AS last_played_at`;

const SUMMARY_COLUMNS = `
  id, first_name, last_name,
  DATE_FORMAT(date_of_birth, '%Y-%m-%d') AS date_of_birth,
  gender, model,
  DATE_FORMAT(last_played_at, ${ISO}) AS last_played_at`;

const SUMMARY_WITH_MODEL_COLUMNS = `${SUMMARY_COLUMNS},
  appearance, clothing`;

interface CharacterRow {
  id: string;
  account: string;
  first_name: string;
  last_name: string;
  date_of_birth: string;
  gender: string;
  model: string;
  appearance: unknown;
  clothing: unknown;
  metadata: unknown;
  position: unknown;
  created_at: string;
  updated_at: string;
  last_played_at: string | null;
}

type SummaryRow = Pick<
  CharacterRow,
  'id' | 'first_name' | 'last_name' | 'date_of_birth' | 'gender' | 'model' | 'last_played_at'
> &
  Partial<Pick<CharacterRow, 'appearance' | 'clothing'>>;

const STATUS_COLUMNS = `
  character_id, owner, \`key\`, label, detail, severity, blocks_load, blocks_delete,
  DATE_FORMAT(expires_at, ${ISO}) AS expires_at,
  DATE_FORMAT(created_at, ${ISO}) AS created_at,
  DATE_FORMAT(updated_at, ${ISO}) AS updated_at`;

/** Expired statuses are absent everywhere (ST-D-4). */
const STATUS_ACTIVE = '(expires_at IS NULL OR expires_at > UTC_TIMESTAMP())';

/**
 * Most severe first, then most recently updated (the order the selector displays). Columns are
 * table-qualified on purpose: a bare `updated_at` would resolve to the second-precision
 * DATE_FORMAT alias in the SELECT list, not the millisecond column.
 */
const STATUS_ORDER = `FIELD(${STATUS_TABLE}.severity, 'danger', 'warning', 'info'), ${STATUS_TABLE}.updated_at DESC, ${STATUS_TABLE}.owner, ${STATUS_TABLE}.\`key\``;

interface StatusRow {
  character_id: string;
  owner: string;
  key: string;
  label: string;
  detail: string | null;
  severity: string;
  blocks_load: number | boolean;
  blocks_delete: number | boolean;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

function toStatus(row: StatusRow): CharacterStatus {
  return {
    owner: row.owner,
    key: row.key,
    label: row.label,
    detail: row.detail,
    severity: row.severity as CharacterStatus['severity'],
    blocksLoad: Boolean(Number(row.blocks_load)),
    blocksDelete: Boolean(Number(row.blocks_delete)),
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** ISO-8601 UTC → MySQL DATETIME literal (the column holds UTC, like UTC_TIMESTAMP()). */
const toSqlDateTime = (iso: string): string => iso.slice(0, 19).replace('T', ' ');

/** JSON columns may arrive as strings (MariaDB LONGTEXT) or already parsed. */
function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function toIdentity(row: SummaryRow): CharacterIdentity {
  return {
    firstName: row.first_name,
    lastName: row.last_name,
    dateOfBirth: row.date_of_birth,
    gender: row.gender as CharacterIdentity['gender'],
  };
}

function toModel(row: Pick<CharacterRow, 'model' | 'appearance' | 'clothing'>): CharacterModel {
  return {
    model: row.model,
    appearance: parseJson(row.appearance, null),
    clothing: parseJson(row.clothing, { components: [], props: [] }),
  };
}

function toCharacter(row: CharacterRow): Character {
  return {
    id: row.id,
    account: row.account,
    identity: toIdentity(row),
    model: toModel(row),
    metadata: parseJson<CharacterMetadata>(row.metadata, {}),
    position: parseJson<Vec4 | null>(row.position, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastPlayedAt: row.last_played_at,
  };
}

function toSummary(row: SummaryRow, includeModel: boolean, statuses: CharacterStatus[]): CharacterSummary {
  const summary: CharacterSummary = {
    id: row.id,
    identity: toIdentity(row),
    model: row.model,
    lastPlayedAt: row.last_played_at,
    statuses,
  };
  if (includeModel) summary.characterModel = toModel({ model: row.model, appearance: row.appearance, clothing: row.clothing });
  return summary;
}

export const repository = {
  async insert(c: {
    id: string;
    account: string;
    identity: CharacterIdentity;
    model: CharacterModel;
    metadata: CharacterMetadata;
  }): Promise<void> {
    await oxmysql.insert(
      `INSERT INTO ${TABLE}
        (id, account, first_name, last_name, date_of_birth, gender, model, appearance, clothing, metadata,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
      [
        c.id,
        c.account,
        c.identity.firstName,
        c.identity.lastName,
        c.identity.dateOfBirth,
        c.identity.gender,
        c.model.model,
        c.model.appearance === null ? null : JSON.stringify(c.model.appearance),
        JSON.stringify(c.model.clothing),
        JSON.stringify(c.metadata),
      ],
    );
  },

  async findById(id: string): Promise<Character | null> {
    const row = await oxmysql.single<CharacterRow | null>(
      `SELECT ${SELECT_COLUMNS} FROM ${TABLE} WHERE id = ? AND deleted_at IS NULL`,
      [id],
    );
    return row ? toCharacter(row) : null;
  },

  /**
   * Summaries with their statuses: one query for the characters (`includeModel` adds the
   * appearance and clothing columns) plus one for all their statuses, never one per character.
   */
  async listByAccount(account: string, includeModel = false): Promise<CharacterSummary[]> {
    const rows = await oxmysql.query<SummaryRow[] | null>(
      `SELECT ${includeModel ? SUMMARY_WITH_MODEL_COLUMNS : SUMMARY_COLUMNS} FROM ${TABLE}
       WHERE account = ? AND deleted_at IS NULL
       ORDER BY last_played_at IS NULL, last_played_at DESC, created_at ASC`,
      [account],
    );
    const list = rows ?? [];
    const statuses = await this.findStatusesFor(list.map((r) => r.id));
    return list.map((row) => toSummary(row, includeModel, statuses.get(row.id) ?? []));
  },

  async countByAccount(account: string): Promise<number> {
    const n = await oxmysql.scalar<number | null>(
      `SELECT COUNT(*) FROM ${TABLE} WHERE account = ? AND deleted_at IS NULL`,
      [account],
    );
    return Number(n ?? 0);
  },

  async updateIdentity(id: string, identity: CharacterIdentity): Promise<boolean> {
    const affected = await oxmysql.update(
      `UPDATE ${TABLE}
       SET first_name = ?, last_name = ?, date_of_birth = ?, gender = ?, updated_at = UTC_TIMESTAMP()
       WHERE id = ? AND deleted_at IS NULL`,
      [identity.firstName, identity.lastName, identity.dateOfBirth, identity.gender, id],
    );
    return (affected ?? 0) > 0;
  },

  async updateModel(id: string, model: CharacterModel): Promise<boolean> {
    const affected = await oxmysql.update(
      `UPDATE ${TABLE}
       SET model = ?, appearance = ?, clothing = ?, updated_at = UTC_TIMESTAMP()
       WHERE id = ? AND deleted_at IS NULL`,
      [
        model.model,
        model.appearance === null ? null : JSON.stringify(model.appearance),
        JSON.stringify(model.clothing),
        id,
      ],
    );
    return (affected ?? 0) > 0;
  },

  async updateMetadata(id: string, metadata: CharacterMetadata): Promise<boolean> {
    const affected = await oxmysql.update(
      `UPDATE ${TABLE} SET metadata = ?, updated_at = UTC_TIMESTAMP() WHERE id = ? AND deleted_at IS NULL`,
      [JSON.stringify(metadata), id],
    );
    return (affected ?? 0) > 0;
  },

  /** Position writes don't bump updated_at — they're frequent and not a "user edit". */
  async updatePosition(id: string, position: Vec4): Promise<void> {
    await oxmysql.update(`UPDATE ${TABLE} SET position = ? WHERE id = ?`, [JSON.stringify(position), id]);
  },

  async touchLastPlayed(id: string): Promise<void> {
    await oxmysql.update(`UPDATE ${TABLE} SET last_played_at = UTC_TIMESTAMP() WHERE id = ?`, [id]);
  },

  /** Live (not soft-deleted) character exists. */
  async exists(id: string): Promise<boolean> {
    return (await this.findAccount(id)) !== null;
  },

  // ---------------------------------------------------------------- statuses

  /** Non-expired statuses of one character, in display order. */
  async findStatuses(characterId: string): Promise<CharacterStatus[]> {
    const rows = await oxmysql.query<StatusRow[] | null>(
      `SELECT ${STATUS_COLUMNS} FROM ${STATUS_TABLE} WHERE character_id = ? AND ${STATUS_ACTIVE} ORDER BY ${STATUS_ORDER}`,
      [characterId],
    );
    return (rows ?? []).map(toStatus);
  },

  /** Non-expired statuses of many characters in one query, grouped by character id. */
  async findStatusesFor(characterIds: string[]): Promise<Map<string, CharacterStatus[]>> {
    const byCharacter = new Map<string, CharacterStatus[]>();
    if (characterIds.length === 0) return byCharacter;
    const placeholders = characterIds.map(() => '?').join(', ');
    const rows = await oxmysql.query<StatusRow[] | null>(
      `SELECT ${STATUS_COLUMNS} FROM ${STATUS_TABLE}
       WHERE character_id IN (${placeholders}) AND ${STATUS_ACTIVE}
       ORDER BY ${STATUS_ORDER}`,
      characterIds,
    );
    for (const row of rows ?? []) {
      const list = byCharacter.get(row.character_id) ?? [];
      list.push(toStatus(row));
      byCharacter.set(row.character_id, list);
    }
    return byCharacter;
  },

  /** Non-expired statuses on a character other than `(owner, key)`, for the per-character cap. */
  async countOtherActiveStatuses(characterId: string, owner: string, key: string): Promise<number> {
    const n = await oxmysql.scalar<number | null>(
      `SELECT COUNT(*) FROM ${STATUS_TABLE}
       WHERE character_id = ? AND ${STATUS_ACTIVE} AND NOT (owner = ? AND \`key\` = ?)`,
      [characterId, owner, key],
    );
    return Number(n ?? 0);
  },

  /** Creates or replaces a status. `created_at` survives a replace. Input must be validated. */
  async upsertStatus(characterId: string, owner: string, key: string, input: CharacterStatusInput): Promise<CharacterStatus | null> {
    await oxmysql.insert(
      `INSERT INTO ${STATUS_TABLE}
        (character_id, owner, \`key\`, label, detail, severity, blocks_load, blocks_delete, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
       ON DUPLICATE KEY UPDATE
        label = VALUES(label), detail = VALUES(detail), severity = VALUES(severity),
        blocks_load = VALUES(blocks_load), blocks_delete = VALUES(blocks_delete),
        expires_at = VALUES(expires_at), updated_at = UTC_TIMESTAMP(3)`,
      [
        characterId,
        owner,
        key,
        input.label,
        input.detail ?? null,
        input.severity,
        input.blocksLoad ? 1 : 0,
        input.blocksDelete ? 1 : 0,
        input.expiresAt ? toSqlDateTime(input.expiresAt) : null,
      ],
    );
    const row = await oxmysql.single<StatusRow | null>(
      `SELECT ${STATUS_COLUMNS} FROM ${STATUS_TABLE} WHERE character_id = ? AND owner = ? AND \`key\` = ?`,
      [characterId, owner, key],
    );
    return row ? toStatus(row) : null;
  },

  /** Returns whether a row (possibly an expired one) was removed. */
  async deleteStatus(characterId: string, owner: string, key: string): Promise<boolean> {
    const affected = await oxmysql.update(
      `DELETE FROM ${STATUS_TABLE} WHERE character_id = ? AND owner = ? AND \`key\` = ?`,
      [characterId, owner, key],
    );
    return (affected ?? 0) > 0;
  },

  /** Lazy cleanup of expired rows (ST-D-4). Returns how many were removed. */
  async purgeExpiredStatuses(): Promise<number> {
    const affected = await oxmysql.update(`DELETE FROM ${STATUS_TABLE} WHERE expires_at IS NOT NULL AND expires_at <= UTC_TIMESTAMP()`);
    return affected ?? 0;
  },

  /** Account of a live (not soft-deleted) character, or null. */
  async findAccount(id: string): Promise<string | null> {
    const account = await oxmysql.scalar<string | null>(`SELECT account FROM ${TABLE} WHERE id = ? AND deleted_at IS NULL`, [id]);
    return account ?? null;
  },

  // ---------------------------------------------------------------- restore / purge (DATA-P-5, DATA-P-6)

  /** Account of a soft-deleted (not purged) character, or null. */
  async findDeletedAccount(id: string): Promise<string | null> {
    const account = await oxmysql.scalar<string | null>(`SELECT account FROM ${TABLE} WHERE id = ? AND deleted_at IS NOT NULL`, [id]);
    return account ?? null;
  },

  async restore(id: string): Promise<boolean> {
    const affected = await oxmysql.update(
      `UPDATE ${TABLE} SET deleted_at = NULL, updated_at = UTC_TIMESTAMP() WHERE id = ? AND deleted_at IS NOT NULL`,
      [id],
    );
    return (affected ?? 0) > 0;
  },

  /** A live character as a summary with statuses (one query each). */
  async findSummary(id: string): Promise<CharacterSummary | null> {
    const row = await oxmysql.single<SummaryRow | null>(`SELECT ${SUMMARY_COLUMNS} FROM ${TABLE} WHERE id = ? AND deleted_at IS NULL`, [id]);
    return row ? toSummary(row, false, await this.findStatuses(id)) : null;
  },

  /** Up to `batch` characters soft-deleted at least `days` days ago. */
  async listPurgeable(days: number, batch: number): Promise<{ id: string; account: string; deleted_at: string }[]> {
    const rows = await oxmysql.query<{ id: string; account: string; deleted_at: string }[] | null>(
      `SELECT id, account, DATE_FORMAT(deleted_at, ${ISO}) AS deleted_at FROM ${TABLE}
       WHERE deleted_at IS NOT NULL AND deleted_at <= UTC_TIMESTAMP() - INTERVAL ? DAY
       ORDER BY ${TABLE}.deleted_at LIMIT ${Math.trunc(batch)}`,
      [days],
    );
    return rows ?? [];
  },

  /** Hard delete of soft-deleted rows only. Statuses go with them (FK cascade); audit rows stay. */
  async hardDelete(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const affected = await oxmysql.update(
      `DELETE FROM ${TABLE} WHERE id IN (${ids.map(() => '?').join(', ')}) AND deleted_at IS NOT NULL`,
      ids,
    );
    return affected ?? 0;
  },

  // ---------------------------------------------------------------- admin search (ADM-1)

  async search(options: { query: string | null; account: string | null; includeDeleted: boolean; limit: number }): Promise<AdminCharacterSummary[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (!options.includeDeleted) where.push('deleted_at IS NULL');
    if (options.account !== null) {
      where.push('account = ?');
      params.push(options.account);
    }
    if (options.query !== null) {
      // Prefix match; escape LIKE wildcards in the user's text. The column collation is case-insensitive.
      const prefix = options.query.replace(/[\\%_]/g, (c) => `\\${c}`) + '%';
      where.push(`(id = ? OR first_name LIKE ? OR last_name LIKE ? OR CONCAT(first_name, ' ', last_name) LIKE ?)`);
      params.push(options.query, prefix, prefix, prefix);
    }
    // `limit` is a validated integer, inlined because LIMIT placeholders misbehave with prepared statements.
    const rows = await oxmysql.query<(SummaryRow & { account: string; created_at: string; deleted_at: string | null })[] | null>(
      `SELECT ${SUMMARY_COLUMNS}, account,
         DATE_FORMAT(created_at, ${ISO}) AS created_at,
         DATE_FORMAT(deleted_at, ${ISO}) AS deleted_at
       FROM ${TABLE}
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY ${TABLE}.last_name, ${TABLE}.first_name, ${TABLE}.id
       LIMIT ${Math.trunc(options.limit)}`,
      params,
    );
    const list = rows ?? [];
    // Statuses of soft-deleted characters stay invisible (ST-D-6).
    const statuses = await this.findStatusesFor(list.filter((r) => r.deleted_at === null).map((r) => r.id));
    return list.map((row) => ({
      ...toSummary(row, false, row.deleted_at === null ? statuses.get(row.id) ?? [] : []),
      account: row.account,
      createdAt: row.created_at,
      deletedAt: row.deleted_at,
    }));
  },

  // ---------------------------------------------------------------- audit (§12)

  async insertAudit(entry: AuditRecord): Promise<void> {
    await oxmysql.insert(
      `INSERT INTO ${AUDIT_TABLE} (character_id, account, action, actor_resource, actor_src, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
      [
        entry.characterId,
        entry.account,
        entry.action,
        entry.actor.resource,
        entry.actor.src,
        entry.details === undefined ? null : JSON.stringify(entry.details),
      ],
    );
  },

  /** Newest first. `limit` is a validated integer. */
  async findAudit(characterId: string, limit: number): Promise<AuditEntry[]> {
    const rows = await oxmysql.query<AuditRow[] | null>(
      `SELECT id, character_id, account, action, actor_resource, actor_src, details,
         DATE_FORMAT(created_at, ${ISO}) AS created_at
       FROM ${AUDIT_TABLE} WHERE character_id = ? ORDER BY ${AUDIT_TABLE}.id DESC LIMIT ${Math.trunc(limit)}`,
      [characterId],
    );
    return (rows ?? []).map((r) => ({
      id: Number(r.id),
      characterId: r.character_id,
      account: r.account,
      action: r.action as AuditAction,
      actorResource: r.actor_resource,
      actorSrc: r.actor_src === null ? null : Number(r.actor_src),
      details: parseJson<unknown>(r.details, null),
      createdAt: r.created_at,
    }));
  },

  async softDelete(id: string): Promise<boolean> {
    const affected = await oxmysql.update(
      `UPDATE ${TABLE} SET deleted_at = UTC_TIMESTAMP() WHERE id = ? AND deleted_at IS NULL`,
      [id],
    );
    return (affected ?? 0) > 0;
  },
};

export type Repository = typeof repository;
