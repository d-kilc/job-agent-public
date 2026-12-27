import { UserManager, WebStorageStateStore } from "oidc-client-ts";
import { beforeEach, describe, expect, it } from "vitest";
import { dropStaleCallback } from "./stale-callback.ts";

const stateStore = new WebStorageStateStore({ store: window.localStorage });
const userManager = new UserManager({
  authority: "https://login.example.com",
  client_id: "client1",
  redirect_uri: "https://app.example.com/",
  stateStore,
});
const open = (path: string) => {
  window.history.replaceState({}, "", path);
};

describe("dropStaleCallback", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  it("drops a callback with no matching sign-in, once a minute at most", async () => {
    open("/?code=c1&state=used");
    await dropStaleCallback(userManager, () => 1_000_000);
    expect(window.location.search).toBe("");

    open("/?code=c2&state=used");
    await dropStaleCallback(userManager, () => 1_010_000);
    expect(window.location.search).toBe("?code=c2&state=used");
    await dropStaleCallback(userManager, () => 1_070_000);
    expect(window.location.search).toBe("");
  });

  it("leaves a real callback, and ordinary addresses, alone", async () => {
    await stateStore.set("fresh", "{}");
    open("/?code=c1&state=fresh");
    await dropStaleCallback(userManager);
    expect(window.location.search).toBe("?code=c1&state=fresh");

    open("/applications?status=approved");
    await dropStaleCallback(userManager);
    expect(window.location.search).toBe("?status=approved");
  });
});
