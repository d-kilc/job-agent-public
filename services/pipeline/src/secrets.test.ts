import { describe, expect, it, vi } from "vitest";
import { createSecretReader } from "./secrets.ts";

describe("secret reader", () => {
  it("reads once per container and never returns an empty key", async () => {
    const send = vi.fn(() => Promise.resolve({ SecretString: " sk-test \n" }));
    const read = createSecretReader({ send } as never);
    expect(await read("job-agent/anthropic-api-key")).toBe("sk-test");
    expect(await read("job-agent/anthropic-api-key")).toBe("sk-test");
    expect(send).toHaveBeenCalledTimes(1);

    for (const SecretString of ["", "unset"]) {
      const unset = createSecretReader({ send: () => Promise.resolve({ SecretString }) } as never);
      await expect(unset("x")).rejects.toThrow(/put-secret-value/);
    }
  });

  it("refuses a key with control characters instead of sending a broken header", async () => {
    for (const SecretString of ["sk-ant-abc\u001b[Cdef", "sk-ant-a b", "sk-ant-é"]) {
      const read = createSecretReader({ send: () => Promise.resolve({ SecretString }) } as never);
      const failure = read("job-agent/anthropic-api-key");
      await expect(failure).rejects.toThrow(/control or non-ASCII characters/);
      await expect(failure).rejects.not.toThrow(/sk-ant/);
    }
  });

  it("does not cache a failed read", async () => {
    let calls = 0;
    const read = createSecretReader({
      send: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new Error("throttled"))
          : Promise.resolve({ SecretString: "k" });
      },
    } as never);
    await expect(read("x")).rejects.toThrow("throttled");
    expect(await read("x")).toBe("k");
  });
});
