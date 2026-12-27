---
name: add-companies
description: Find target companies' ATS and public board token, verify each board's API responds, and add them to config/companies.yaml. Use when the owner names companies to target, or asks for suggestions matching criteria (industry, size, location).
---

# Add target companies

Add only companies the owner named or approved. When asked for suggestions, propose a list first and add what they accept.

## For each company

1. **Find the board.** Look at the company's careers page and job links. Run them through `detectAts()` mentally or in code (`packages/ats/src/detect.ts`): links to `job-boards.greenhouse.io/<token>`, `boards.greenhouse.io/<token>`, `jobs.lever.co/<site>`, `jobs.ashbyhq.com/<name>`, or `?gh_jid=` / `?ashby_jid=` parameters on the company's own site. A web search such as `site:jobs.ashbyhq.com <company>` helps when the careers page hides it.
2. **Verify the token** against the public API (`docs/ats.md` has the endpoints) and count the jobs:
   - Greenhouse: `curl -s "https://boards-api.greenhouse.io/v1/boards/<token>/jobs" | jq '.jobs | length'`
   - Lever: `curl -s "https://api.lever.co/v0/postings/<site>?mode=json" | jq 'length'` (EU: `api.eu.lever.co`, and set `region: eu`)
   - Ashby: `curl -s "https://api.ashbyhq.com/posting-api/job-board/<name>" | jq '.jobs | length'`
     A 200 with at least one job means it's verified. A 404 means the wrong token. Zero jobs: add it with a note, because the company may just not be hiring right now.
3. **Unsupported ATS** (Workday, iCIMS, a custom site): don't add it, because the schema only allows discovery ATSes. List it in your report so the owner knows.

## Edit `config/companies.yaml`

- Append entries in the documented format (`name`, `ats`, `token`, and `priority`, `region`, `notes` when relevant). Keep the existing comments.
- Never add the same `ats` + `token` twice; the schema rejects duplicates.
- Validate with `pnpm ja config validate` (the core config test also parses `config/companies.yaml`).

## Report

A table with company, ATS, token, number of open jobs, and notes, followed by companies that couldn't be added and why. Remind the owner to run `pnpm ja config push` once the cloud pipeline exists (M4+).
