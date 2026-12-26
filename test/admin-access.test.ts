import { describe, expect, it } from "vitest";

import { setupApp } from "./support/app";

const app = setupApp();
const routes = {
  drafts: async () => (await import("@/app/api/domains/drafts/route")).POST,
  execute: async () => (await import("@/app/api/domains/execute/route")).POST,
  delete: async () => (await import("@/app/api/domains/delete/route")).POST,
  refresh: async () => (await import("@/app/api/domains/refresh/route")).POST,
  schedule: async () => (await import("@/app/api/domains/schedule/route")).PATCH,
  name: async () => (await import("@/app/api/domains/name/route")).PATCH,
  suggestions: async () => (await import("@/app/api/domains/suggestions/route")).POST,
};
const names = Object.keys(routes) as Array<keyof typeof routes>;

describe("管理者だけが操作できる", () => {
  it.each(names)("%s: ログインしていなければ断る", async (name) => {
    app.signOut();
    expect((await app.call(await routes[name](), {})).status).toBe(401);
  });

  it.each(names)("%s: 別のサブドメインの画面からの要求を断る", async (name) => {
    const handler = await routes[name]();
    expect((await app.call(handler, {}, { "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await app.call(handler, {}, { origin: "https://demo.shinodev.com", host: "domains.shinodev.com" })).status).toBe(403);
    expect((await app.call(handler, {}, { origin: "null", host: "domains.shinodev.com" })).status).toBe(403);
  });

  it.each(names)("%s: この画面からの要求は通す", async (name) => {
    const handler = await routes[name]();
    expect((await app.call(handler, {}, { "sec-fetch-site": "same-origin" })).status).toBe(400);
    expect((await app.call(handler, {}, { origin: "https://domains.shinodev.com", host: "domains.shinodev.com" })).status).toBe(400);
  });
});
