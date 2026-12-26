import { createClient, type Client } from "@libsql/client";

import { getServerEnv } from "@/lib/env";

let client: Client | undefined;

/** Vercelのビルド時には接続せず、最初のDB操作時にだけ初期化する。 */
export function getDatabaseClient(): Client {
  if (!client) {
    const env = getServerEnv();
    client = createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN });
  }
  return client;
}
