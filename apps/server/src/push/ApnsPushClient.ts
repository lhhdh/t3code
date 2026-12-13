// @effect-diagnostics-next-line nodeBuiltinImport:off -- APNs requires HTTP/2 and JOSE ES256 signing.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp2 from "node:http2";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { RelayApnsEnvironment } from "@t3tools/contracts/relay";

import * as ServerConfig from "../config.ts";

const APNS_TIMEOUT_MS = 10_000;
const APNS_TOKEN_TTL_MS = 50 * 60_000;

export interface ApnsNotification {
  readonly title: string;
  readonly body: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly deepLink: string;
}

export interface ApnsPushTarget {
  readonly token: string;
  readonly environment: RelayApnsEnvironment;
  readonly bundleId?: string;
}

export interface ApnsPushResult {
  readonly ok: boolean;
  readonly status: number;
  readonly reason?: string;
  readonly apnsId: string | null;
}

export class ApnsPushError extends Schema.TaggedError<ApnsPushError>()("ApnsPushError", {
  stage: Schema.Literals(["configuration", "private-key", "jwt", "send", "response"]),
  environment: Schema.optional(RelayApnsEnvironment),
  status: Schema.optional(Schema.Number),
  tokenSuffix: Schema.optional(Schema.String),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `APNs request failed during ${this.stage}.`;
  }
}

export class ApnsPushClient extends Context.Service<
  ApnsPushClient,
  {
    readonly isConfigured: boolean;
    readonly send: (
      target: ApnsPushTarget,
      notification: ApnsNotification,
    ) => Effect.Effect<ApnsPushResult, ApnsPushError>;
  }
>()("t3/push/ApnsPushClient") {}

const base64Url = (value: string | Uint8Array) => Buffer.from(value).toString("base64url");

const reasonFromBody = (body: string): string | undefined => {
  if (body.trim().length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "reason" in parsed &&
      typeof parsed.reason === "string"
    ) {
      return parsed.reason;
    }
  } catch {
    // APNs normally returns JSON, but keep a bounded body for diagnostics if it does not.
  }
  return body.slice(0, 200);
};

