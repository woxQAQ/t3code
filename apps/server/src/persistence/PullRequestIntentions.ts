import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import {
  PullRequestFileAnnotationSet,
  PullRequestIntentionPlan,
  ThreadPullRequestKey,
} from "@t3tools/contracts";

import {
  PersistenceDecodeError,
  PersistenceSqlError,
  type PullRequestIntentionRepositoryError,
} from "./Errors.ts";

const PlanRow = Schema.Struct({
  plan: Schema.fromJsonString(PullRequestIntentionPlan),
});

const FileAnnotationRow = Schema.Struct({
  annotation: Schema.fromJsonString(PullRequestFileAnnotationSet),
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
    readonly listFileAnnotations: (
      key: ThreadPullRequestKey,
    ) => Effect.Effect<
      ReadonlyArray<PullRequestFileAnnotationSet>,
      PullRequestIntentionRepositoryError
    >;
    readonly putFileAnnotation: (
      key: ThreadPullRequestKey,
      annotationSet: PullRequestFileAnnotationSet,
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

  const findFileAnnotations = SqlSchema.findAll({
    Request: ThreadPullRequestKey,
    Result: FileAnnotationRow,
    execute: ({ host, repository, number }) =>
      sql`
        SELECT annotation_json AS "annotation"
        FROM pull_request_file_annotations
        WHERE host = ${host} AND repository = ${repository} AND number = ${number}
        ORDER BY path ASC
      `,
  });
  const encodeFileAnnotation = Schema.encodeEffect(
    Schema.fromJsonString(PullRequestFileAnnotationSet),
  );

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
    listFileAnnotations: Effect.fn("PullRequestIntentionRepository.listFileAnnotations")(
      function (key) {
        return findFileAnnotations(key).pipe(
          NodeSqliteClient.readOnly,
          Effect.map((rows) => rows.map((row) => row.annotation)),
          Effect.mapError((cause) =>
            Schema.isSchemaError(cause)
              ? PersistenceDecodeError.fromSchemaError("PullRequestFileAnnotationSet", cause)
              : new PersistenceSqlError({ operation: "listPullRequestFileAnnotations", cause }),
          ),
        );
      },
    ),
    putFileAnnotation: Effect.fn("PullRequestIntentionRepository.putFileAnnotation")(
      function (key, annotationSet) {
        return encodeFileAnnotation(annotationSet).pipe(
          Effect.mapError((cause) =>
            PersistenceDecodeError.fromSchemaError("PullRequestFileAnnotationSet", cause),
          ),
          Effect.flatMap((annotationJson) =>
            sql`
            INSERT INTO pull_request_file_annotations (host, repository, number, path, annotation_json)
            VALUES (${key.host}, ${key.repository}, ${key.number}, ${annotationSet.path}, ${annotationJson})
            ON CONFLICT (host, repository, number, path) DO UPDATE SET annotation_json = excluded.annotation_json
          `.pipe(
              Effect.mapError(
                (cause) =>
                  new PersistenceSqlError({ operation: "putPullRequestFileAnnotation", cause }),
              ),
            ),
          ),
          Effect.asVoid,
        );
      },
    ),
  });
});

export const layer = Layer.effect(PullRequestIntentionRepository, make);
