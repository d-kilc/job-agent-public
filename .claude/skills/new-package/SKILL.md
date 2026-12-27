---
name: new-package
description: Create a new pnpm workspace package (library, Lambda service, CLI or app) wired into the repo's TypeScript, ESLint, Vitest and script conventions. Use whenever a roadmap task needs a package that doesn't exist yet.
---

# Create a workspace package

## Where it goes

| Kind                                      | Directory         | Examples                                      |
| ----------------------------------------- | ----------------- | --------------------------------------------- |
| Library (logic, no deployment of its own) | `packages/<name>` | `pipeline`, `llm`, `store`, `documents`       |
| Deployed service or local daemon          | `services/<name>` | `pipeline` handlers, `api`, `inbox`, `runner` |
| App or tool                               | `apps/<name>`     | `cli`                                         |

Check the dependency rules in `docs/architecture.md#dependency-rules` before adding dependencies: `packages/*` never import from `services/*` or `apps/*`; only `services/runner` may depend on Playwright; `packages/core` stays runtime-agnostic.

## Files

`package.json`:

```json
{
  "name": "@job-agent/<name>",
  "version": "0.0.0",
  "private": true,
  "description": "<one line>",
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": { "typecheck": "tsc --noEmit" }
}
```

Services and apps that aren't imported by others can drop `exports`. Add a `bin` entry for CLIs (Node 26 runs `.ts` directly through type stripping, as long as the code uses only erasable syntax).

`tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "types": ["node"] },
  "include": ["src"]
}
```

Add `"DOM"` libs and `jsx` only for browser code. Add test or config directories to `include` if they live outside `src`.

Also create `src/index.ts` and at least one meaningful test (`src/<module>.test.ts`). Add a `vitest.config.ts` (using `defineProject`) only when the defaults aren't right (jsdom, timeouts, excluding `*.e2e.ts`). The root `vitest.config.ts` picks up the new project automatically.

## Wire up and verify

1. Add dependencies with `pnpm --filter @job-agent/<name> add <pkg>`. For workspace dependencies, quote the spec: `'@job-agent/core@workspace:*'` (zsh expands an unquoted `*`). pnpm only resolves versions at least 3 days old (`minimumReleaseAge`); if it refuses a brand-new release, use the newest mature one. If a dependency needs a build script, pnpm fails the install: check what the script does before adding the package to `allowBuilds` in `pnpm-workspace.yaml`.
2. Run `pnpm install`, then `pnpm check`. ESLint and the typecheck pick the package up automatically.
3. Update the components table and repo layout in `docs/architecture.md` if it's a new component, and the layout table in `CLAUDE.md` if it changes the map.
