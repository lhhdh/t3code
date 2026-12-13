/**
 * Standalone APNs notifier for a T3 Code server's live SQLite database.
 *
 * The sidecar only reads the database. It does not modify the T3 Code app or
 * server. Configuration, the device token, and the APNs .p8 key stay outside
 * the repository.
 *
 * Usage:
 *   T4_PUSH_SIDECAR_CONFIG=/path/to/sidecar.config.json node scripts/t4-push-sidecar.mjs
 *   T4_PUSH_SIDECAR_CONFIG=... node scripts/t4-push-sidecar.mjs --test
 *   T4_PUSH_SIDECAR_CONFIG=... node scripts/t4-push-sidecar.mjs --test --test-thread=<threadId>
 *
 * Requires Node 22+ for node:sqlite.
 */
import { DatabaseSync } from "node:sqlite";
import { createPrivateKey, sign } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import http2 from "node:http2";

const HOME = homedir();
const log = (...args) => console.log(new Date().toISOString(), ...args);
const readTrim = (path) => readFileSync(path, "utf8").trim();
const CONFIG_PATH =
  process.env.T4_PUSH_SIDECAR_CONFIG ?? join(HOME, ".config/t4-push/sidecar.config.json");
const config = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
const resolvePath = (value) => (value.startsWith("~") ? join(HOME, value.slice(1)) : value);
const DB_PATH = resolvePath(config.dbPath ?? "~/.t3/userdata/statev2.sqlite");
const TOKEN_PATH = resolvePath(config.deviceTokenFile ?? "~/.config/t4-push/device-token");
const KEY_PATH = resolvePath(config.privateKeyPath ?? "");
const STATE_PATH = resolvePath(config.stateFile ?? "~/.config/t4-push/sidecar-state.json");
const KEY_ID = config.keyId ?? "";
const TEAM_ID = config.teamId ?? "";
const BUNDLE_ID = config.bundleId ?? "";
const APNS_HOST = config.apnsHost ?? "https://api.push.apple.com";
const POLL_MS = config.pollMs ?? 2000;
const TEST_MODE = process.argv.includes("--test");
const environmentId =
  config.environmentId ??
  (config.environmentIdFile ? readTrim(resolvePath(config.environmentIdFile)) : "");
if (!KEY_PATH || !KEY_ID || !TEAM_ID || !BUNDLE_ID || !environmentId) {
  console.error(
    `t4-push-sidecar: set privateKeyPath, keyId, teamId, bundleId, and environmentId/environmentIdFile in ${CONFIG_PATH}`,
  );
  process.exit(1);
}
const token = readTrim(TOKEN_PATH);
const privateKey = createPrivateKey(readFileSync(KEY_PATH, "utf8"));

