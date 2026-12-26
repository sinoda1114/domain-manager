import { z } from "zod";

import { claimDomainDeletion, findManagedDomain, listOwnedManagedResources, markDomainDeleted, markDomainDeletionFailed, markManagedResourceDeleted, releaseDomainDeletion } from "@/infrastructure/db/domain-repository";
import { rejectUnlessAdmin } from "@/lib/auth";
import { getProviderEnv, getServerEnv } from "@/lib/env";

const input = z.object({ domainId: z.uuid(), confirmation: z.string().min(1) });

const normalize = (value: unknown) => typeof value === "string" ? value.replace(/\.$/, "").toLowerCase() : "";
// Vercel は cname.vercel-dns.com のほかに、プロジェクト専用の *.vercel-dns-017.com なども案内する。
const isVercelTarget = (content: string) => /(?:^|\.)vercel-dns(?:-\d+)?\.com$/.test(content);

async function findWorkersDomain(fqdn: string, env: ReturnType<typeof getProviderEnv>) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/domains?hostname=${encodeURIComponent(fqdn)}`, {
    headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
    cache: "no-store",
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.success || !Array.isArray(body.result)) throw new Error("workers_check_failed");
  return body.result.find((entry: { hostname?: unknown }) => normalize(entry?.hostname) === normalize(fqdn)) as { id?: unknown; service?: unknown } | undefined;
}

async function assertCloudflareZone(env: ReturnType<typeof getProviderEnv>) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(env.CLOUDFLARE_ZONE_ID)}`, {
    headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
    cache: "no-store",
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.success || normalize(body.result?.name) !== normalize(getServerEnv().ROOT_DOMAIN)) throw new Error("cloudflare_zone_mismatch");
}

async function isVercelDomainMissing(domain: NonNullable<Awaited<ReturnType<typeof findManagedDomain>>>, env: ReturnType<typeof getProviderEnv>) {
  const projectResponse = await fetch(`https://api.vercel.com/v9/projects/${encodeURIComponent(domain.providerTargetId)}?teamId=${encodeURIComponent(env.VERCEL_TEAM_ID)}`, {
    headers: { Authorization: `Bearer ${env.VERCEL_TOKEN}` },
    cache: "no-store",
  });
  const projectBody = await projectResponse.json().catch(() => ({}));
  if (!projectResponse.ok || projectBody.id !== domain.providerTargetId) throw new Error("vercel_project_check_failed");
  const domainResponse = await fetch(`https://api.vercel.com/v9/projects/${encodeURIComponent(domain.providerTargetId)}/domains/${encodeURIComponent(domain.fqdn)}?teamId=${encodeURIComponent(env.VERCEL_TEAM_ID)}`, {
    headers: { Authorization: `Bearer ${env.VERCEL_TOKEN}` },
    cache: "no-store",
  });
  if (domainResponse.status === 404) return true;
  if (!domainResponse.ok) throw new Error("vercel_domain_check_failed");
  return false;
}

async function deleteCloudflareDnsRecord(recordId: string, env: ReturnType<typeof getProviderEnv>) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${env.CLOUDFLARE_ZONE_ID}/dns_records/${encodeURIComponent(recordId)}`, { method: "DELETE", headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` } });
  const body = await response.json().catch(() => ({}));
  // 404は外部側ですでに削除済み。所有権を照合したリソースに限り成功扱いにして再試行を前へ進める。
  if (response.status === 404) return false;
  if (!response.ok || !body.success) throw new Error("dns_delete_failed");
  return true;
}

async function hasCloudflareDnsRecord(fqdn: string, env: ReturnType<typeof getProviderEnv>) {
  for (let page = 1; page <= 100; page += 1) {
    const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${env.CLOUDFLARE_ZONE_ID}/dns_records?name=${encodeURIComponent(fqdn)}&page=${page}&per_page=100`, {
      headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
      cache: "no-store",
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.success) throw new Error("dns_check_failed");
    if (Array.isArray(body.result) && body.result.length > 0) return true;
    const totalPages = body.result_info?.total_pages;
    if (!Number.isInteger(totalPages) || totalPages < page) throw new Error("dns_check_pagination_invalid");
    if (totalPages === page) return false;
  }
  throw new Error("dns_check_pagination_failed");
}

async function assertPagesProject(domain: NonNullable<Awaited<ReturnType<typeof findManagedDomain>>>, env: ReturnType<typeof getProviderEnv>) {
  const projectResponse = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/pages/projects/${encodeURIComponent(domain.providerTargetName)}`, {
    headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
    cache: "no-store",
  });
  const projectBody = await projectResponse.json().catch(() => ({}));
  if (!projectResponse.ok || !projectBody.success || projectBody.result?.id !== domain.providerTargetId || typeof projectBody.result?.subdomain !== "string") throw new Error("pages_project_mismatch");
  return projectBody.result.subdomain as string;
}

