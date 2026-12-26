import { getProviderEnv } from "@/lib/env";
import { providerSchema } from "@/lib/subdomain";

export type ProviderTarget = {
  id: string;
  name: string;
  provider: "vercel" | "cloudflare_pages" | "cloudflare_workers";
  repositoryName?: string;
  sourceUrl?: string;
};

type CloudflareResponse<T> = { success: boolean; result: T; result_info?: { total_pages?: number }; errors?: Array<{ message?: string }> };
type VercelProject = { id: string; name: string; link?: { org?: string; repo?: string }; targets?: { production?: { alias?: string[] } } };

async function cloudflareJson<T>(path: string): Promise<CloudflareResponse<T>> {
  const env = getProviderEnv();
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
    cache: "no-store",
  });
  const body = await response.json() as CloudflareResponse<T>;
  if (!response.ok || !body.success) throw new Error(body.errors?.[0]?.message ?? "Cloudflare API request failed.");
  return body;
}

/** Pages のプロジェクト一覧は 1 ページ 10 件が上限。 */
async function listPagesProjects(accountId: string) {
  type PagesProject = { id: string; name: string; subdomain?: string };
  const load = (page: number) => cloudflareJson<PagesProject[]>(`/accounts/${accountId}/pages/projects?page=${page}&per_page=10`);
  const first = await load(1);
  const totalPages = first.result_info?.total_pages ?? 1;
  const rest = await Promise.all(Array.from({ length: Math.max(totalPages - 1, 0) }, (_, index) => load(index + 2)));
  return [first, ...rest].flatMap((page) => page.result);
}

async function listVercelProjects(env: ReturnType<typeof getProviderEnv>) {
  const response = await fetch(`https://api.vercel.com/v9/projects?teamId=${encodeURIComponent(env.VERCEL_TEAM_ID)}&limit=100`, {
    headers: { Authorization: `Bearer ${env.VERCEL_TOKEN}` },
    cache: "no-store",
  });
  const body = await response.json() as { projects?: VercelProject[] };
  if (!response.ok || !body.projects) throw new Error("Vercel API request failed.");
  return body.projects;
}

/** 管理対象として選べる実在プロジェクト・Workerを、変更なしで取得する。 */
export async function listProviderTargets(): Promise<ProviderTarget[]> {
  const env = getProviderEnv();
  const [pages, workers, workersSubdomain, vercelProjects] = await Promise.all([
    listPagesProjects(env.CLOUDFLARE_ACCOUNT_ID),
    cloudflareJson<Array<{ id: string }>>(`/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts`).then((body) => body.result),
    cloudflareJson<{ subdomain?: string }>(`/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/subdomain`).then((body) => body.result).catch(() => undefined),
    listVercelProjects(env),
  ]);

  return [
    ...vercelProjects.map(({ id, name, link, targets }) => ({ id, name, provider: "vercel" as const, repositoryName: link?.org && link.repo ? `${link.org}/${link.repo}` : link?.repo, sourceUrl: targets?.production?.alias?.[0] ? `https://${targets.production.alias[0]}` : undefined })),
    ...pages.map(({ id, name, subdomain }) => ({ id, name, provider: "cloudflare_pages" as const, sourceUrl: subdomain ? `https://${subdomain}` : undefined })),
    ...workers.map(({ id }) => ({ id, name: id, provider: "cloudflare_workers" as const, sourceUrl: workersSubdomain?.subdomain ? `https://${id}.${workersSubdomain.subdomain}.workers.dev` : undefined })),
  ];
}

export function ensureProviderTarget(targets: ProviderTarget[], input: { provider: string; targetId: string }): ProviderTarget {
  const provider = providerSchema.parse(input.provider);
  const target = targets.find((candidate) => candidate.provider === provider && candidate.id === input.targetId);
  if (!target) throw new Error("選択した公開先が見つかりません。画面を更新して選び直してください。");
  return target;
}
