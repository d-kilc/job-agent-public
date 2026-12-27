import type { RouteObject } from "react-router";
import { AppLayout } from "./AppLayout.tsx";
import { ApplicationDetailPage } from "./pages/ApplicationDetailPage.tsx";
import { ApplicationsPage } from "./pages/ApplicationsPage.tsx";
import { DashboardPage } from "./pages/DashboardPage.tsx";
import { InboxPage } from "./pages/InboxPage.tsx";
import { JobsPage } from "./pages/JobsPage.tsx";
import { QuestionsPage } from "./pages/QuestionsPage.tsx";
import { ReviewDetailPage } from "./pages/ReviewDetailPage.tsx";
import { ReviewQueuePage } from "./pages/ReviewQueuePage.tsx";
import { SettingsPage } from "./pages/SettingsPage.tsx";

export const routes: RouteObject[] = [
  {
    path: "/",
    element: <AppLayout />,
    children: [
      { index: true, element: <DashboardPage /> },
      { path: "review", element: <ReviewQueuePage /> },
      { path: "review/:jobId", element: <ReviewDetailPage /> },
      { path: "questions", element: <QuestionsPage /> },
      { path: "applications", element: <ApplicationsPage /> },
      { path: "applications/:jobId", element: <ApplicationDetailPage /> },
      { path: "inbox", element: <InboxPage /> },
      { path: "jobs", element: <JobsPage /> },
      { path: "settings", element: <SettingsPage /> },
    ],
  },
];
