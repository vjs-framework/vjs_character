/**
 * Versioned SQL migrations (DATA-P-2). Generic on purpose, so it can move to vjs_lib.
 *
 * - Files are named `sql/NNN_<name>.sql` and applied in ascending version order, each exactly
 *   once per module. Applied versions are recorded in the shared `vjs_migrations` table.
 * - Each migration runs in one transaction together with its tracking row. MySQL commits DDL
 *   implicitly, though, so a migration that fails half-way through its DDL can leave partial
 *   changes behind. It will be retried on the next start, so write DDL idempotently
 *   (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS` on MariaDB).
 * - Never edit a migration once it has been released: add a new one.
 * - Assumes a single server per database (there's no cross-server lock).
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { oxmysql } from '@overextended/oxmysql';
import { parseMigrationFiles, planMigrations, splitStatements, type AppliedMigration } from './migration-plan';

const TRACKING_TABLE = `CREATE TABLE IF NOT EXISTS \`vjs_migrations\` (
  \`module\`     VARCHAR(64)  NOT NULL,
  \`version\`    INT UNSIGNED NOT NULL,
  \`name\`       VARCHAR(100) NOT NULL,
  \`applied_at\` DATETIME     NOT NULL,
  PRIMARY KEY (\`module\`, \`version\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

/**
 * Applies all pending migrations from `dir` for `module`. Throws on the first failure, leaving
 * later migrations unapplied. The caller must then not finish starting up.
 *
 * `module` is a fixed name (not the resource name), so renaming the resource folder doesn't
 * re-run its migrations.
 */
export async function runMigrations(module: string, dir: string): Promise<void> {
  const tag = `[${module}] migrations:`;
  const files = parseMigrationFiles(
    readdirSync(dir).map((file) => ({ file, sql: readFileSync(join(dir, file), 'utf8') })),
  );
  if (files.length === 0) throw new Error(`${tag} no migration files in ${dir}`);

  await oxmysql.query(TRACKING_TABLE);
  const rows = await oxmysql.query<AppliedMigration[] | null>(
    'SELECT version, name FROM vjs_migrations WHERE module = ?',
    [module],
  );
  const applied = (rows ?? []).map((r) => ({ version: Number(r.version), name: String(r.name) }));

  const { pending, warnings } = planMigrations(files, applied);
  for (const w of warnings) console.warn(`${tag} ${w}`);
  if (pending.length === 0) return;

  for (const migration of pending) {
    const statements = splitStatements(migration.sql);
    let failure: unknown = null;

    const committed = await oxmysql.startTransaction(async (query) => {
      try {
        for (const statement of statements) await query(statement);
        await query('INSERT INTO vjs_migrations (module, version, name, applied_at) VALUES (?, ?, ?, UTC_TIMESTAMP())', [
          module,
          migration.version,
          migration.name,
        ]);
        return true;
      } catch (e) {
        failure = e;
        return false; // rolls back
      }
    });

    if (!committed) {
      const reason = failure instanceof Error ? failure.message : String(failure ?? 'transaction failed');
      throw new Error(`${tag} ${migration.file} failed: ${reason}`);
    }
    console.log(`${tag} applied ${migration.file}`);
  }
}
