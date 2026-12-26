import { z } from "zod";

import { createDraftDomain } from "@/infrastructure/db/domain-repository";
import { ensureProviderTarget, listProviderTargets } from "@/infrastructure/providers/targets";
import { rejectUnlessAdmin } from "@/lib/auth";

const inputSchema = z.object({
  label: z.string().min(1).max(63),
  displayName: z.string().trim().min(1).max(100),
  provider: z.string(),
  targetId: z.string().min(1).max(256),
  deleteAt: z.iso.datetime({ offset: true }).nullable().optional().refine((value) => !value || Date.parse(value) > Date.now(), "削除日時は現在より後に指定してください。"),
});

export async function POST(request: Request) {
  const rejection = await rejectUnlessAdmin(request);
  if (rejection) return rejection;

  const input = inputSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) {
    const hasInvalidDeleteAt = input.error.issues.some((issue) => issue.path[0] === "deleteAt");
    return Response.json({ error: hasInvalidDeleteAt ? "削除日時は現在より後に指定してください。" : "入力内容を確認してください。" }, { status: 400 });
  }

  try {
    const target = ensureProviderTarget(await listProviderTargets(), input.data);
    const domain = await createDraftDomain({
      label: input.data.label,
      displayName: input.data.displayName,
      provider: target.provider,
      providerTargetId: target.id,
      providerTargetName: target.name,
      deleteAt: input.data.deleteAt ?? null,
      requestedBy: "admin",
    });
    return Response.json({ domain }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed: domains\.fqdn/i.test(error.message)) {
      return Response.json({ error: "このサブドメインは既に登録されています。別の名前を選んでください。" }, { status: 409 });
    }
    return Response.json({ error: "下書きを作成できませんでした。入力内容と公開先を確認して、もう一度お試しください。" }, { status: 400 });
  }
}
