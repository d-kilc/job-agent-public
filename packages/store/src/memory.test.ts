import { describe } from "vitest";
import { createMemoryStore } from "./memory.ts";
import { storeContract } from "./store-contract.ts";

describe("memory store", () => {
  storeContract(() => createMemoryStore());
});
