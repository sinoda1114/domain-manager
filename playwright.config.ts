import { scryptSync } from "node:crypto";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

import { ADMIN_PASSWORD } from "./e2e/admin";

const APP_PORT = 3210;
const MOCK_PORT = 4910;
const APP_URL = `http://localhost:${APP_PORT}`;
const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}`;
const salt = Buffer.from("e2e-salt");
const passwordHash = ["scrypt", 1024, 8, 1, salt.toString("base64url"), scryptSync(ADMIN_PASSWORD, salt, 32, { N: 1024 }).toString("base64url")].join("$");

// 本番ビルドを、模擬の外部サービス (e2e/mock/services.mjs) につないで動かす。外部には接続しない。
// ここで渡す環境変数は .env.local より優先されるため、手元の本番用の接続先は使われない。
export default defineConfig({
  testDir: "./e2e",
  forbidOnly: !!process.env.CI,
  // 1 つの模擬サービスを共有し、状態を順に変えていくため
  workers: 1,
  reporter: [["list"], ["html", { open: "never" }]],
  use: { ...devices["Desktop Chrome"], baseURL: APP_URL, locale: "ja-JP", trace: "retain-on-failure" },
  webServer: [
    { command: "node e2e/mock/services.mjs", url: `${MOCK_URL}/health`, env: { MOCK_PORT: String(MOCK_PORT) } },
    {
      command: `pnpm build && pnpm start --port ${APP_PORT}`,
      url: `${APP_URL}/login`,
      timeout: 240_000,
      env: {
        ADMIN_PASSWORD_HASH: passwordHash,
        AUTH_SECRET: "e2e-secret-e2e-secret-e2e-secret-e2e",
        CLOUDFLARE_ACCOUNT_ID: "account",
        CLOUDFLARE_API_TOKEN: "e2e",
        CLOUDFLARE_ZONE_ID: "0".repeat(32),
        CRON_SECRET: "",
        GEMINI_API_KEY: "",
        GITHUB_TOKEN: "",
        GOOGLE_ALLOWED_EMAIL: "",
        GOOGLE_CLIENT_ID: "",
        GOOGLE_CLIENT_SECRET: "",
        MOCK_URL,
        NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.resolve("e2e/mock/google-fonts.cjs"),
        NEXT_TELEMETRY_DISABLED: "1",
        NODE_OPTIONS: `--require ${JSON.stringify(path.resolve("e2e/mock/block-external.cjs"))}`,
        ROOT_DOMAIN: "shinodev.com",
        TURSO_AUTH_TOKEN: "e2e",
        TURSO_DATABASE_URL: `libsql://127.0.0.1:${MOCK_PORT}?tls=0`,
        VERCEL_TEAM_ID: "team",
        VERCEL_TOKEN: "e2e",
      },
    },
  ],
});
