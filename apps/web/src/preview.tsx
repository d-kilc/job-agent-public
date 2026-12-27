/**
 * Dev-only design preview: the real routes against the in-memory fake API with fictional data
 * (invariant 5), no sign-in. `pnpm dev`, then open /preview.html. Not part of the production
 * build, which bundles index.html only.
 */
import type { ApplicationStatus } from "@job-agent/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider, createHashRouter } from "react-router";
import { ApiContext } from "./api/context.ts";
import "./index.css";
import { routes } from "./routes.tsx";
import { SessionContext } from "./session.ts";
import {
  createFakeApi,
  makeApplication,
  makeEmail,
  makeFormQuestions,
  makeJob,
  makeOpenQuestion,
  makeQuestion,
  makeRevision,
} from "./test/fake-api.tsx";

const fit = (score: number, summary: string) => ({
  score,
  summary,
  strengths: [
    "Payments and ledger experience, including a zero-downtime rewrite",
    "TypeScript on AWS",
    "Has led small teams",
  ],
  gaps: ["No Go in production", "No experience with card networks"],
  dealBreakers: score < 50 ? ["Role is on-site only"] : [],
  model: "claude-opus-5-5",
  scoredAt: "2026-12-15T10:00:00Z",
});

const relocate = makeQuestion({
  key: "question_2",
  label: "Are you willing to relocate?",
  kind: "select",
  options: [
    { label: "Yes", value: "yes" },
    { label: "No", value: "no" },
  ],
});

/** A posting shaped like real ones: company introduction, role, lists, benefits. */
function posting(company: string, role: string) {
  const intro = `${company} is the operating system for modern finance teams, trusted by thousands of businesses around the world.`;
  const about = `As a ${role}, you will own the services that move money for every customer. You'll work with product and operations to design them, ship them in small steps and keep them running.`;
  const todo = [
    "Design and build payment services in TypeScript",
    "Lead technical reviews across two teams",
    "Improve reliability and on-call health",
  ];
  const benefits = "Competitive pay, health cover and twenty-five days of leave.";
  return {
    descriptionText: [
      `About ${company}`,
      intro,
      "About the role",
      about,
      "What you'll do",
      ...todo,
      "Benefits",
      benefits,
    ].join("\n\n"),
    descriptionHtml: `<h2>About ${company}</h2><p>${intro}</p><h2>About the role</h2><p>${about}</p><h2>What you'll do</h2><ul>${todo.map((t) => `<li>${t}</li>`).join("")}</ul><h2>Benefits</h2><p>${benefits}</p>`,
  };
}

const jobs = [
  makeJob({
    externalId: "2001",
    title: "Staff Engineer, Payments Platform",
    companyName: "Acme",
    ...posting("Acme", "Staff Engineer"),
  }),
  makeJob({
    externalId: "2002",
    companyToken: "globex",
    companyName: "Globex",
    title: "Senior Full Stack Engineer",
    locations: ["Chicago, IL"],
    workplaceType: "hybrid",
  }),
  makeJob({
    externalId: "2003",
    companyToken: "initech",
    companyName: "Initech",
    title: "Forward Deployed Engineer",
    locations: ["New York, NY", "Remote - US"],
    ...posting("Initech", "Forward Deployed Engineer"),
  }),
  makeJob({
    externalId: "2004",
    companyToken: "umbrella",
    companyName: "Umbrella",
    title: "Frontend Engineer, Design Systems",
  }),
  makeJob({
    externalId: "2005",
    companyToken: "hooli",
    companyName: "Hooli",
    title: "Solutions Engineer",
  }),
  makeJob({
    externalId: "2006",
    companyToken: "stark",
    companyName: "Stark",
    title: "Senior Backend Engineer",
  }),
];
const [a, b, c, d, e, f] = jobs;
if (!a || !b || !c || !d || !e || !f) throw new Error("preview seed");
const open = makeOpenQuestion(relocate, [a.id, c.id]);

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
/** Applications at each point of the journey: days since each step, in order. */
const sent = (
  [
    [
      "Stark",
      "Platform Engineer",
      [
        ["submitted", 30],
        ["interviewing", 9],
        ["offer", 1],
      ],
    ],
    ["Stark", "Developer Experience Engineer", [["submitted", 2]]],
    [
      "Wayne",
      "Senior Software Engineer, Integrations and Partner Platform",
      [
        ["submitted", 16],
        ["interviewing", 4],
      ],
    ],
    ["Wonka", "Forward Deployed Engineer", [["submitted", 0]]],
    ["Wonka", "AI Engineer", [["submitted", 8]]],
    [
      "Cyberdyne",
      "Applied AI Engineer",
      [
        ["submitted", 23],
        ["interviewing", 15],
        ["rejected", 6],
      ],
    ],
    [
      "Tyrell",
      "Backend Engineer",
      [
        ["submitted", 24],
        ["rejected", 12],
      ],
    ],
    [
      "Soylent",
      "Product Engineer",
      [
        ["submitted", 40],
        ["withdrawn", 35],
      ],
    ],
  ] as [string, string, [ApplicationStatus, number][]][]
).map(([companyName, title, steps], index) => {
  const job = makeJob({
    externalId: String(3001 + index),
    companyToken: companyName.toLowerCase(),
    companyName,
    title,
  });
  return {
    job,
    application: makeApplication(job.id, steps.at(-1)?.[0] ?? "submitted", {
      fit: fit(75, "Close to your background."),
      history: steps.map(([to, days], i) => ({
        from: steps[i - 1]?.[0] ?? "approved",
        to,
        at: daysAgo(days),
        actor: "user",
      })),
    }),
  };
});

