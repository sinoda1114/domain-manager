import { describe, expect, it, vi } from "vitest";

import { setupApp } from "./support/app";

const app = setupApp();

describe("サブドメインの反映", () => {
  it("Vercel へ反映すると、DNS と公開先に登録して反映確認中になる", async () => {
    const domain = await app.createDraft();
    expect(await app.execute(domain)).toEqual({ status: 200, body: { ok: true, status: "DNS Pending" } });
    expect([...app.providers.vercelDomains]).toEqual(["demo.shinodev.com"]);
    expect([...app.providers.dnsRecords.values()]).toMatchObject([{ name: "demo.shinodev.com", content: "cname.vercel-dns.com" }]);
    expect(await app.domainRow(domain.id)).toEqual({ status: "DNS Pending", deleted: false });
  });

  it("他で使っている DNS があれば、何も変えずに止まる", async () => {
    app.providers.addDnsRecord({ name: "demo.shinodev.com", content: "somewhere.example.com" });
    const domain = await app.createDraft();
    expect((await app.execute(domain)).status).toBe(409);
    expect(app.providers.writes).toEqual([]);
    expect((await app.domainRow(domain.id)).status).toBe("Draft");
  });

  it("事前確認の間に削除された下書きは、反映しない", async () => {
    const domain = await app.createDraft("cloudflare_pages");
    const { reserveExecution } = await import("@/infrastructure/db/domain-repository");
    expect((await app.remove(domain)).status).toBe(200);
    expect(await reserveExecution(domain.id, crypto.randomUUID())).toBe(false);
    expect((await app.db.execute("SELECT 1 FROM operations WHERE status = 'running'")).rows).toEqual([]);
  });

  it("公開先への登録に失敗したら、作った DNS を取り消す", async () => {
    app.providers.failures.add("POST api.vercel.com");
    const domain = await app.createDraft();
    expect((await app.execute(domain)).status).toBe(502);
    expect(app.providers.dnsRecords.size).toBe(0);
    expect((await app.domainRow(domain.id)).status).toBe("Failed");
  });

  it("一度削除した名前を、もう一度登録して削除できる", async () => {
    const first = await app.createDraft();
    await app.execute(first);
    expect((await app.remove(first)).status).toBe(200);

    const second = await app.createDraft();
    expect((await app.execute(second)).status).toBe(200);
    expect(app.providers.dnsRecords.size).toBe(1);
    expect((await app.remove(second)).status).toBe(200);
    expect(app.providers.vercelDomains.size).toBe(0);
    expect(app.providers.dnsRecords.size).toBe(0);
  });

  it("前の削除処理が遅れて終わっても、再登録したドメインの所有情報を消さない", async () => {
    const { listOwnedManagedResources, markManagedResourceDeleted } = await import("@/infrastructure/db/domain-repository");
    const first = await app.createDraft();
    await app.execute(first);
    const staleResources = await listOwnedManagedResources(first.id);
    await app.remove(first);
    const second = await app.createDraft();
    await app.execute(second);

    for (const resource of staleResources) await markManagedResourceDeleted(resource.id);
    expect((await listOwnedManagedResources(second.id)).map((resource) => resource.resourceType).sort()).toEqual(["custom_domain", "dns_record"]);
  });

  it("反映後の状態の保存に失敗しても、公開中の DNS を消さない", async () => {
    const verification = await import("@/lib/domain-verification");
    vi.spyOn(verification, "verifyPublicDomain").mockResolvedValue("Active");
    const domain = await app.createDraft();
    await app.db.execute("CREATE TRIGGER fail_active BEFORE UPDATE ON domains WHEN NEW.status = 'Active' BEGIN SELECT RAISE(ABORT, 'db down'); END");
    expect((await app.execute(domain)).status).toBe(200);
    expect(app.providers.dnsRecords.size).toBe(1);
    expect((await app.domainRow(domain.id)).status).toBe("DNS Pending");
  });

  it("Pages のプロジェクトが 10 件を超えても、すべて公開先に選べる", async () => {
    app.providers.pagesProjects = Array.from({ length: 23 }, (_, index) => ({ id: `pages-${index}`, name: `site-${index}`, subdomain: `site-${index}.pages.dev` }));
    const { listProviderTargets } = await import("@/infrastructure/providers/targets");
    const pages = (await listProviderTargets()).filter((target) => target.provider === "cloudflare_pages");
    expect(pages.map((target) => target.name)).toEqual(app.providers.pagesProjects.map((project) => project.name));
  });
});

describe("状態の再確認", () => {
  it("確認中に自動削除が始まったら、削除中の状態を上書きしない", async () => {
    const domain = await app.createDraft();
    await app.setDomain(domain.id, { status: "Deleting" });
    const { updateDomainVerification } = await import("@/infrastructure/db/domain-repository");
    await updateDomainVerification(domain.id, "SSL Pending");
    expect((await app.domainRow(domain.id)).status).toBe("Deleting");
  });

  it("反映に失敗したドメインは、再確認しても反映中に変わらない", async () => {
    const domain = await app.createDraft();
    await app.setDomain(domain.id, { status: "Failed" });
    const { POST } = await import("@/app/api/domains/refresh/route");
    expect((await app.call(POST, { domainId: domain.id })).status).toBe(409);
    expect((await app.domainRow(domain.id)).status).toBe("Failed");
  });
});
