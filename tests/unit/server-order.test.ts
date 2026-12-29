import { expect, it } from "vitest";
import { sidebarProfiles } from "../../src/renderer/features/connections/server-order";

it("projects the saved library without mutating it or leaking hidden matches", () => {
  const defaults = { host: "demo.local", port: 22, username: "Alex", authentication: "password" as const,
    keyFilename: null, hasSavedSecret: false };
  const profiles = ["old", "used", "hidden", "recent", "new"].map((name) =>
    ({ ...defaults, name, id: name, hiddenFromSidebar: name === "hidden",
      ...(["used", "recent", "hidden"].includes(name) ?
        { lastConnectedAt: name === "used" ? 1 : 2 } : {}),
    }));
  const names = (text: string) => sidebarProfiles(profiles, text).map((p) => p.name);
  expect(names("")).toEqual(["recent", "used", "new", "old"]);
  expect(names(" ALEX@demo.local:22 ")).toEqual(names(""));
  expect(names("HiDDen")).toEqual([]);
  expect(names("NeW")).toEqual(["new"]);
  expect(profiles[0]?.name).toBe("old");
});
