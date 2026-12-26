import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, vi } from "vitest";

import { FakeProviders, ZONE_ID } from "./fake-providers.mjs";

const CRON_SECRET = "test-cron-secret";
const APP_ORIGIN = "https://domains.shinodev.com";

const state = vi.hoisted(() => ({ client: undefined as unknown, signedIn: true }));
vi.mock("@/infrastructure/db/client", () => ({ getDatabaseClient: () => state.client }));
vi.mock("@/lib/google-auth", () => ({ isGoogleAuthRequired: () => true, isGoogleAdmin: async () => state.signedIn }));

type Method = (request: Request) => Promise<Response>;
type Provider = "vercel" | "cloudflare_pages" | "cloudflare_workers";
const targetIds: Record<Provider, string> = { vercel: "prj_1", cloudflare_pages: "pages-1", cloudflare_workers: "edge-worker" };

/** 一時ファイルの DB と模擬の外部 API で、API の処理を実物のまま動かす。 */
export function setupApp() {
  const app = { providers: new FakeProviders(), db: undefined as unknown as Client };
  let directory = "";

  beforeEach(async () => {
    directory = mkdtempSync(path.join(tmpdir(), "domain-manager-"));
    app.db = createClient({ url: `file:${path.join(directory, "test.db")}` });
    for (const file of readdirSync("db/migrations").sort()) await app.db.executeMultiple(readFileSync(path.join("db/migrations", file), "utf8"));
    app.providers = new FakeProviders();
    state.client = app.db;
    state.signedIn = true;
    vi.stubEnv("ROOT_DOMAIN", "shinodev.com");
    vi.stubEnv("TURSO_DATABASE_URL", "libsql://unused.invalid");
    vi.stubEnv("TURSO_AUTH_TOKEN", "unused");
    vi.stubEnv("ADMIN_PASSWORD_HASH", "scrypt$unused");
    vi.stubEnv("AUTH_SECRET", "x".repeat(32));
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "unused");
    vi.stubEnv("CLOUDFLARE_ZONE_ID", ZONE_ID);
    vi.stubEnv("VERCEL_TOKEN", "unused");
    vi.stubEnv("VERCEL_TEAM_ID", "team");
    vi.stubEnv("CRON_SECRET", CRON_SECRET);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { POST: deleteRoute } = await import("@/app/api/domains/delete/route");
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      // Cron は自分自身の削除 API を HTTP で呼ぶ
      if (String(input) === `${APP_ORIGIN}/api/domains/delete`) return deleteRoute(new Request(input, init));
      return app.providers.fetch(input, init);
    });
  });
  afterEach(() => {
    app.db.close();
    rmSync(directory, { recursive: true, force: true });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const call = async (handler: Method, body: unknown, headers: Record<string, string> = {}) => {
    const response = await handler(new Request(`${APP_ORIGIN}/api`, { method: "POST", headers, body: JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };

  return Object.assign(app, {
    signOut: () => { state.signedIn = false; },
    call,
    createDraft: async (provider: Provider = "vercel", label = "demo", deleteAt: string | null = null) => {
      const { POST } = await import("@/app/api/domains/drafts/route");
      const { body } = await call(POST, { label, displayName: "デモ", provider, targetId: targetIds[provider], deleteAt });
      return body.domain as { id: string; fqdn: string };
    },
    execute: async (domain: { id: string; fqdn: string }) => {
      const { POST } = await import("@/app/api/domains/execute/route");
      return call(POST, { domainId: domain.id, confirmation: `${domain.fqdn} を反映` });
    },
    remove: async (domain: { id: string; fqdn: string }) => {
      const { POST } = await import("@/app/api/domains/delete/route");
      return call(POST, { domainId: domain.id, confirmation: `${domain.fqdn}を削除` });
    },
    runCron: async (secret = CRON_SECRET) => {
      const { GET } = await import("@/app/api/cron/domain-status/route");
      return GET(new Request(`${APP_ORIGIN}/api/cron/domain-status`, { headers: { authorization: `Bearer ${secret}` } }));
    },
    setDomain: (id: string, values: { status?: string; deleteAt?: string }) => app.db.execute({
      sql: "UPDATE domains SET status = COALESCE(?, status), delete_at = COALESCE(?, delete_at) WHERE id = ?",
      args: [values.status ?? null, values.deleteAt ?? null, id],
    }),
    domainRow: async (id: string) => {
      const { rows } = await app.db.execute({ sql: "SELECT status, deleted_at FROM domains WHERE id = ?", args: [id] });
      return { status: String(rows[0].status), deleted: rows[0].deleted_at !== null };
    },
  });
}
