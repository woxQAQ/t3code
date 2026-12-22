import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

type MigrationRow = { readonly id: number; readonly name: string };

const LEGACY_FORK_MIGRATIONS: ReadonlyArray<MigrationRow> = [
  { id: 136, name: "PullRequestIntentions" },
  { id: 137, name: "PullRequestFileAnnotations" },
  { id: 138, name: "DropPullRequestFileAnnotations" },
];

const FIRST_LEGACY_FORK_MIGRATION_ID = 136;

/**
 * Legacy v0.1.16 fork builds recorded fork-only migrations at ids 136..138 in
 * `effect_sql_migrations`, which collide with upstream v0.1.17 migrations 136+.
 * Detect that exact trailing prefix so startup can reconcile the history once
 * and let upstream 136+ run cleanly.
 */
function hasLegacyForkMigrations(history: ReadonlyArray<MigrationRow>): boolean {
  const trailing = history.filter((row) => row.id >= FIRST_LEGACY_FORK_MIGRATION_ID);
  if (trailing.length === 0 || trailing.length > LEGACY_FORK_MIGRATIONS.length) {
    return false;
  }
  return trailing.every((row, index) => {
    const expected = LEGACY_FORK_MIGRATIONS[index];
    return expected !== undefined && row.id === expected.id && row.name === expected.name;
  });
}

/** History after stripping legacy fork ids 136..138, unchanged when none are present. */
export function reconciledForkMigrationHistory(
  history: ReadonlyArray<MigrationRow>,
): ReadonlyArray<MigrationRow> {
  if (!hasLegacyForkMigrations(history)) return history;
  return history.filter((row) => row.id < FIRST_LEGACY_FORK_MIGRATION_ID);
}

/**
 * Removes legacy fork ids 136..138 from `effect_sql_migrations` and drops the
 * obsolete `pull_request_file_annotations` table while preserving existing
 * `pull_request_intentions` data.
 */
export const reconcileForkMigrations = Effect.fn("reconcileForkMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const tables = yield* sql`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
      `;
      if (tables.length === 0) return false;
      const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name
        FROM effect_sql_migrations
        WHERE migration_id >= ${FIRST_LEGACY_FORK_MIGRATION_ID}
        ORDER BY migration_id
      `;
      if (!hasLegacyForkMigrations(rows.map((row) => ({ id: row.migration_id, name: row.name })))) {
        return false;
      }
      yield* sql`DROP TABLE IF EXISTS pull_request_file_annotations`;
      yield* sql`
        DELETE FROM effect_sql_migrations
        WHERE (migration_id = 136 AND name = 'PullRequestIntentions')
           OR (migration_id = 137 AND name = 'PullRequestFileAnnotations')
           OR (migration_id = 138 AND name = 'DropPullRequestFileAnnotations')
      `;
      return true;
    }),
  );
});

/**
 * Ensures fork-owned tables exist outside upstream's numbered migration sequence
 * so future upstream releases never collide with fork schema additions.
 * Checks `sqlite_master` first so read-only (`PRAGMA query_only = ON`) checks
 * perform no writes once the table exists.
 */
export const ensureForkSchema = Effect.fn("ensureForkSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const existing = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pull_request_intentions'
  `;
  if (existing.length > 0) return;

  yield* sql`
    CREATE TABLE IF NOT EXISTS pull_request_intentions (
      host TEXT NOT NULL,
      repository TEXT NOT NULL,
      number INTEGER NOT NULL,
      plan_json TEXT NOT NULL,
      PRIMARY KEY (host, repository, number)
    ) WITHOUT ROWID
  `;
});
