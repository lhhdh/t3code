import * as Context from "effect/Context";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { RelayAgentAwarenessPlatform, RelayApnsEnvironment } from "@t3tools/contracts/relay";
import {
  type PushDeviceRepositoryError,
  PersistenceDecodeError,
  PersistenceSqlError,
} from "./Errors.ts";

const SqliteFlag = Schema.Literals([0, 1]);

export const PushDeviceRecord = Schema.Struct({
  deviceId: Schema.String,
  label: Schema.String,
  platform: RelayAgentAwarenessPlatform,
  iosMajorVersion: Schema.NullOr(Schema.Int),
  androidApiLevel: Schema.NullOr(Schema.Int),
  appVersion: Schema.NullOr(Schema.String),
  bundleId: Schema.NullOr(Schema.String),
  apsEnvironment: RelayApnsEnvironment,
  pushToken: Schema.NullOr(Schema.String),
  preferences: Schema.Struct({
    notificationsEnabled: Schema.Boolean,
    notifyOnApproval: Schema.Boolean,
    notifyOnInput: Schema.Boolean,
    notifyOnCompletion: Schema.Boolean,
    notifyOnFailure: Schema.Boolean,
  }),
  updatedAt: Schema.DateTimeUtcFromString,
});
export type PushDeviceRecord = typeof PushDeviceRecord.Type;

export const UpsertPushDeviceInput = Schema.Struct({
  deviceId: Schema.String,
  label: Schema.String,
  platform: RelayAgentAwarenessPlatform,
  iosMajorVersion: Schema.NullOr(Schema.Int),
  androidApiLevel: Schema.NullOr(Schema.Int),
  appVersion: Schema.NullOr(Schema.String),
  bundleId: Schema.NullOr(Schema.String),
  apsEnvironment: RelayApnsEnvironment,
  pushToken: Schema.NullOr(Schema.String),
  preferences: Schema.Struct({
    notificationsEnabled: Schema.Boolean,
    notifyOnApproval: Schema.Boolean,
    notifyOnInput: Schema.Boolean,
    notifyOnCompletion: Schema.Boolean,
    notifyOnFailure: Schema.Boolean,
  }),
  updatedAt: Schema.DateTimeUtcFromString,
});
export type UpsertPushDeviceInput = typeof UpsertPushDeviceInput.Type;

const PushDeviceRawRow = Schema.Struct({
  deviceId: Schema.String,
  label: Schema.String,
  platform: RelayAgentAwarenessPlatform,
  iosMajorVersion: Schema.NullOr(Schema.Int),
  androidApiLevel: Schema.NullOr(Schema.Int),
  appVersion: Schema.NullOr(Schema.String),
  bundleId: Schema.NullOr(Schema.String),
  apsEnvironment: RelayApnsEnvironment,
  pushToken: Schema.NullOr(Schema.String),
  notificationsEnabled: SqliteFlag,
  notifyOnApproval: SqliteFlag,
  notifyOnInput: SqliteFlag,
  notifyOnCompletion: SqliteFlag,
  notifyOnFailure: SqliteFlag,
  updatedAt: Schema.DateTimeUtcFromString,
});

const decodePushDeviceRow = Schema.decodeUnknownEffect(PushDeviceRecord);

const decodePushDevice = (row: typeof PushDeviceRawRow.Type) =>
  decodePushDeviceRow({
    ...row,
    preferences: {
      notificationsEnabled: row.notificationsEnabled === 1,
      notifyOnApproval: row.notifyOnApproval === 1,
      notifyOnInput: row.notifyOnInput === 1,
      notifyOnCompletion: row.notifyOnCompletion === 1,
      notifyOnFailure: row.notifyOnFailure === 1,
    },
  });

const sqlError = (operation: string) => (cause: unknown) =>
  new PersistenceSqlError({ operation, cause });

export class PushDeviceRepository extends Context.Service<
  PushDeviceRepository,
  {
    readonly upsert: (
      input: UpsertPushDeviceInput,
    ) => Effect.Effect<void, PushDeviceRepositoryError>;
    readonly remove: (deviceId: string) => Effect.Effect<void, PushDeviceRepositoryError>;
    readonly listReady: () => Effect.Effect<
      ReadonlyArray<PushDeviceRecord>,
      PushDeviceRepositoryError
    >;
    readonly removeByToken: (pushToken: string) => Effect.Effect<number, PushDeviceRepositoryError>;
  }
