import { z } from "zod";

/** Every applicant tracking system the project knows how to recognise. */
export const AtsKind = z.enum(["greenhouse", "lever", "ashby", "workday", "unknown"]);
export type AtsKind = z.infer<typeof AtsKind>;

/** ATSes with a public job-board API that discovery polls. See docs/ats.md. */
export const DiscoveryAts = AtsKind.extract(["greenhouse", "lever", "ashby"]);
export type DiscoveryAts = z.infer<typeof DiscoveryAts>;
