// Loaded with --import before every test file.
//
// 1. Points HOME at a throwaway directory. server/store.ts resolves its state and artifact
//    directories from os.homedir() at import time, and the real ones hold live boards.
// 2. Lets `node --test` run the plugin's TypeScript sources as they are: Node strips the types, and
//    this hook resolves the extensionless relative imports the bundler accepts (`../shared/model`).
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "paseo-console-test-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
if (homedir() !== home) throw new Error(`Refusing to run: home is ${homedir()}, not the test directory`);
process.env.PASEO_CONSOLE_TEST_HOME = home;
process.on("exit", () => rmSync(home, { recursive: true, force: true }));

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith(".") || /\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(specifier, context);
    }
    try {
      return nextResolve(`${specifier}.ts`, context);
    } catch {
      return nextResolve(specifier, context);
    }
  },
});
