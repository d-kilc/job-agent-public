import { z } from "zod";
import { DiscoveryAts } from "./ats.ts";

/** A target employer whose public job board discovery polls. Lives in config/companies.yaml. */
export const Company = z.object({
  name: z.string().min(1),
  ats: DiscoveryAts,
  /** Greenhouse board token, Lever site name or Ashby job-board name: the path segment of the board URL. */
  token: z.string().regex(/^[A-Za-z0-9._-]+$/, "must be the board's URL path segment"),
  /** Some Greenhouse and Lever boards are hosted in the EU under different hostnames (docs/ats.md). */
  region: z.enum(["us", "eu"]).default("us"),
  priority: z.enum(["high", "normal", "low"]).default("normal"),
  enabled: z.boolean().default(true),
  notes: z.string().optional(),
});
export type Company = z.infer<typeof Company>;

export const CompanyList = z
  .object({
    version: z.literal(1),
    companies: z.array(Company),
  })
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.companies.forEach((company, index) => {
      const key = `${company.ats}:${company.token.toLowerCase()}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          message: `duplicate company ${key}`,
          path: ["companies", index, "token"],
        });
      }
      seen.add(key);
    });
  });
export type CompanyList = z.infer<typeof CompanyList>;
