import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SETTINGS } from "@maket/shared";
import { afterEach, describe, expect, it } from "vitest";
import { UpdatePreferences } from "./update-preferences.js";

/** The directories the tests created, removed after each test. */
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "maket-update-preferences-"));
  directories.push(directory);
  return directory;
}

describe("UpdatePreferences", () => {
  it("defaults to stable and persists the selected channel", () => {
    const path = join(temporaryDirectory(), "desktop.json");
    const preferences = new UpdatePreferences(path);

    expect(preferences.getChannel()).toBe("stable");
    preferences.setChannel("candidate");

    expect(new UpdatePreferences(path).getChannel()).toBe("candidate");
    // The channel shares the user-level settings document with the panel preferences.
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      ...DEFAULT_SETTINGS,
      updateChannel: "candidate",
    });
  });

  it("falls back to stable when the persisted file is invalid", () => {
    const path = join(temporaryDirectory(), "desktop.json");
    writeFileSync(path, "not json", "utf8");
    expect(new UpdatePreferences(path).getChannel()).toBe("stable");
  });
});
