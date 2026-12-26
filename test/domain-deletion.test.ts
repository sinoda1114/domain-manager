import { describe, expect, it } from "vitest";

import { setupApp } from "./support/app";

const app = setupApp();
const PAST = "2026-01-01T00:00:00.000Z";
const FUTURE = "2999-01-01T00:00:00.000Z";
type Provider = "vercel" | "cloudflare_pages" | "cloudflare_workers";

async function published(provider: Provider = "vercel", label = "demo") {
  const domain = await app.createDraft(provider, label);
  expect((await app.execute(domain)).status).toBe(200);
  app.providers.writes = [];
  return domain;
}

describe("手動の削除", () => {
  it.each(["vercel", "cloudflare_pages", "cloudflare_workers"] as const)("%s: このツールが作った設定だけを消す", async (provider) => {
    const other = app.providers.addDnsRecord({ name: "other.shinodev.com", content: "other.example.com" });
    app.providers.vercelDomains.add("other.shinodev.com");
    app.providers.pagesDomains.set("other.shinodev.com", "other-id");
    app.providers.workerDomains.set("other-id", "other.shinodev.com");
    const domain = await published(provider);

    expect((await app.remove(domain)).status).toBe(200);
    expect((await app.domainRow(domain.id)).deleted).toBe(true);
    expect([...app.providers.dnsRecords.keys()]).toEqual([other]);
    expect([...app.providers.vercelDomains]).toEqual(["other.shinodev.com"]);
    expect([...app.providers.pagesDomains.keys()]).toEqual(["other.shinodev.com"]);
    expect([...app.providers.workerDomains.values()]).toEqual(["other.shinodev.com"]);
  });

  it.each([
    ["vercel", { content: "somewhere.example.com" }],
    ["vercel", { name: "other.shinodev.com" }],
    ["cloudflare_pages", { content: "somewhere.example.com" }],
  ] as const)("%s: DNS が %o に書き換えられていたら、何も消さない", async (provider, change) => {
    const domain = await published(provider);
    for (const record of app.providers.dnsRecords.values()) Object.assign(record, change);

    expect((await app.remove(domain)).status).toBe(409);
    expect(app.providers.writes).toEqual([]);
    expect((await app.domainRow(domain.id)).deleted).toBe(false);
  });

  it("Vercel が案内する別の CNAME に変えてあっても消せる", async () => {
    const domain = await published();
    for (const record of app.providers.dnsRecords.values()) record.content = "abc123.vercel-dns-017.com";
    expect((await app.remove(domain)).status).toBe(200);
    expect(app.providers.dnsRecords.size).toBe(0);
  });

  it("DNS が別のレコードに置き換えられていたら、何も消さない", async () => {
    const domain = await published();
    app.providers.dnsRecords.clear();
    app.providers.addDnsRecord({ name: domain.fqdn, content: "somewhere.example.com" });
    expect((await app.remove(domain)).status).toBe(409);
    expect(app.providers.writes).toEqual([]);
  });

  it("Workers の割り当てが残っているのに、削除済みにしない", async () => {
    const domain = await published("cloudflare_workers");
    app.providers.workerDomains.clear();
    app.providers.workerDomains.set("someone-else", domain.fqdn);
    expect((await app.remove(domain)).status).toBe(409);
    expect([...app.providers.workerDomains.values()]).toEqual([domain.fqdn]);
    expect((await app.domainRow(domain.id)).deleted).toBe(false);
  });

  it("同じ割り当てのまま別の Worker へ移したドメインは消さない", async () => {
    const domain = await published("cloudflare_workers");
    const [id] = app.providers.workerDomains.keys();
    app.providers.workerServices.set(id, "another-worker");
    expect((await app.remove(domain)).status).toBe(409);
    expect([...app.providers.workerDomains.values()]).toEqual([domain.fqdn]);
    expect((await app.domainRow(domain.id)).deleted).toBe(false);
  });

  it("DNS の削除に失敗しても、再試行で最後まで消せる", async () => {
    const domain = await published();
    app.providers.failures.add("DELETE api.cloudflare.com");
    expect((await app.remove(domain)).status).toBe(502);
    expect((await app.domainRow(domain.id)).deleted).toBe(false);

    app.providers.failures.clear();
    expect((await app.remove(domain)).status).toBe(200);
    expect(app.providers.dnsRecords.size).toBe(0);
  });

  it.each(["vercel", "cloudflare_pages", "cloudflare_workers"] as const)("%s: 反映前の下書きは、外部に触れずに消せる", async (provider) => {
    const domain = await app.createDraft(provider);
    app.providers.addDnsRecord({ name: domain.fqdn, content: "somewhere.example.com" });
    expect((await app.remove(domain)).status).toBe(200);
    expect(app.providers.writes).toEqual([]);
    expect((await app.domainRow(domain.id)).deleted).toBe(true);
  });

  it.each(["vercel", "cloudflare_pages", "cloudflare_workers"] as const)("%s: 反映に失敗し、外部に何も残っていなければ記録を消せる", async (provider) => {
    const domain = await app.createDraft(provider);
    await app.setDomain(domain.id, { status: "Failed" });
    expect((await app.remove(domain)).status).toBe(200);
    expect(app.providers.writes).toEqual([]);
  });

  it.each([
    ["vercel", () => app.providers.vercelDomains.add("demo.shinodev.com")],
    ["cloudflare_pages", () => app.providers.pagesDomains.set("demo.shinodev.com", "left")],
    ["cloudflare_workers", () => app.providers.workerDomains.set("left", "demo.shinodev.com")],
    ["vercel", () => app.providers.addDnsRecord({ name: "demo.shinodev.com", content: "cname.vercel-dns.com" })],
  ] as const)("%s: 反映に失敗し、外部に設定が残っていれば何も消さない", async (provider, leave) => {
    const domain = await app.createDraft(provider);
    await app.setDomain(domain.id, { status: "Failed" });
    leave();
    expect((await app.remove(domain)).status).toBe(409);
    expect(app.providers.writes).toEqual([]);
    expect((await app.domainRow(domain.id)).deleted).toBe(false);
  });

  it("確認文が違えば、何も消さない", async () => {
    const domain = await published();
    expect((await app.remove({ ...domain, fqdn: "other.shinodev.com" })).status).toBe(400);
    expect(app.providers.writes).toEqual([]);
  });

  it("削除が二重に進んでも、再登録した後の公開先を消さない", async () => {
    const domain = await published();
    let finishFirst = () => {};
    let reached = () => {};
    const waiting = new Promise<void>((resolve) => { reached = resolve; });
    app.providers.beforeWrite = () => new Promise<void>((resolve) => { finishFirst = resolve; reached(); });
    const first = app.remove(domain);
    await waiting;
    app.providers.beforeWrite = undefined;

    expect((await app.remove(domain)).status).toBe(409);
    expect(await app.createDraft()).toBeUndefined();
    finishFirst();
    expect((await first).status).toBe(200);
    const again = await app.createDraft();
    expect((await app.execute(again)).status).toBe(200);
    expect([...app.providers.vercelDomains]).toEqual([again.fqdn]);
  });

  it("途中で止まった削除は、10 分たてばやり直せる", async () => {
    const domain = await published();
    await app.setDomain(domain.id, { status: "Deleting" });
    expect((await app.remove(domain)).status).toBe(409);
    await app.db.execute("UPDATE domains SET updated_at = datetime('now', '-11 minutes')");
    expect((await app.remove(domain)).status).toBe(200);
  });

  it("削除できなかったら、元の状態に戻す", async () => {
    const domain = await published();
    app.providers.failures.add("DELETE api.vercel.com");
    expect((await app.remove(domain)).status).toBe(502);
    expect((await app.domainRow(domain.id)).status).toBe("DNS Pending");
  });

  it("反映中になったドメインを、削除済みにしない", async () => {
    const domain = await app.createDraft("cloudflare_pages");
    const { markDomainDeleted } = await import("@/infrastructure/db/domain-repository");
    await app.setDomain(domain.id, { status: "Executing" });
    await expect(markDomainDeleted(domain.id)).rejects.toThrow("domain_busy");
    expect(await app.domainRow(domain.id)).toEqual({ status: "Executing", deleted: false });
  });
});

