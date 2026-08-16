// Test-only module-resolution hook: maps the `@/*` tsconfig path alias to
// ./src/* so that source modules importing `@/lib/...` load under the raw
// `node --test` runner (which doesn't read tsconfig.paths). Appends `.ts`
// (then `.tsx`) because --experimental-strip-types doesn't add `.ts` to the
// default extension resolution list. Loaded via `--import` in the `test`
// script.
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

function candidatesFor(specifier) {
  const rel = specifier.slice(2);
  const base = new URL("./src/" + rel, import.meta.url);
  const out = [new URL(base.href + ".ts", import.meta.url)];
  if (!rel.endsWith(".ts") && !rel.endsWith(".tsx")) {
    out.push(new URL(base.href + ".tsx", import.meta.url));
  }
  return out;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      for (const url of candidatesFor(specifier)) {
        if (existsSync(fileURLToPath(url))) {
          return nextResolve(url, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
  resolveSync(specifier, context, nextResolveSync) {
    if (specifier.startsWith("@/")) {
      for (const url of candidatesFor(specifier)) {
        if (existsSync(fileURLToPath(url))) {
          return nextResolveSync(url, context);
        }
      }
    }
    return nextResolveSync(specifier, context);
  },
});

export {};
