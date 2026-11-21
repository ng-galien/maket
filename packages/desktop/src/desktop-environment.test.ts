import { createConfig } from "@maket/server";
import { describe, expect, it } from "vitest";
import { desktopEnvironment } from "./desktop-environment.js";

const URL = "postgresql://maket_app@/maket?host=/tmp/socket";

describe("desktopEnvironment", () => {
  it("lets the desktop compose on SQLite whatever PostgreSQL variables the session carries", () => {
    const homedir = () => "/home/u";
    for (const env of [
      { MAKET_POSTGRES_URL: URL },
      { MAKET_TENANT: "atelier" },
      { MAKET_TENANTS: "atelier,essai" },
      { MAKET_POSTGRES_URL: URL, MAKET_TENANTS: "atelier,essai" },
      { MAKET_TENANT_CACHE_SIZE: "none", MAKET_POSTGRES_POOL_SIZE: "none" },
    ]) {
      expect(() => createConfig({ env, homedir })).toThrow();
      const config = createConfig({ env: desktopEnvironment(env), homedir });
      expect(config.STORE).toEqual({ kind: "sqlite", path: "/home/u/.maket/documents.db" });
      expect(config.SETTINGS_PATH).toBe("/home/u/.maket/settings.json");
    }
  });

  it("keeps every other variable and leaves the given environment untouched", () => {
    const env = {
      MAKET_POSTGRES_URL: URL,
      MAKET_TENANT: "atelier",
      MAKET_TENANTS: "atelier",
      MAKET_TENANT_CACHE_SIZE: "2",
      MAKET_POSTGRES_POOL_SIZE: "2",
      MAKET_PORT: "3000",
      PATH: "/bin",
    };
    expect(desktopEnvironment(env)).toEqual({ MAKET_PORT: "3000", PATH: "/bin" });
    expect(env.MAKET_TENANT).toBe("atelier");
  });
});
