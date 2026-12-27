import { describe, expect, it } from "vitest";
import { detectAts } from "./detect.ts";

const uuid = "8fb1615c-34bf-47c4-a1d1-b7b2f836bbd3";

describe("detectAts", () => {
  it.each([
    [
      "https://job-boards.greenhouse.io/acme/jobs/4012345",
      { ats: "greenhouse", token: "acme", jobId: "4012345", region: "us" },
    ],
    [
      "https://boards.greenhouse.io/acme/jobs/4012345?gh_src=abc",
      { ats: "greenhouse", token: "acme", jobId: "4012345", region: "us" },
    ],
    [
      "https://job-boards.eu.greenhouse.io/acme/jobs/4012345",
      { ats: "greenhouse", token: "acme", jobId: "4012345", region: "eu" },
    ],
    [
      "https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345",
      { ats: "greenhouse", token: "acme", jobId: "4012345", region: "us" },
    ],
    [
      "https://job-boards.greenhouse.io/acme",
      { ats: "greenhouse", token: "acme", jobId: null, region: "us" },
    ],
    [
      "https://www.acme.com/careers/open-roles?gh_jid=4012345",
      { ats: "greenhouse", token: null, jobId: "4012345", region: "us" },
    ],
    [
      `https://jobs.lever.co/acme/${uuid}/apply`,
      { ats: "lever", token: "acme", jobId: uuid, region: "us" },
    ],
    [
      `https://jobs.eu.lever.co/acme/${uuid}`,
      { ats: "lever", token: "acme", jobId: uuid, region: "eu" },
    ],
    [
      `https://jobs.ashbyhq.com/acme/${uuid}/application`,
      { ats: "ashby", token: "acme", jobId: uuid, region: "us" },
    ],
    [
      `https://acme.com/jobs?ashby_jid=${uuid}`,
      { ats: "ashby", token: null, jobId: uuid, region: "us" },
    ],
    [
      "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Denver/Engineer_R12345",
      { ats: "workday", token: "acme", jobId: null, region: "us" },
    ],
  ])("recognises %s", (url, expected) => {
    expect(detectAts(url)).toEqual(expected);
  });

  it.each(["https://www.acme.com/careers", "not a url", ""])("returns unknown for %j", (url) => {
    expect(detectAts(url).ats).toBe("unknown");
  });
});
