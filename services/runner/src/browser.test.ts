import { describe, expect, it } from "vitest";
import { isSubmissionRequest } from "./browser.ts";

const request = (method: string, url: string) => ({ method: () => method, url: () => url });

describe("isSubmissionRequest (the dry-run block)", () => {
  it("aborts every POST to the ATS and its subdomains, nothing else", () => {
    const hosts = ["greenhouse.io"];
    expect(
      isSubmissionRequest(request("POST", "https://boards.greenhouse.io/acme/jobs/1"), hosts),
    ).toBe(true);
    expect(
      isSubmissionRequest(
        request("POST", "https://job-boards.eu.greenhouse.io/acme/jobs/1"),
        hosts,
      ),
    ).toBe(true);
    expect(
      isSubmissionRequest(request("GET", "https://boards.greenhouse.io/acme/jobs/1"), hosts),
    ).toBe(false);
    expect(isSubmissionRequest(request("POST", "https://greenhouse.io.example.com/x"), hosts)).toBe(
      false,
    );
    expect(
      isSubmissionRequest(request("POST", "https://www.google.com/recaptcha/api2"), hosts),
    ).toBe(false);
    expect(isSubmissionRequest(request("POST", "not a url"), hosts)).toBe(false);
  });
});
