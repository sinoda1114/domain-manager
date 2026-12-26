// E2E で使う外部サービスの代わり。Turso (HTTP の /v2/pipeline) と、Cloudflare・Vercel・公開 DNS に答える。
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";

import { FakeProviders } from "../../test/support/fake-providers.mjs";

const db = new DatabaseSync(":memory:");
for (const file of readdirSync("db/migrations").sort()) db.exec(readFileSync(`db/migrations/${file}`, "utf8"));
const providers = new FakeProviders();

function toHranaValue(value) {
  if (value === null) return { type: "null" };
  if (typeof value === "number") return { type: "integer", value: String(value) };
  return { type: "text", value };
}

function fromHranaValue({ type, value }) {
  if (type === "null") return null;
  return type === "integer" ? Number(value) : value;
}

// 1 回の要求の中で使い回す SQL。store_sql で預かり、sql_id で参照される
let storedSql = new Map();

function execute({ sql, sql_id: sqlId, args = [] }) {
  const statement = db.prepare(sql ?? storedSql.get(sqlId));
  const values = args.map(fromHranaValue);
  const names = statement.columns().map((column) => column.name);
  if (names.length === 0) {
    const { changes } = statement.run(...values);
    return { cols: [], rows: [], affected_row_count: Number(changes), last_insert_rowid: null };
  }
  return {
    cols: names.map((name) => ({ name, decltype: null })),
    rows: statement.all(...values).map((row) => names.map((name) => toHranaValue(row[name]))),
    affected_row_count: 0,
    last_insert_rowid: null,
  };
}

function executeBatch({ steps }) {
  const results = [];
  const errors = [];
  const isMet = (condition) => {
    if (!condition) return true;
    if (condition.type === "ok") return Boolean(results[condition.step]);
    if (condition.type === "error") return Boolean(errors[condition.step]);
    if (condition.type === "not") return !isMet(condition.cond);
    if (condition.type === "and") return condition.conds.every(isMet);
    if (condition.type === "or") return condition.conds.some(isMet);
    if (condition.type === "is_autocommit") return !db.isTransaction;
    throw new Error(`未対応の条件です: ${condition.type}`);
  };
  steps.forEach((step, index) => {
    results[index] = null;
    errors[index] = null;
    if (!isMet(step.condition)) return;
    try {
      results[index] = execute(step.stmt);
    } catch (error) {
      errors[index] = { message: String(error) };
    }
  });
  return { step_results: results, step_errors: errors };
}

function answer(request) {
  try {
    if (request.type === "close") return { type: "ok", response: { type: "close" } };
    if (request.type === "store_sql") {
      storedSql.set(request.sql_id, request.sql);
      return { type: "ok", response: { type: "store_sql" } };
    }
    if (request.type === "execute") return { type: "ok", response: { type: "execute", result: execute(request.stmt) } };
    if (request.type === "batch") return { type: "ok", response: { type: "batch", result: executeBatch(request.batch) } };
    throw new Error(`未対応の要求です: ${request.type}`);
  } catch (error) {
    console.error("[mock turso]", error);
    return { type: "error", error: { message: String(error) } };
  }
}

createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const reply = (status, text) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(text);
  };

  if (req.url === "/health") return reply(200, "{}");
  if (req.url === "/v2/pipeline") {
    storedSql = new Map();
    return reply(200, JSON.stringify({ baton: null, base_url: null, results: JSON.parse(body).requests.map(answer) }));
  }
  if (req.url.startsWith("/external/")) {
    try {
      const response = await providers.fetch(`https://${req.url.slice("/external/".length)}`, { method: req.method, body: body || undefined });
      return reply(response.status, await response.text());
    } catch (error) {
      console.error("[mock providers]", error);
      return reply(501, "{}");
    }
  }
  return reply(404, "{}");
}).listen(Number(process.env.MOCK_PORT), "127.0.0.1");
