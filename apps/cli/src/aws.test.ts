import { describe, expect, it } from "vitest";
import {
  AWS_HELP,
  BUCKET_HELP,
  TABLE_HELP,
  resolveBucket,
  resolveTable,
  withAwsHelp,
} from "./aws.ts";

describe("resolveBucket", () => {
  it("prefers the flag, then the environment, then the stack output", async () => {
    const lookup = () => Promise.resolve("from-stack");
    expect(await resolveBucket("flag", { JA_BUCKET: "env" }, lookup)).toBe("flag");
    expect(await resolveBucket(undefined, { JA_BUCKET: "env" }, lookup)).toBe("env");
    expect(await resolveBucket(undefined, { JA_BUCKET: " " }, lookup)).toBe("from-stack");
  });

  it("explains what to do when nothing names a bucket", async () => {
    await expect(resolveBucket(undefined, {}, () => Promise.resolve(null))).rejects.toThrow(
      BUCKET_HELP,
    );
  });
});

describe("resolveTable", () => {
  it("prefers the flag, then JA_TABLE, then the TableName output", async () => {
    const lookup = (_stack: string, key: string) =>
      Promise.resolve(key === "TableName" ? "tbl" : null);
    expect(await resolveTable("flag", { JA_TABLE: "env" }, lookup)).toBe("flag");
    expect(await resolveTable(undefined, { JA_TABLE: "env" }, lookup)).toBe("env");
    expect(await resolveTable(undefined, {}, lookup)).toBe("tbl");
    await expect(resolveTable(undefined, {}, () => Promise.resolve(null))).rejects.toThrow(
      TABLE_HELP,
    );
  });
});

describe("withAwsHelp", () => {
  it("replaces the SDK's credentials error with advice and leaves other errors alone", async () => {
    const noCreds = Object.assign(new Error("Could not load credentials"), {
      name: "CredentialsProviderError",
    });
    await expect(withAwsHelp(() => Promise.reject(noCreds))).rejects.toThrow(AWS_HELP);
    await expect(withAwsHelp(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await withAwsHelp(() => Promise.resolve(1))).toBe(1);
  });
});