describe("期限切れの自動削除", () => {
  it("期限を過ぎたドメインだけを消す", async () => {
    const expired = await published("vercel", "expired");
    const later = await published("vercel", "later");
    const unlimited = await published("cloudflare_pages", "unlimited");
    await app.setDomain(expired.id, { deleteAt: PAST });
    await app.setDomain(later.id, { deleteAt: FUTURE });

    expect(await (await app.runCron()).json()).toMatchObject({ expired: 1, deleted: 1 });
    expect((await app.domainRow(expired.id)).deleted).toBe(true);
    expect((await app.domainRow(later.id)).deleted).toBe(false);
    expect((await app.domainRow(unlimited.id)).deleted).toBe(false);
    expect([...app.providers.dnsRecords.values()].map((record) => record.name)).toEqual([later.fqdn, unlimited.fqdn]);
    expect([...app.providers.vercelDomains]).toEqual([later.fqdn]);
  });

  it.each(["Failed", "Executing"])("%s のドメインは、期限を過ぎても消さない", async (status) => {
    const domain = await published();
    await app.setDomain(domain.id, { status, deleteAt: PAST });
    expect(await (await app.runCron()).json()).toMatchObject({ expired: 0, deleted: 0 });
    expect(app.providers.writes).toEqual([]);
  });

  it("消せなかったら削除失敗にして、理由を記録に残す", async () => {
    const domain = await published();
    await app.setDomain(domain.id, { deleteAt: PAST });
    app.providers.failures.add("DELETE api.vercel.com");
    expect(await (await app.runCron()).json()).toMatchObject({ expired: 1, deleted: 0 });
    expect(await app.domainRow(domain.id)).toEqual({ status: "Deletion Failed", deleted: false });
    expect(console.error).toHaveBeenCalledWith("domain_delete_failed", domain.fqdn, "vercel_delete_failed");
  });

  it("合言葉が違えば動かない", async () => {
    const domain = await published();
    await app.setDomain(domain.id, { deleteAt: PAST });
    expect((await app.runCron("wrong")).status).toBe(401);
    expect(app.providers.writes).toEqual([]);
  });
});