async function hasOwnedCloudflareDnsRecord(fqdn: string, recordId: string, isExpectedTarget: (content: string) => boolean, env: ReturnType<typeof getProviderEnv>) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${env.CLOUDFLARE_ZONE_ID}/dns_records/${encodeURIComponent(recordId)}`, {
    headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
    cache: "no-store",
  });
  const body = await response.json().catch(() => ({}));
  // Pages削除後にDB更新前で中断した再試行では、所有していたレコードが404になる。
  if (response.status === 404) return "missing" as const;
  if (!response.ok || !body.success || !body.result) throw new Error("dns_record_check_failed");
  return body.result.id === recordId && body.result.type === "CNAME" && normalize(body.result.name) === normalize(fqdn) && isExpectedTarget(normalize(body.result.content));
}

async function findPagesCustomDomainId(fqdn: string, domain: NonNullable<Awaited<ReturnType<typeof findManagedDomain>>>, env: ReturnType<typeof getProviderEnv>) {
  await assertPagesProject(domain, env);
  for (let page = 1; page <= 100; page += 1) {
    let unpaginatedFallback = false;
    let response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/pages/projects/${encodeURIComponent(domain.providerTargetName)}/domains?page=${page}&per_page=20`, {
      headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
      cache: "no-store",
    });
    let body = await response.json().catch(() => ({}));
    if (!response.ok && page === 1 && body.errors?.some((error: { code?: unknown }) => error?.code === 8000024)) {
      unpaginatedFallback = true;
      response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/pages/projects/${encodeURIComponent(domain.providerTargetName)}/domains`, {
        headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
        cache: "no-store",
      });
      body = await response.json().catch(() => ({}));
    }
    if (!response.ok || !body.success) throw new Error("pages_check_failed");
    if (!Array.isArray(body.result)) throw new Error("pages_check_result_invalid");
    const match = body.result.find((entry: { id?: unknown; name?: unknown }) => entry?.name === fqdn);
    if (match) {
      if (typeof match.id !== "string" || !match.id) throw new Error("pages_check_id_invalid");
      return match.id;
    }
    if (unpaginatedFallback) {
      const fallbackTotalPages = body.result_info?.total_pages;
      if (!Number.isInteger(fallbackTotalPages) || fallbackTotalPages !== 1) throw new Error("pages_check_pagination_unsupported");
      return undefined;
    }
    const totalPages = body.result_info?.total_pages;
    if (!Number.isInteger(totalPages) || totalPages < page) throw new Error("pages_check_pagination_invalid");
    if (totalPages === page) return undefined;
  }
  throw new Error("pages_check_pagination_failed");
}

async function hasAnyPagesCustomDomain(fqdn: string, domain: NonNullable<Awaited<ReturnType<typeof findManagedDomain>>>, env: ReturnType<typeof getProviderEnv>) {
  return Boolean(await findPagesCustomDomainId(fqdn, domain, env));
}

/** 所有の記録がないときに使う。このドメインの DNS か、公開先の割り当てが残っているか。 */
async function hasExternalSetting(domain: NonNullable<Awaited<ReturnType<typeof findManagedDomain>>>, env: ReturnType<typeof getProviderEnv>) {
  await assertCloudflareZone(env);
  const isAssigned = {
    vercel: async () => !(await isVercelDomainMissing(domain, env)),
    cloudflare_pages: () => hasAnyPagesCustomDomain(domain.fqdn, domain, env),
    cloudflare_workers: async () => Boolean(await findWorkersDomain(domain.fqdn, env)),
  }[domain.provider];
  const [hasDns, assigned] = await Promise.all([hasCloudflareDnsRecord(domain.fqdn, env), isAssigned()]);
  return hasDns || assigned;
}

export async function POST(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  const cronAuthorized = Boolean(cronSecret) && request.headers.get("authorization") === `Bearer ${cronSecret}`;
  if (!cronAuthorized) {
    const rejection = await rejectUnlessAdmin(request);
    if (rejection) return rejection;
  }
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "入力内容を確認してください。" }, { status: 400 });
  const domain = await findManagedDomain(parsed.data.domainId);
  if (!domain) return Response.json({ error: "対象のドメインが見つかりません。" }, { status: 404 });
  if (parsed.data.confirmation !== `${domain.fqdn}を削除`) return Response.json({ error: "確認文が一致しません。表示された文字列をそのまま入力してください。" }, { status: 400 });
  if (cronAuthorized && (domain.status !== "Deleting" || !domain.deleteAt || Date.parse(domain.deleteAt) > Date.now())) return Response.json({ error: "自動削除の期限を確認できないため、処理を停止しました。" }, { status: 409 });
  if (domain.status === "Executing") return Response.json({ error: "反映処理中のため、今は削除できません。" }, { status: 409 });
  if (!cronAuthorized && !(await claimDomainDeletion(domain.id, domain.status))) return Response.json({ error: "別の処理が進んでいるため、今は削除できません。10 分ほど待ってから、画面を更新して再試行してください。" }, { status: 409 });

  let response: Response | undefined;
  try {
    response = await deleteDomain(domain, cronAuthorized ? "expiry_cron" : "admin");
    return response;
  } finally {
    if (!response?.ok) await (cronAuthorized ? markDomainDeletionFailed(domain.id) : releaseDomainDeletion(domain.id, domain.status));
  }
}

/** 削除の権利を取ってから呼ぶ。domain.status は、権利を取る前の状態。 */
async function deleteDomain(domain: NonNullable<Awaited<ReturnType<typeof findManagedDomain>>>, requestedBy: "admin" | "expiry_cron") {
  // 下書きは外部に何も作っていないので、記録だけを消す。
  if (domain.status === "Draft") {
    await markDomainDeleted(domain.id, requestedBy);
    return Response.json({ ok: true });
  }

  const resources = await listOwnedManagedResources(domain.id);
  const customDomain = resources.find((resource) => resource.resourceType === "custom_domain" && resource.ownershipFingerprint === `${domain.id}:${resource.externalId}`);
  const dnsRecord = resources.find((resource) => resource.resourceType === "dns_record" && resource.provider === "cloudflare" && resource.ownershipFingerprint === `${domain.id}:${resource.externalId}`);
  if (domain.status === "Failed" && resources.length === 0) {
    try {
      if (await hasExternalSetting(domain, getProviderEnv())) return Response.json({ error: "外部設定が残っているため、安全のため削除を停止しました。" }, { status: 409 });
      await markDomainDeleted(domain.id, requestedBy);
      return Response.json({ ok: true });
    } catch (error) {
      console.error("domain_delete_check_failed", domain.fqdn, error instanceof Error ? error.message : error);
      return Response.json({ error: "外部設定の状態を確認できないため、安全のため削除を停止しました。" }, { status: 409 });
    }
  }
  if (!customDomain && !dnsRecord) return Response.json({ error: "このドメインの所有情報が確認できないため、安全のため削除を停止しました。" }, { status: 409 });

  try {
    const env = getProviderEnv();
    if (domain.provider !== "vercel" || dnsRecord) await assertCloudflareZone(env);
    if (domain.provider === "vercel") {
      const dnsOwnership = dnsRecord && await hasOwnedCloudflareDnsRecord(domain.fqdn, dnsRecord.externalId, isVercelTarget, env);
      if (dnsOwnership === false) return Response.json({ error: "DNS設定が変更されているため、安全のため削除を停止しました。" }, { status: 409 });
      if (dnsOwnership === "missing" && await hasCloudflareDnsRecord(domain.fqdn, env)) return Response.json({ error: "DNS設定が置き換えられているため、安全のため削除を停止しました。" }, { status: 409 });
      if (customDomain) {
        const response = await fetch(`https://api.vercel.com/v9/projects/${encodeURIComponent(domain.providerTargetId)}/domains/${encodeURIComponent(domain.fqdn)}?teamId=${encodeURIComponent(env.VERCEL_TEAM_ID)}`, { method: "DELETE", headers: { Authorization: `Bearer ${env.VERCEL_TOKEN}` } });
        if (!response.ok) {
          if (response.status !== 404 || !(await isVercelDomainMissing(domain, env))) throw new Error("vercel_delete_failed");
        }
        await markManagedResourceDeleted(customDomain.id);
      }
      if (dnsRecord) {
        const dnsDeleted = await deleteCloudflareDnsRecord(dnsRecord.externalId, env);
        if (!dnsDeleted && await hasCloudflareDnsRecord(domain.fqdn, env)) throw new Error("dns_record_replaced");
        await markManagedResourceDeleted(dnsRecord.id);
      }
    } else if (domain.provider === "cloudflare_pages") {
      const pagesSubdomain = await assertPagesProject(domain, env);
      if (!dnsRecord) return Response.json({ error: "外部設定の状態を確認できないため、安全のため削除を停止しました。" }, { status: 409 });
      const dnsOwnership = await hasOwnedCloudflareDnsRecord(domain.fqdn, dnsRecord.externalId, (content) => content === normalize(pagesSubdomain), env);
      if (dnsOwnership === false) return Response.json({ error: "外部設定の状態を確認できないため、安全のため削除を停止しました。" }, { status: 409 });
      if (dnsOwnership === "missing" && await hasCloudflareDnsRecord(domain.fqdn, env)) return Response.json({ error: "DNS設定が置き換えられているため、安全のため削除を停止しました。" }, { status: 409 });
      // Pages側の削除後にCronが中断しても、次回は「すでに削除済み」と判定してDNS削除へ進める。
      const pagesDomainId = await findPagesCustomDomainId(domain.fqdn, domain, env);
      if (pagesDomainId && (!customDomain || pagesDomainId !== customDomain.externalId)) return Response.json({ error: "外部設定の所有情報が確認できないため、安全のため削除を停止しました。" }, { status: 409 });
      if (pagesDomainId) {
        // Pages APIはFQDN指定の削除のみのため、直前の保存ID照合後に実行する。
        const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/pages/projects/${encodeURIComponent(domain.providerTargetName)}/domains/${encodeURIComponent(domain.fqdn)}`, { method: "DELETE", headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` } });
        const body = await response.json().catch(() => ({}));
        if (response.status !== 404 && (!response.ok || !body.success)) throw new Error("pages_delete_failed");
        if (await hasAnyPagesCustomDomain(domain.fqdn, domain, env)) return Response.json({ error: "Pages側の削除を確認できないため、DNS設定の削除を停止しました。" }, { status: 409 });
        if (customDomain) await markManagedResourceDeleted(customDomain.id);
      } else if (customDomain) {
        // 前回のPages削除は成功済みだが、その後のDNS処理で中断したケース。
        await markManagedResourceDeleted(customDomain.id);
      }
      // CloudflareのDNS削除APIは条件付き削除に対応しないため、削除直前にも再照合する。
      if (dnsOwnership === true) {
        const currentPagesSubdomain = await assertPagesProject(domain, env);
        const currentDnsOwnership = await hasOwnedCloudflareDnsRecord(domain.fqdn, dnsRecord.externalId, (content) => content === normalize(currentPagesSubdomain), env);
        if (currentDnsOwnership !== true) return Response.json({ error: "DNS設定が変更されたため、安全のため削除を停止しました。" }, { status: 409 });
        const dnsDeleted = await deleteCloudflareDnsRecord(dnsRecord.externalId, env);
        if (!dnsDeleted && await hasCloudflareDnsRecord(domain.fqdn, env)) return Response.json({ error: "DNS設定が置き換えられているため、安全のため削除を停止しました。" }, { status: 409 });
      }
      await markManagedResourceDeleted(dnsRecord.id);
      if (customDomain) await markManagedResourceDeleted(customDomain.id);
    } else if (domain.provider === "cloudflare_workers") {
      if (customDomain) {
        const attached = await findWorkersDomain(domain.fqdn, env);
        // 割り当ては ID を保ったまま別の Worker へ移せるため、公開先の Worker も照合する。
        if (attached && (attached.id !== customDomain.externalId || attached.service !== domain.providerTargetName)) return Response.json({ error: "公開先の割り当てが変更されているため、安全のため削除を停止しました。" }, { status: 409 });
        if (attached) {
          const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/domains/${encodeURIComponent(customDomain.externalId)}`, { method: "DELETE", headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` } });
          const body = await response.json().catch(() => ({}));
          if (response.status !== 404 && (!response.ok || !body.success)) throw new Error("workers_delete_failed");
          // 404 は「割り当てがない」とは限らないため、残っていないことを確かめてから削除済みにする。
          if (await findWorkersDomain(domain.fqdn, env)) throw new Error("workers_domain_still_attached");
        }
        await markManagedResourceDeleted(customDomain.id);
      }
    }
    await markDomainDeleted(domain.id, requestedBy);
    return Response.json({ ok: true });
  } catch (error) {
    console.error("domain_delete_failed", domain.fqdn, error instanceof Error ? error.message : error);
    return Response.json({ error: "外部サービスの削除を完了できませんでした。ドメインは一覧に残しています。再試行してください。" }, { status: 502 });
  }
}
