import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const BUNDLE_PATH = resolve(import.meta.dirname, "../dist/LLMAutoTranslate.plugin.js");

describe("Built BetterDiscord plugin bundle", () => {
  it("has BetterDiscord metadata banner, zero require() calls, and exports a constructible class", async () => {
    const source = await readFile(BUNDLE_PATH, "utf8");

    expect(source.startsWith("/**\n * @name LLMAutoTranslate")).toBe(true);
    expect(source).toContain("* @author ");
    expect(source).toContain("* @description ");
    expect(source).toContain("* @version ");
    expect(source).not.toMatch(/\brequire\s*\(/);

    class StubBdApi {
      Data = {
        load: () => undefined,
        save: () => undefined,
        delete: () => undefined,
      };
      DOM = {
        addStyle: () => undefined,
        removeStyle: () => undefined,
      };
      Patcher = {
        after: () => () => undefined,
        unpatchAll: () => undefined,
      };
      Logger = {
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
        debug: () => undefined,
      };
      static React = {
        createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({
          type,
          props,
          children,
        }),
        Fragment: Symbol("Fragment"),
      };
    }

    const moduleObj: { exports: unknown } = { exports: {} };
    const sandbox = {
      module: moduleObj,
      exports: moduleObj.exports,
      BdApi: StubBdApi,
      URL,
      TextEncoder,
      AbortController,
      AbortSignal,
      Uint32Array,
      Uint8Array,
      DataView,
      setTimeout,
      clearTimeout,
      Intl,
      navigator: { language: "zh-CN" },
    };

    vm.runInNewContext(source, sandbox, { filename: "LLMAutoTranslate.plugin.js" });

    const PluginCtor = moduleObj.exports as new (meta: {
      id: string;
      name: string;
      author: string;
      description: string;
      version: string;
    }) => {
      start: () => void;
      stop: () => void;
      getSettingsPanel: () => unknown;
    };

    expect(typeof PluginCtor).toBe("function");
    const instance = new PluginCtor({
      id: "LLMAutoTranslate",
      name: "LLMAutoTranslate",
      author: "Indexyz",
      description: "Test",
      version: "0.1.0",
    });
    expect(typeof instance.start).toBe("function");
    expect(typeof instance.stop).toBe("function");
    expect(typeof instance.getSettingsPanel).toBe("function");
    expect(instance.getSettingsPanel()).toBeTruthy();
  });
});
