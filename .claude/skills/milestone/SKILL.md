---
name: milestone
description: Plan, build and verify one milestone from docs/roadmap.md, for example "/milestone M2". Use when starting or resuming milestone work on the Job Agent build.
argument-hint: "<milestone id, e.g. M2>"
---

# Work a roadmap milestone

The milestone to work on is: $ARGUMENTS. If no milestone was given, use the first one in `docs/roadmap.md` with unticked tasks, and say which you picked.

## 1. Load context

- Read the milestone's section of `docs/roadmap.md`: goal, tasks, acceptance criteria.
- Read every doc in its **Read first** line, and the invariants and working agreements in `CLAUDE.md`.
- Look at the current state: which boxes are ticked, what code already exists, and whether `pnpm check` passes before you change anything.

## 2. Plan

Write a short plan: tasks in build order, the contracts (zod schemas, interfaces) you'll add first, how each acceptance criterion will be demonstrated, and open questions. Ask the owner only about real decisions or anything in the "ask first" list in `CLAUDE.md` (deploys, spend, live submissions, their profile files). Otherwise follow the docs and proceed.

## 3. Build

- Contracts first: new shapes go into `packages/core`, then the logic, then the adapters (handlers, CLI, UI).
- Work in small steps that each leave `pnpm check` passing. Write tests alongside the code, especially for invariants.
- When the docs are silent or wrong, decide, update the doc in the same change, and add a `docs/decisions.md` entry if the choice is architectural.
- Tick roadmap boxes as tasks land.
- Update `docs/user-guide.md` for everything the owner will notice, including its roadmap section and anything marked "not set up" or "not yet".

## 4. Verify

- Run `pnpm check`, plus `pnpm build` and `pnpm --filter @job-agent/infra synth` if the web app or infra was touched.
- Delegate an independent check to the `milestone-reviewer` agent, then fix the gaps it reports. If infra changed, also run the `infra-reviewer` agent.

## 5. Hand over

Tell the owner, briefly:

- what was built and how to try it (commands, URLs);
- the acceptance criteria, each marked met or "needs you", with the evidence;
- what they need to do (deploy with `/deploy`, label eval data, review a dry-run), and add each of those steps to the checklist in `docs/owner-todo.md`;
- follow-ups or risks you noticed.