let jwt = "";
let jwtExpiresAt = 0;
const apnsJwt = () => {
  const now = Date.now();
  if (jwt && now < jwtExpiresAt) return jwt;
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${b64({ alg: "ES256", kid: KEY_ID })}.${b64({ iss: TEAM_ID, iat: Math.floor(now / 1000) })}`;
  jwt = `${input}.${sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  jwtExpiresAt = now + 50 * 60_000;
  return jwt;
};

const sendApns = ({ title, subtitle, body, threadId, deepLink }) =>
  new Promise((resolve) => {
    const alert = { title, ...(subtitle ? { subtitle } : {}), ...(body ? { body } : {}) };
    const payload = {
      aps: {
        alert,
        sound: "default",
        ...(threadId ? { "thread-id": `${environmentId}/${threadId}` } : {}),
      },
      body: { environmentId, threadId, deepLink },
      environmentId,
      threadId,
      deepLink,
    };
    const encoded = JSON.stringify(payload);
    const client = http2.connect(APNS_HOST);
    let status = 0;
    let responseBody = "";
    const req = client.request({
      ":method": "POST",
      ":path": `/3/device/${token}`,
      authorization: `bearer ${apnsJwt()}`,
      "apns-topic": BUNDLE_ID,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-expiration": "0",
      "content-type": "application/json",
      "content-length": Buffer.byteLength(encoded),
    });
    req.on("response", (headers) => {
      status = Number(headers[":status"]);
    });
    req.on("data", (chunk) => {
      responseBody += chunk.toString();
    });
    req.on("end", () => {
      client.close();
      resolve({ status, responseBody });
    });
    req.on("error", (error) => {
      client.close();
      resolve({ status: 0, responseBody: error.message });
    });
    req.end(encoded);
  });

const loadState = () => {
  if (!existsSync(STATE_PATH)) return null;
  try {
    return JSON.parse(readFileSync(STATE_PATH, "utf8"));
  } catch {
    return null;
  }
};
const saveState = (state) => {
  const tmp = `${STATE_PATH}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(tmp, STATE_PATH);
};

const db = new DatabaseSync(DB_PATH, { readOnly: true });
const state = loadState() ?? {
  lastCompletedAt: new Date().toISOString(),
  lastRequestAt: new Date().toISOString(),
  notifiedRunIds: [],
  notifiedRequestIds: [],
};
const notifiedRuns = new Set(state.notifiedRunIds);
const notifiedRequests = new Set(state.notifiedRequestIds);

const threadTitle = (threadId) => {
  const row = db.prepare("select title from orchestration_v2_projection_threads where thread_id = ?").get(threadId);
  const title = typeof row?.title === "string" ? row.title.trim() : "";
  return title.length > 0 ? title.slice(0, 80) : "T3 Code";
};
const providerLabel = (provider) => {
  const key = String(provider ?? "").toLowerCase();
  const labels = {
    deepseek_harness: "DeepSeek",
    deepseek: "DeepSeek",
    codex: "Codex",
    claude: "Claude",
    claude_code: "Claude",
    cursor: "Cursor",
    opencode: "OpenCode",
  };
  return labels[key] ?? (key ? key.replaceAll("_", " ") : "");
};
const formatDuration = (startedAt, completedAt) => {
  const start = Date.parse(startedAt ?? "");
  const end = Date.parse(completedAt ?? "");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "";
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};
const lastAssistantText = (threadId, runId) => {
  let row = db
    .prepare(
      `select payload_json from orchestration_v2_projection_messages
        where thread_id = ? and run_id = ? and role = 'assistant'
        order by created_at desc limit 1`,
    )
    .get(threadId, runId);
  if (!row) {
    row = db
      .prepare(
        `select payload_json from orchestration_v2_projection_messages
          where thread_id = ? and role = 'assistant'
          order by created_at desc limit 1`,
      )
      .get(threadId);
  }
  if (!row) return "";
  try {
    const payload = JSON.parse(row.payload_json);
    let text = payload.text ?? payload.content ?? payload.body ?? "";
    if (Array.isArray(text)) {
      text = text
        .map((part) => (typeof part === "string" ? part : part?.text ?? ""))
        .join(" ");
    }
    if (typeof text !== "string") return "";
    return text.replace(/\s+/g, " ").trim().slice(0, 80);
  } catch {
    return "";
  }
};
const runNotification = (run) => {
  const failed = run.status !== "completed";
  const duration = formatDuration(run.requested_at, run.completed_at);
  return {
    title: threadTitle(run.thread_id),
    subtitle: `${failed ? "任务失败" : "任务完成"}${duration ? ` · ${duration}` : ""}`,
    threadId: run.thread_id,
    deepLink: `/threads/${environmentId}/${run.thread_id}`,
  };
};
const requestNotification = (request) => {
  const kind = String(request.kind).toLowerCase();
  const approval = kind.includes("approval") || kind.includes("permission");
  let question = "";
  try {
    const payload = JSON.parse(request.payload_json);
    question =
      payload.question ?? payload.prompt ?? payload.description ?? payload.title ?? payload.message ?? "";
  } catch {
    question = "";
  }
  question = typeof question === "string" ? question.replace(/\s+/g, " ").trim().slice(0, 180) : "";
  return {
    title: threadTitle(request.thread_id),
    subtitle: approval ? "需要审批" : "需要输入",
    threadId: request.thread_id,
    deepLink: `/threads/${environmentId}/${request.thread_id}`,
  };
};

if (TEST_MODE) {
  const testThread = process.argv.find((arg) => arg.startsWith("--test-thread="))?.split("=")[1];
  let notification;
  if (testThread) {
    const run = db
      .prepare(
        `select run_id, thread_id, provider, status, requested_at, completed_at
           from orchestration_v2_projection_runs
          where thread_id = ? and completed_at is not null
          order by completed_at desc limit 1`,
      )
      .get(testThread);
    notification = run
      ? runNotification(run)
      : {
          title: threadTitle(testThread),
          subtitle: "任务完成",
          threadId: testThread,
          deepLink: `/threads/${environmentId}/${testThread}`,
        };
  } else {
    const latest = db
      .prepare(
        `select run_id, thread_id, provider, status, requested_at, completed_at
           from orchestration_v2_projection_runs
          where completed_at is not null
          order by completed_at desc limit 1`,
      )
      .get();
    notification = latest
      ? { ...runNotification(latest), threadId: "", deepLink: "" }
      : { title: "T4 推送", subtitle: "任务完成", threadId: "", deepLink: "" };
  }
  const result = await sendApns(notification);
  log("test notification", { apns: result.status, title: notification.title, threadId: notification.threadId });
  db.close();
  process.exit(result.status === 200 ? 0 : 1);
}

log("sidecar started", { environmentId, since: state.lastCompletedAt });
let busy = false;

const poll = async () => {
  if (busy) return;
  busy = true;
  let dirty = false;
  try {
    const runs = db
      .prepare(
        `select run_id, thread_id, provider, status, requested_at, completed_at
           from orchestration_v2_projection_runs
          where completed_at is not null
            and completed_at > ?
            and status in ('completed', 'failed', 'interrupted')
          order by completed_at asc
          limit 20`,
      )
      .all(state.lastCompletedAt);
    for (const run of runs) {
      if (!notifiedRuns.has(run.run_id)) {
        const result = await sendApns(runNotification(run));
        log("run notification", {
          runId: run.run_id,
          status: run.status,
          apns: result.status,
          reason: result.responseBody.slice(0, 120),
        });
        if (result.status !== 200) return;
        notifiedRuns.add(run.run_id);
        dirty = true;
      }
      if (run.completed_at > state.lastCompletedAt) {
        state.lastCompletedAt = run.completed_at;
        dirty = true;
      }
    }

    const requests = db
      .prepare(
        `select runtime_request_id, thread_id, kind, created_at, payload_json
           from orchestration_v2_projection_runtime_requests
          where status = 'pending' and created_at > ?
          order by created_at asc
          limit 20`,
      )
      .all(state.lastRequestAt);
    for (const request of requests) {
      if (!notifiedRequests.has(request.runtime_request_id)) {
        const result = await sendApns(requestNotification(request));
        log("request notification", {
          requestId: request.runtime_request_id,
          kind: request.kind,
          apns: result.status,
          reason: result.responseBody.slice(0, 120),
        });
        if (result.status !== 200) return;
        notifiedRequests.add(request.runtime_request_id);
        dirty = true;
      }
      if (request.created_at > state.lastRequestAt) {
        state.lastRequestAt = request.created_at;
        dirty = true;
      }
    }

    if (dirty) {
      state.notifiedRunIds = [...notifiedRuns].slice(-200);
      state.notifiedRequestIds = [...notifiedRequests].slice(-200);
      saveState(state);
    }
  } catch (error) {
    log("poll error", error?.message ?? String(error));
  } finally {
    busy = false;
  }
};

await poll();
setInterval(() => {
  void poll();
}, POLL_MS);
