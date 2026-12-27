import { describe, expect, it } from "vitest";
import { countryForPhone, greenhouseAdapter, hostedUrl, keyOfElementId } from "./greenhouse.ts";

describe("hostedUrl", () => {
  it("sends every Greenhouse URL shape to the hosted job page, and leaves others alone", () => {
    expect(hostedUrl("https://boards.greenhouse.io/acme/jobs/4012345#app")).toBe(
      "https://job-boards.greenhouse.io/acme/jobs/4012345",
    );
    expect(hostedUrl("https://job-boards.greenhouse.io/acme/jobs/4012345")).toBe(
      "https://job-boards.greenhouse.io/acme/jobs/4012345",
    );
    expect(hostedUrl("https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345")).toBe(
      "https://job-boards.greenhouse.io/acme/jobs/4012345",
    );
    expect(hostedUrl("https://boards.eu.greenhouse.io/acme/jobs/7")).toBe(
      "https://job-boards.eu.greenhouse.io/acme/jobs/7",
    );
    expect(hostedUrl("http://127.0.0.1:4321/acme/jobs/1")).toBe(
      "http://127.0.0.1:4321/acme/jobs/1",
    );
    expect(greenhouseAdapter.canHandle("https://jobs.lever.co/acme/1/apply")).toBe(false);
    expect(greenhouseAdapter.canHandle("https://boards.greenhouse.io/acme/jobs/1")).toBe(true);
  });
});

describe("countryForPhone", () => {
  it("derives the picker's country from the dial code (+1 is read as the United States)", () => {
    expect(countryForPhone("+1 303 555 0100")).toBe("United States");
    expect(countryForPhone("+44 20 7946 0958")).toBe("United Kingdom");
    expect(countryForPhone("+353 1 234 5678")).toBe("Ireland");
    expect(countryForPhone("303 555 0100")).toBeNull();
    expect(countryForPhone("+999 1")).toBeNull();
  });
});

describe("keyOfElementId", () => {
  it("reports the API key for an element whose id differs, and passes other ids through", () => {
    expect(keyOfElementId("candidate-location")).toBe("location");
    expect(keyOfElementId("question_2")).toBe("question_2");
  });
});
