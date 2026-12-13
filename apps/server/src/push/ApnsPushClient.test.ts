// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify the JOSE signature with Node crypto.
import * as NodeCrypto from "node:crypto";

import { assert, it } from "@effect/vitest";

import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { makeApnsJwt, makeApnsNotificationPayload } from "./ApnsPushClient.ts";

it("writes an APNs ES256 JWT with a compact JOSE signature", () => {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jwt = makeApnsJwt({
    teamId: "TEAM123456",
    keyId: "KEY1234567",
    privateKey: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    issuedAtUnixSeconds: 1_700_000_000,
  });
  const [header, payload, signature] = jwt.split(".");
  assert.ok(header);
  assert.ok(payload);
  assert.ok(signature);
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), {
    alg: "ES256",
    kid: "KEY1234567",
  });
  assert.deepEqual(JSON.parse(Buffer.from(payload, "base64url").toString()), {
    iss: "TEAM123456",
    iat: 1_700_000_000,
  });
  assert.equal(Buffer.from(signature, "base64url").byteLength, 64);
  assert.equal(
    NodeCrypto.verify(
      "sha256",
      Buffer.from(`${header}.${payload}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
    true,
  );
});

it("puts the thread deep link where Expo reads notification data", () => {
  const environmentId = EnvironmentId.make("environment-1");
  const threadId = ThreadId.make("thread-1");
  const payload = makeApnsNotificationPayload({
    title: "Approval needed",
    body: "Fix the sender · T3 Code",
    environmentId,
    threadId,
    deepLink: `/threads/${environmentId}/${threadId}`,
  });

  assert.equal(payload.aps.alert.title, "Approval needed");
  assert.equal(payload.aps["thread-id"], `${environmentId}/${threadId}`);
  assert.deepEqual(payload.body, {
    environmentId,
    threadId,
    deepLink: `/threads/${environmentId}/${threadId}`,
  });
});
