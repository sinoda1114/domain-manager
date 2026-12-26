import { z } from "zod";

import { findManagedDomain, updateDomainVerification } from "@/infrastructure/db/domain-repository";
import { rejectUnlessAdmin } from "@/lib/auth";
import { verifyPublicDomain } from "@/lib/domain-verification";

const input = z.object({ domainId: z.uuid() });

export async function POST(request: Request) {
  const rejection = await rejectUnlessAdmin(request);
  if (rejection) return rejection;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "入力内容を確認してください。" }, { status: 400 });
  const domain = await findManagedDomain(parsed.data.domainId);
  if (!domain) return Response.json({ error: "対象のドメインが見つかりません。" }, { status: 404 });
  if (!["DNS Pending", "SSL Pending"].includes(domain.status)) return Response.json({ error: "反映確認中のドメインではありません。画面を更新してください。" }, { status: 409 });
  const status = await verifyPublicDomain(domain.fqdn);
  await updateDomainVerification(domain.id, status);
  return Response.json({ ok: true, status });
}
