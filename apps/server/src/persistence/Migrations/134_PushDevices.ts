import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS push_devices (
      device_id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      platform TEXT NOT NULL,
      ios_major_version INTEGER,
      android_api_level INTEGER,
      app_version TEXT,
      bundle_id TEXT,
      aps_environment TEXT NOT NULL DEFAULT 'production',
      push_token TEXT,
      notifications_enabled INTEGER NOT NULL DEFAULT 0,
      notify_on_approval INTEGER NOT NULL DEFAULT 1,
      notify_on_input INTEGER NOT NULL DEFAULT 1,
      notify_on_completion INTEGER NOT NULL DEFAULT 1,
      notify_on_failure INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    )
  `;
});