export const makeApnsJwt = (input: {
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKey: string;
  readonly issuedAtUnixSeconds: number;
}): string => {
  const header = base64Url(JSON.stringify({ alg: "ES256", kid: input.keyId }));
  const payload = base64Url(
    JSON.stringify({
      iss: input.teamId,
      iat: input.issuedAtUnixSeconds,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signature = NodeCrypto.sign("sha256", Buffer.from(signingInput), {
    key: NodeCrypto.createPrivateKey(input.privateKey.replace(/\\n/g, "\n")),
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${base64Url(signature)}`;
};

export const makeApnsNotificationPayload = (notification: ApnsNotification) => ({
  aps: {
    alert: {
      title: notification.title,
      body: notification.body,
    },
    sound: "default",
    "thread-id": `${notification.environmentId}/${notification.threadId}`,
  },
  body: {
    environmentId: notification.environmentId,
    threadId: notification.threadId,
    deepLink: notification.deepLink,
  },
});

const sendHttp2 = (input: {
  readonly host: "api.push.apple.com" | "api.sandbox.push.apple.com";
  readonly path: string;
  readonly headers: NodeHttp2.OutgoingHttpHeaders;
  readonly payload: unknown;
}): Promise<{ readonly status: number; readonly apnsId: string | null; readonly body: string }> =>
  new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const session = NodeHttp2.connect(`https://${input.host}`);
    // @effect-diagnostics-next-line globalTimers:off -- The Node HTTP/2 adapter owns this request timeout.
    const timer = setTimeout(() => {
      finish(() => {
        session.close();
        reject(new Error("APNs request timed out."));
      });
    }, APNS_TIMEOUT_MS);
    session.on("error", (cause) => finish(() => reject(cause)));
    const request = session.request({
      ":method": "POST",
      ":path": input.path,
      ...input.headers,
    });
    let status = 0;
    let apnsId: string | null = null;
    let body = "";
    request.setEncoding("utf8");
    request.on("response", (headers) => {
      status = Number(headers[":status"] ?? 0);
      const header = headers["apns-id"];
      apnsId = typeof header === "string" ? header : null;
    });
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("error", (cause) => finish(() => reject(cause)));
    request.on("end", () =>
      finish(() => {
        session.close();
        resolve({ status, apnsId, body });
      }),
    );
    request.end(JSON.stringify(input.payload));
  });

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const configured = Boolean(
    config.apnsKeyId && config.apnsTeamId && config.apnsPrivateKeyPath && config.apnsBundleId,
  );
  let privateKeyCache: string | null = null;
  let tokenCache: { readonly token: string; readonly issuedAtMs: number } | null = null;

  const readPrivateKey = Effect.fn("ApnsPushClient.readPrivateKey")(function* () {
    if (privateKeyCache !== null) return privateKeyCache;
    if (!config.apnsPrivateKeyPath) {
      return yield* new ApnsPushError({
        stage: "configuration",
        cause: "T3CODE_APNS_PRIVATE_KEY_PATH is not set.",
      });
    }
    privateKeyCache = yield* fileSystem.readFileString(config.apnsPrivateKeyPath).pipe(
      Effect.mapError(
        (cause) =>
          new ApnsPushError({
            stage: "private-key",
            cause,
          }),
      ),
    );
    return privateKeyCache;
  });

  const providerToken = Effect.fn("ApnsPushClient.providerToken")(function* () {
    if (!config.apnsKeyId || !config.apnsTeamId) {
      return yield* new ApnsPushError({
        stage: "configuration",
        cause: "T3CODE_APNS_KEY_ID and T3CODE_APNS_TEAM_ID are required.",
      });
    }
    const nowMs = yield* Clock.currentTimeMillis;
    if (tokenCache !== null && nowMs - tokenCache.issuedAtMs < APNS_TOKEN_TTL_MS) {
      return tokenCache.token;
    }
    const privateKey = yield* readPrivateKey();
    const issuedAtMs = nowMs;
    const token = yield* Effect.try({
      try: () =>
        makeApnsJwt({
          teamId: config.apnsTeamId!,
          keyId: config.apnsKeyId!,
          privateKey,
          issuedAtUnixSeconds: Math.floor(issuedAtMs / 1_000),
        }),
      catch: (cause) => new ApnsPushError({ stage: "jwt", cause }),
    });
    tokenCache = { token, issuedAtMs };
    return token;
  });

  const send: ApnsPushClient["Service"]["send"] = Effect.fn("ApnsPushClient.send")(
    function* (target, notification) {
      if (!configured) {
        return yield* new ApnsPushError({
          stage: "configuration",
          environment: target.environment,
          cause: "APNs credentials are not configured.",
        });
      }
      const jwt = yield* providerToken();
      const bundleId = target.bundleId ?? config.apnsBundleId;
      if (!bundleId) {
        return yield* new ApnsPushError({
          stage: "configuration",
          environment: target.environment,
          cause: "The APNs topic bundle id is not configured.",
        });
      }
      const host =
        target.environment === "production" ? "api.push.apple.com" : "api.sandbox.push.apple.com";
      const response = yield* Effect.tryPromise({
        try: () =>
          sendHttp2({
            host,
            path: `/3/device/${target.token}`,
            headers: {
              authorization: `bearer ${jwt}`,
              "apns-push-type": "alert",
              "apns-priority": "10",
              "apns-topic": bundleId,
              "content-type": "application/json",
            },
            payload: makeApnsNotificationPayload(notification),
          }),
        catch: (cause) =>
          new ApnsPushError({
            stage: "send",
            environment: target.environment,
            tokenSuffix: target.token.slice(-8),
            cause,
          }),
      });
      const reason = reasonFromBody(response.body);
      return {
        ok: response.status >= 200 && response.status < 300,
        status: response.status,
        ...(reason === undefined ? {} : { reason }),
        apnsId: response.apnsId,
      };
    },
  );

  return ApnsPushClient.of({
    isConfigured: configured,
    send,
  });
});

export const layer = Layer.effect(ApnsPushClient, make);
