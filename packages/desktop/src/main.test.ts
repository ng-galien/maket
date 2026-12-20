import { EventEmitter } from "node:events";
import { DESKTOP_CHANNELS } from "@maket/shared";
import type { MenuItemConstructorOptions } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface TestWindow {
  visible: boolean;
  destroyed: boolean;
  webContents: EventEmitter & { mainFrame: { url: string } };
  close(): void;
}

type IpcHandler = (...args: unknown[]) => unknown;

const boundary = vi.hoisted(() => ({
  app: null as unknown as EventEmitter & { quit: ReturnType<typeof vi.fn> },
  windows: [] as TestWindow[],
  handlers: new Map<string, IpcHandler>(),
  runtime: { start: vi.fn(), stop: vi.fn(), inspectOwner: vi.fn(), state: vi.fn() },
  updates: { attach: vi.fn(), start: vi.fn(), prepareInstall: vi.fn() },
  createConfig: vi.fn((_inputs: { env: NodeJS.ProcessEnv }) => ({ SETTINGS_PATH: "/unused/settings.json" })),
  dialog: { showErrorBox: vi.fn() },
  menu: vi.fn(),
}));

vi.mock("node:fs", () => ({
  appendFileSync: vi.fn(),
  existsSync: () => false,
  mkdirSync: vi.fn(),
  readFileSync: () => "",
  rmSync: vi.fn(),
  writeFileSync: vi.fn(),
}));
vi.mock("@maket/server", () => ({
  createConfig: (inputs: { env: NodeJS.ProcessEnv }) => boundary.createConfig(inputs),
  readSettingsFile: () => ({ language: "en" }),
}));
vi.mock("@maket/agent-setup", () => ({ createAgentSetupService: () => ({}) }));
vi.mock("./workspace-controller.js", () => ({
  DESKTOP_SERVER_PORT: 24843,
  RuntimeOwnedError: class extends Error {},
  WorkspaceController: class {
    constructor() {
      Object.assign(this, boundary.runtime);
    }
  },
}));
vi.mock("./electron-browser-pool.js", () => ({ createElectronBrowserPool: () => ({}) }));
vi.mock("./update-controller.js", () => ({
  UpdateController: class {
    constructor() {
      Object.assign(this, boundary.updates);
    }
  },
}));
vi.mock("./update-preferences.js", () => ({ UpdatePreferences: class {} }));
vi.mock("./setup-preferences.js", () => ({ DesktopSetupPreferences: class {} }));
vi.mock("./i18n.js", () => ({
  desktopMessage: (_language: string, key: string) => key,
  watchDesktopLanguage: () => vi.fn(),
}));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    get app() {
      return boundary.app;
    },
    BrowserWindow: class extends EventEmitter {
      visible = true;
      destroyed = false;
      minimized = false;
      webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler: vi.fn(),
        mainFrame: { url: "http://127.0.0.1:24843" },
        session: {
          setPermissionRequestHandler: vi.fn(),
          setPermissionCheckHandler: vi.fn(),
        },
      });
      constructor() {
        super();
        boundary.windows.push(this);
      }
      isDestroyed() {
        return this.destroyed;
      }
      isMinimized() {
        return this.minimized;
      }
      restore() {
        this.minimized = false;
      }
      show() {
        this.visible = true;
      }
      hide() {
        this.visible = false;
      }
      focus() {}
      async loadURL() {}
      close() {
        const event = { preventDefault: vi.fn() };
        this.emit("close", event);
        if (event.preventDefault.mock.calls.length) return;
        this.destroyed = true;
        this.emit("closed");
        boundary.app.emit("window-all-closed");
      }
    },
    ipcMain: { handle: (channel: string, handler: IpcHandler) => boundary.handlers.set(channel, handler) },
    Menu: { buildFromTemplate: (template: unknown) => template, setApplicationMenu: boundary.menu },
    crashReporter: { start: vi.fn() },
    dialog: boundary.dialog,
    clipboard: {},
    shell: {},
  };
});

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  boundary.windows.length = 0;
  boundary.handlers.clear();
  boundary.runtime.start.mockResolvedValue(undefined);
  boundary.runtime.stop.mockResolvedValue(undefined);
  boundary.runtime.inspectOwner.mockReturnValue(null);
  boundary.runtime.state.mockReturnValue({ workspace: "/unused", url: "http://127.0.0.1:24843", version: "2.3.2" });
  boundary.app = Object.assign(new EventEmitter(), {
    isPackaged: false,
    setName: vi.fn(),
    setAboutPanelOptions: vi.fn(),
    getVersion: () => "2.3.2",
    getPath: () => "/unused",
    requestSingleInstanceLock: () => true,
    whenReady: async () => {},
    quit: vi.fn(),
    dock: { setIcon: vi.fn() },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function boot(platform: string) {
  vi.stubGlobal("process", { ...process, platform, resourcesPath: "/unused/resources", stderr: { write: vi.fn() } });
  await import("./main.js");
  await vi.waitFor(() => expect(boundary.updates.start).toHaveBeenCalledOnce());
  expect(boundary.dialog.showErrorBox).not.toHaveBeenCalled();
  const window = boundary.windows[0];
  if (!window) throw new Error("The desktop did not create its main window");
  const menu = boundary.menu.mock.lastCall?.[0] as MenuItemConstructorOptions[];
  const windowMenu = menu.find((item) => item.label === "menu_window")?.submenu;
  expect(Array.isArray(windowMenu) && windowMenu.some((item) => item.role === "close")).toBe(platform === "darwin");
  return window;
}

describe("desktop application lifecycle", () => {
  it("reads its settings path without the PostgreSQL variables of the session", async () => {
    vi.stubEnv("MAKET_POSTGRES_URL", "postgresql://maket_app@/maket?host=/tmp");
    vi.stubEnv("MAKET_TENANT", "atelier");
    vi.stubEnv("MAKET_TENANTS", "atelier,essai");
    await boot("darwin");
    expect(boundary.createConfig).toHaveBeenCalledOnce();
    const env = boundary.createConfig.mock.calls[0]?.[0].env ?? {};
    expect(env.MAKET_POSTGRES_URL).toBeUndefined();
    expect(env.MAKET_TENANT).toBeUndefined();
    expect(env.MAKET_TENANTS).toBeUndefined();
    expect(env.PATH).toBe(process.env.PATH);
  });

  it("keeps the Mac workspace running after close and reopens the same window from the Dock or a second launch", async () => {
    const window = await boot("darwin");
    for (const activation of ["activate", "second-instance"]) {
      window.close();
      expect(window.visible).toBe(false);
      expect(window.destroyed).toBe(false);
      expect(boundary.runtime.stop).not.toHaveBeenCalled();
      expect(boundary.app.quit).not.toHaveBeenCalled();
      boundary.app.emit(activation);
      expect(window.visible).toBe(true);
      expect(boundary.windows).toEqual([window]);
      expect(boundary.runtime.start).toHaveBeenCalledOnce();
    }
    const quitEvent = { preventDefault: vi.fn() };
    boundary.app.emit("before-quit", quitEvent);
    await vi.waitFor(() => expect(boundary.app.quit).toHaveBeenCalledOnce());
    expect(boundary.runtime.stop).toHaveBeenCalledOnce();
    window.close();
    expect(window.destroyed).toBe(true);
  });

  it.each(["win32", "linux"])("still quits when the last window closes on %s", async (platform) => {
    const window = await boot(platform);
    window.close();
    expect(window.destroyed).toBe(true);
    expect(boundary.app.quit).toHaveBeenCalledOnce();
  });

  it("allows the update installer to close the Mac window before before-quit", async () => {
    const window = await boot("darwin");
    boundary.updates.prepareInstall.mockReturnValue(() => window.close());
    await boundary.handlers.get(DESKTOP_CHANNELS.updateInstall)?.({
      sender: window.webContents,
      senderFrame: window.webContents.mainFrame,
    });
    expect(window.destroyed).toBe(true);
    expect(boundary.runtime.stop).toHaveBeenCalledOnce();
  });

  it("restores close-to-background after an update installation fails", async () => {
    const window = await boot("darwin");
    boundary.updates.prepareInstall.mockReturnValue(() => {
      throw new Error("Install failed");
    });
    await expect(
      boundary.handlers.get(DESKTOP_CHANNELS.updateInstall)?.({
        sender: window.webContents,
        senderFrame: window.webContents.mainFrame,
      }),
    ).rejects.toThrow("Install failed");
    window.close();
    expect(window.visible).toBe(false);
    expect(window.destroyed).toBe(false);
    expect(boundary.runtime.start).toHaveBeenCalledTimes(2);
  });
});
