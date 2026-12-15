import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { PullRequestIntentionPlan, ThreadPullRequestKey } from "@t3tools/contracts";

import {
  PersistenceDecodeError,
  PersistenceSqlError,
  type PullRequestIntentionRepositoryError,
} from "./Errors.ts";

const PlanRow = Schema.Struct({
  plan: Schema.fromJsonString(PullRequestIntentionPlan),
});

export class PullRequestIntentionRepository extends Context.Service<
  PullRequestIntentionRepository,
  {
    readonly get: (
      key: ThreadPullRequestKey,
    ) => Effect.Effect<
      Option.Option<PullRequestIntentionPlan>,
      PullRequestIntentionRepositoryError
    >;
    readonly put: (
      key: ThreadPullRequestKey,
      plan: PullRequestIntentionPlan,
    ) => Effect.Effect<void, PullRequestIntentionRepositoryError>;
  }
>()("t3/persistence/PullRequestIntentions/PullRequestIntentionRepository") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const findPlan = SqlSchema.findOneOption({
    Request: ThreadPullRequestKey,
    Result: PlanRow,
    execute: ({ host, repository, number }) =>
      sql`
        SELECT plan_json AS "plan"
        FROM pull_request_intentions
        WHERE host = ${host} AND repository = ${repository} AND number = ${number}
      `,
  });
  const encodePlan = Schema.encodeEffect(Schema.fromJsonString(PullRequestIntentionPlan));

  return PullRequestIntentionRepository.of({
    get: Effect.fn("PullRequestIntentionRepository.get")(function (key) {
      return findPlan(key).pipe(
        NodeSqliteClient.readOnly,
        Effect.map(Option.map((row) => row.plan)),
        Effect.mapError((cause) =>
          Schema.isSchemaError(cause)
            ? PersistenceDecodeError.fromSchemaError("PullRequestIntentionPlan", cause)
            : new PersistenceSqlError({ operation: "getPullRequestIntentionPlan", cause }),
        ),
      );
    }),
    put: Effect.fn("PullRequestIntentionRepository.put")(function (key, plan) {
      return encodePlan(plan).pipe(
        Effect.mapError((cause) =>
          PersistenceDecodeError.fromSchemaError("PullRequestIntentionPlan", cause),
        ),
        Effect.flatMap((planJson) =>
          sql`
            INSERT INTO pull_request_intentions (host, repository, number, plan_json)
            VALUES (${key.host}, ${key.repository}, ${key.number}, ${planJson})
            ON CONFLICT (host, repository, number) DO UPDATE SET plan_json = excluded.plan_json
          `.pipe(
            Effect.mapError(
              (cause) =>
                new PersistenceSqlError({ operation: "putPullRequestIntentionPlan", cause }),
            ),
          ),
        ),
        Effect.asVoid,
      );
    }),
  });
});

export const layer = Layer.effect(PullRequestIntentionRepository, make);
