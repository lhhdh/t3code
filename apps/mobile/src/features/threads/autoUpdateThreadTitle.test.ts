import { describe, expect, it } from "vite-plus/test";

import {
  AUTO_UPDATE_TITLE_AFTER_MS,
  AUTO_UPDATE_TITLE_FAILURE_COOLDOWN_MS,
  shouldAutoUpdateThreadTitle,
} from "./autoUpdateThreadTitle";

const MINUTE = 60 * 1000;
const NOW = 100 * MINUTE;

function thread(
  overrides: Partial<Parameters<typeof shouldAutoUpdateThreadTitle>[0]["thread"]> = {},
) {
  return {
    titleRenamed: false,
    titleRegenerationInFlight: false,
    archived: false,
    listed: true,
    createdAtMs: NOW - 30 * MINUTE,
    lastTitleRegeneration: null,
    ...overrides,
  };
}

function message(role: "user" | "assistant", createdAtMs: number, streaming = false) {
  return { role, createdAtMs, streaming };
}

function input(overrides: Partial<Parameters<typeof shouldAutoUpdateThreadTitle>[0]> = {}) {
  return {
    enabled: true,
    busy: false,
    focused: true,
    appActive: true,
    serverReady: true,
    thread: thread(),
    messages: [],
    nowMs: NOW,
    ...overrides,
  };
}

describe("shouldAutoUpdateThreadTitle", () => {
  it("waits for five user messages or an hour with new messages", () => {
    const createdAtMs = NOW - 10 * MINUTE;
    const messages = [1, 2, 3, 4].map((index) => message("user", createdAtMs + index * MINUTE));
    expect(shouldAutoUpdateThreadTitle(input({ thread: thread({ createdAtMs }), messages }))).toBe(
      false,
    );

    expect(
      shouldAutoUpdateThreadTitle(
        input({
          thread: thread({ createdAtMs }),
          messages: [...messages, message("user", createdAtMs + 5 * MINUTE)],
        }),
      ),
    ).toBe(true);
  });

  it("triggers after an hour with a new message but not without one", () => {
    const createdAtMs = NOW - AUTO_UPDATE_TITLE_AFTER_MS - MINUTE;
    expect(
      shouldAutoUpdateThreadTitle(
        input({
          thread: thread({ createdAtMs }),
          messages: [message("user", createdAtMs + MINUTE)],
        }),
      ),
    ).toBe(true);
    expect(
      shouldAutoUpdateThreadTitle(input({ thread: thread({ createdAtMs }), messages: [] })),
    ).toBe(false);
  });

  it("skips manual renames, in-flight regeneration, and background work", () => {
    const createdAtMs = NOW - AUTO_UPDATE_TITLE_AFTER_MS - MINUTE;
    const messages = [message("user", createdAtMs + MINUTE)];
    expect(
      shouldAutoUpdateThreadTitle(
        input({
          thread: thread({ createdAtMs, titleRenamed: true }),
          messages,
        }),
      ),
    ).toBe(false);
    expect(
      shouldAutoUpdateThreadTitle(
        input({
          thread: thread({ createdAtMs, titleRegenerationInFlight: true }),
          messages,
        }),
      ),
    ).toBe(false);
    expect(
      shouldAutoUpdateThreadTitle(input({ thread: thread({ createdAtMs }), messages, busy: true })),
    ).toBe(false);
    expect(
      shouldAutoUpdateThreadTitle(
        input({ thread: thread({ createdAtMs }), messages, focused: false }),
      ),
    ).toBe(false);
    expect(
      shouldAutoUpdateThreadTitle(
        input({ thread: thread({ createdAtMs }), messages, appActive: false }),
      ),
    ).toBe(false);
    expect(
      shouldAutoUpdateThreadTitle(
        input({ thread: thread({ createdAtMs }), messages, serverReady: false }),
      ),
    ).toBe(false);
  });

  it("cools down failures and resumes counting from the last completed regeneration", () => {
    const createdAtMs = NOW - 2 * AUTO_UPDATE_TITLE_AFTER_MS;
    const messages = [message("user", createdAtMs + MINUTE)];
    const failedAtMs = NOW - MINUTE;
    expect(
      shouldAutoUpdateThreadTitle(
        input({
          thread: thread({
            createdAtMs,
            lastTitleRegeneration: { status: "failed", completedAtMs: failedAtMs },
          }),
          messages,
        }),
      ),
    ).toBe(false);
    expect(
      shouldAutoUpdateThreadTitle(
        input({
          thread: thread({
            createdAtMs,
            lastTitleRegeneration: { status: "failed", completedAtMs: failedAtMs },
          }),
          messages,
          nowMs: failedAtMs + AUTO_UPDATE_TITLE_FAILURE_COOLDOWN_MS,
        }),
      ),
    ).toBe(true);

    const regeneratedAtMs = NOW - MINUTE;
    expect(
      shouldAutoUpdateThreadTitle(
        input({
          thread: thread({
            createdAtMs,
            lastTitleRegeneration: { status: "renamed", completedAtMs: regeneratedAtMs },
          }),
          messages,
        }),
      ),
    ).toBe(false);
  });
});
