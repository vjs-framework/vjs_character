/**
 * Pure helpers for versioned migrations (DATA-P-2): parsing files and deciding what to run.
 * No natives and no I/O, so this can be tested in plain Node and later moved to vjs_lib.
 */

/** `NNN_<name>.sql`, e.g. `001_init.sql`. */
const FILE_PATTERN = /^(\d{3})_([a-z0-9_]{1,96})\.sql$/;

export interface MigrationFile {
  version: number;
  name: string;
  file: string;
  sql: string;
}

export interface AppliedMigration {
  version: number;
  name: string;
}

export interface MigrationPlan {
  /** Unapplied migrations, ascending by version. */
  pending: MigrationFile[];
  /** Non-fatal inconsistencies worth logging. */
  warnings: string[];
}

/**
 * Validates and sorts migration files. Throws on anything that would make the order ambiguous:
 * a `.sql` file that doesn't match the naming pattern, or two files with the same version.
 */
export function parseMigrationFiles(files: { file: string; sql: string }[]): MigrationFile[] {
  const byVersion = new Map<number, MigrationFile>();
  for (const { file, sql } of files) {
    if (!file.endsWith('.sql')) continue;
    const m = FILE_PATTERN.exec(file);
    if (!m) throw new Error(`migration file "${file}" must be named NNN_<name>.sql (lowercase, digits, underscores)`);
    const version = Number(m[1]);
    if (version === 0) throw new Error(`migration file "${file}": versions start at 001`);
    const existing = byVersion.get(version);
    if (existing) throw new Error(`migration files "${existing.file}" and "${file}" share version ${m[1]}`);
    byVersion.set(version, { version, name: m[2], file, sql });
  }
  return [...byVersion.values()].sort((a, b) => a.version - b.version);
}

/** Decides which migrations to run, given what the database says was already applied. */
export function planMigrations(files: MigrationFile[], applied: AppliedMigration[]): MigrationPlan {
  const warnings: string[] = [];
  const appliedByVersion = new Map(applied.map((a) => [a.version, a]));
  const fileVersions = new Set(files.map((f) => f.version));
  const maxApplied = applied.reduce((max, a) => Math.max(max, a.version), 0);

  for (const a of applied) {
    if (!fileVersions.has(a.version)) {
      warnings.push(`version ${a.version} (${a.name}) is recorded as applied but has no file; is the code older than the database?`);
    }
  }

  const pending: MigrationFile[] = [];
  for (const f of files) {
    const a = appliedByVersion.get(f.version);
    if (a) {
      if (a.name !== f.name) warnings.push(`version ${f.version} was applied as "${a.name}" but the file is now "${f.file}"`);
      continue;
    }
    if (f.version < maxApplied) {
      warnings.push(`${f.file} is older than the latest applied version (${maxApplied}); applying it out of order`);
    }
    pending.push(f);
  }
  return { pending, warnings };
}

/**
 * Splits a migration file into statements. A statement ends with `;` at the end of a line,
 * so a `;` followed by a newline must not appear inside a string literal. Chunks that
 * contain only comments or whitespace are dropped.
 */
export function splitStatements(sql: string): string[] {
  return sql
    .split(/;[ \t]*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => stripComments(s) !== '');
}

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '').trim();
}
