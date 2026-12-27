---
name: import-profile
description: Turn the owner's existing resume (PDF, DOCX, text or a LinkedIn export) into profile/profile.yaml, the master profile every generated document is built from, without inventing anything. Use when the owner wants to create or refresh their profile from a resume.
---

# Import a resume into the master profile

The profile is the single source of truth for every generated document, so accuracy matters more than polish. Read `profile/README.md` and the `Profile` schema in `packages/core/src/profile.ts` first, and use `profile/profile.example.yaml` as the format reference.

## Rules

- **Never invent.** Don't add metrics, technologies, scope or achievements that aren't in the source. A bullet without numbers stays without numbers, and you add it to the list of questions for the owner.
- Light editing only: fix grammar and tense, and split compound bullets. Don't strengthen verbs.
- `profile/profile.yaml` is gitignored personal data. Don't commit it, don't copy its contents into other files or fixtures, and don't echo it back in full in the conversation.
- If `profile/profile.yaml` already exists, ask before overwriting. Offer to merge new roles and bullets instead.

## Steps

1. Read the source file the owner points to. For a PDF or DOCX, use the matching document skill or tool to extract text.
2. Build the YAML:
   - `basics` from the header; links as `{ label, url }`;
   - one `experience` entry per role, with `start` and `end` as `YYYY-MM` (`end: null` for the current role); ask when only years are given;
   - permanent kebab-case ids, unique across the file: `<company>-<topic>` for bullets (for example `acme-ledger-rewrite`), `<company>` or `<company>-<n>` for roles;
   - `tags` per bullet: skills, technologies and themes that appear in the bullet;
   - `skills` grouped as in the resume; `projects`, `education`, `summaries` and `facts` where present.
3. Write `profile/profile.yaml`, then validate it with `pnpm ja config validate`. It prints each schema problem as `path: message`; fix them all before reporting.

4. Report: counts (roles, bullets, projects), the questions for the owner (missing metrics, ambiguous dates, unclear scope), and a suggestion to add more bullets than any one resume needs. Selection works best with 5–8 bullets per recent role.