const api = createFakeApi({
  jobs: [
    ...sent,
    {
      job: a,
      application: makeApplication(a.id, "ready_for_review", {
        fit: fit(91, "Strong match: payments platform work, TypeScript and AWS."),
        revisions: 1,
        openQuestionIds: [open.id],
      }),
    },
    {
      job: b,
      application: makeApplication(b.id, "ready_for_review", {
        fit: fit(78, "Good full-stack fit; hybrid in Chicago matches your preference."),
        revisions: 1,
      }),
    },
    {
      job: c,
      application: makeApplication(c.id, "needs_attention", {
        fit: fit(66, "Customer-facing engineering; some travel expected."),
        revisions: 1,
        openQuestionIds: [open.id],
        history: [
          {
            from: "tailoring",
            to: "needs_attention",
            at: "2026-12-15T11:00:00Z",
            actor: "system",
            reason: "fidelity_failed",
          },
        ],
      }),
    },
    {
      job: d,
      application: makeApplication(d.id, "below_threshold", {
        fit: fit(48, "Design-systems focus is narrower than your background."),
      }),
    },
    {
      job: e,
      application: makeApplication(e.id, "submitted", {
        fit: fit(72, "Pre-sales engineering, close to your consulting work."),
      }),
    },
    {
      job: f,
      application: makeApplication(f.id, "approved", {
        fit: fit(84, "Backend services in TypeScript, close to your ledger work."),
        revisions: 1,
        approvedRevision: 1,
      }),
    },
  ],
  revisions: [
    makeRevision(a.id, 1, {
      answers: [
        ...makeRevision(a.id, 1).answers,
        { key: "question_2", value: null, source: "open", sourceIds: [], ref: open.id },
      ],
    }),
    makeRevision(b.id, 1),
    makeRevision(f.id, 1),
    makeRevision(c.id, 1, {
      fidelity: { passed: false, attempt: 2, issueCount: 1, exaggerated: 1, unsupported: 0 },
      answers: [
        ...makeRevision(c.id, 1).answers,
        { key: "question_2", value: null, source: "open", sourceIds: [], ref: open.id },
      ],
    }),
  ],
  questions: [
    makeFormQuestions(a.id, [makeQuestion(), relocate]),
    makeFormQuestions(b.id, [makeQuestion()]),
    makeFormQuestions(f.id, [makeQuestion()]),
    makeFormQuestions(c.id, [
      makeQuestion({ key: "cover_letter_text", label: "Cover letter", category: "cover_letter" }),
      makeQuestion({ description: "<p>A few sentences is <strong>plenty</strong>.</p>" }),
      relocate,
    ]),
  ],
  fidelityReports: {
    [c.id]: {
      attempt: 2,
      passed: false,
      issues: [
        {
          check: "number_not_in_source",
          document: "resume",
          path: "summary",
          message: "99.99 is not in the cited sources",
        },
      ],
      judge: {
        model: "claude-opus-5-5",
        lines: [
          {
            document: "answers",
            path: "question_1",
            verdict: "exaggerated",
            reason: "The profile describes one payments project, not a career in payments.",
          },
        ],
      },
    },
  },
  openQuestions: [open],
  emails: [
    makeEmail(),
    makeEmail({
      id: "ses-2",
      kind: "interview_request",
      subject: "Next steps with Globex",
      fromName: "Globex Recruiting",
      companyHint: "Globex",
      excerpt: "Hi Alex,\n\nWe'd love to set up a 30-minute call next week.",
    }),
  ],
});

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const router = createHashRouter(routes);
const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("#root element missing from preview.html");
createRoot(rootElement).render(
  <StrictMode>
    <SessionContext value={{ email: "owner@example.com", signOut: () => undefined }}>
      <ApiContext value={api}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </ApiContext>
    </SessionContext>
  </StrictMode>,
);
