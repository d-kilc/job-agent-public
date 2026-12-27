# profile/

Your personal data lives here. **Everything in this folder except this README and the `*.example.yaml` templates is gitignored**, so the real files never reach GitHub.

| File               | Schema (`packages/core/src/profile.ts`) | What it holds                                                                                                       |
| ------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `profile.yaml`     | `Profile`                               | Master resume: every role, bullet, project, skill and extra fact. The only source of truth for generated documents. |
| `preferences.yaml` | `SearchPreferences`                     | Roles, locations, salary floor, work authorization, score threshold, free-text scoring guidance and autonomy caps.  |
| `answers.yaml`     | `AnswerBank`                            | Reusable answers to application questions, plus voluntary EEO answers (default: decline).                           |

Start by copying the templates:

```sh
cp profile/profile.example.yaml profile/profile.yaml
cp profile/preferences.example.yaml profile/preferences.yaml
cp profile/answers.example.yaml profile/answers.yaml
```

Or ask Claude to run the `import-profile` skill with your current resume. It drafts `profile.yaml` from the resume and asks you about anything it cannot verify.

Check the files whenever you edit them:

```sh
pnpm ja config validate
```

It prints one block per file (these three plus `config/companies.yaml`), with each schema problem as `path: message`, and exits non-zero if anything is wrong.

Rules that matter:

- **Bullet ids are permanent.** Tailored resumes cite the id of every bullet they use, and the fidelity check relies on those citations. Reword a bullet freely, but give genuinely new achievements new ids.
- **Write what is true, with real numbers.** Tailoring can select, reorder and rephrase. It cannot add facts that are not here.
- In the deployed system these files are uploaded to the private S3 bucket (docs/infrastructure.md). They are never baked into code or images.
