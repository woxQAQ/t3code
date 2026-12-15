import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS pull_request_file_annotations (
      host TEXT NOT NULL,
      repository TEXT NOT NULL,
      number INTEGER NOT NULL,
      path TEXT NOT NULL,
      annotation_json TEXT NOT NULL,
      PRIMARY KEY (host, repository, number, path)
    ) WITHOUT ROWID
  `;
});