>()("t3/persistence/PushDevices/PushDeviceRepository") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const upsertRow = SqlSchema.void({
    Request: UpsertPushDeviceInput,
    execute: (input) =>
      sql`
        INSERT INTO push_devices (
          device_id,
          label,
          platform,
          ios_major_version,
          android_api_level,
          app_version,
          bundle_id,
          aps_environment,
          push_token,
          notifications_enabled,
          notify_on_approval,
          notify_on_input,
          notify_on_completion,
          notify_on_failure,
          updated_at
        )
        VALUES (
          ${input.deviceId},
          ${input.label},
          ${input.platform},
          ${input.iosMajorVersion},
          ${input.androidApiLevel},
          ${input.appVersion},
          ${input.bundleId},
          ${input.apsEnvironment},
          ${input.pushToken},
          ${input.preferences.notificationsEnabled ? 1 : 0},
          ${input.preferences.notifyOnApproval ? 1 : 0},
          ${input.preferences.notifyOnInput ? 1 : 0},
          ${input.preferences.notifyOnCompletion ? 1 : 0},
          ${input.preferences.notifyOnFailure ? 1 : 0},
          ${input.updatedAt}
        )
        ON CONFLICT (device_id) DO UPDATE SET
          label = excluded.label,
          platform = excluded.platform,
          ios_major_version = excluded.ios_major_version,
          android_api_level = excluded.android_api_level,
          app_version = excluded.app_version,
          bundle_id = excluded.bundle_id,
          aps_environment = excluded.aps_environment,
          push_token = excluded.push_token,
          notifications_enabled = excluded.notifications_enabled,
          notify_on_approval = excluded.notify_on_approval,
          notify_on_input = excluded.notify_on_input,
          notify_on_completion = excluded.notify_on_completion,
          notify_on_failure = excluded.notify_on_failure,
          updated_at = excluded.updated_at
      `,
  });

  const removeRow = SqlSchema.void({
    Request: Schema.Struct({ deviceId: Schema.String }),
    execute: ({ deviceId }) =>
      sql`
        DELETE FROM push_devices
        WHERE device_id = ${deviceId}
      `,
  });

  const removeByTokenRows = SqlSchema.findAll({
    Request: Schema.Struct({ pushToken: Schema.String }),
    Result: Schema.Struct({ deviceId: Schema.String }),
    execute: ({ pushToken }) =>
      sql`
        DELETE FROM push_devices
        WHERE push_token = ${pushToken}
        RETURNING device_id AS "deviceId"
      `,
  });

  const listReadyRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: PushDeviceRawRow,
    execute: () =>
      sql`
        SELECT
          device_id AS "deviceId",
          label AS "label",
          platform AS "platform",
          ios_major_version AS "iosMajorVersion",
          android_api_level AS "androidApiLevel",
          app_version AS "appVersion",
          bundle_id AS "bundleId",
          aps_environment AS "apsEnvironment",
          push_token AS "pushToken",
          notifications_enabled AS "notificationsEnabled",
          notify_on_approval AS "notifyOnApproval",
          notify_on_input AS "notifyOnInput",
          notify_on_completion AS "notifyOnCompletion",
          notify_on_failure AS "notifyOnFailure",
          updated_at AS "updatedAt"
        FROM push_devices
        WHERE notifications_enabled = 1
          AND push_token IS NOT NULL
          AND platform = 'ios'
        ORDER BY updated_at DESC, device_id
      `,
  });

  const upsert: PushDeviceRepository["Service"]["upsert"] = (input) =>
    upsertRow(input).pipe(Effect.mapError(sqlError("PushDeviceRepository.upsert")));

  const remove: PushDeviceRepository["Service"]["remove"] = (deviceId) =>
    removeRow({ deviceId }).pipe(Effect.mapError(sqlError("PushDeviceRepository.remove")));

  const listReady: PushDeviceRepository["Service"]["listReady"] = () =>
    listReadyRows(undefined).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(sqlError("PushDeviceRepository.listReady:query")),
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) =>
          decodePushDevice(row).pipe(
            Effect.mapError((cause) =>
              PersistenceDecodeError.fromSchemaError(
                "PushDeviceRepository.listReady:decode",
                cause,
              ),
            ),
          ),
        ),
      ),
    );

  const removeByToken: PushDeviceRepository["Service"]["removeByToken"] = (pushToken) =>
    removeByTokenRows({ pushToken }).pipe(
      Effect.mapError(sqlError("PushDeviceRepository.removeByToken")),
      Effect.map((rows) => rows.length),
    );

  return PushDeviceRepository.of({ upsert, remove, listReady, removeByToken });
});

export const layer = Layer.effect(PushDeviceRepository, make);
