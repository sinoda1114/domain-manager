import { DomainRegistration } from "@/components/domain-registration";
import { DomainManagementList } from "@/components/domain-management-list";
import { LogoutButton } from "@/components/logout-button";
import { listManagedDomains, listOperations } from "@/infrastructure/db/domain-repository";
import { listProviderTargets } from "@/infrastructure/providers/targets";
import { isAdmin } from "@/lib/auth";
import { getServerEnv } from "@/lib/env";
import { formatJst } from "@/lib/jst";
import { redirect } from "next/navigation";
import Image from "next/image";

const operationTypeLabel: Record<string, string> = { create: "登録", refresh: "再確認", retry: "再試行", rollback: "取り消し", delete: "削除" };
const operationStatusLabel: Record<string, string> = { completed: "完了", running: "実行中", failed: "失敗" };

/** 公開先や履歴が取れなくても、一覧は表示する。 */
async function settle<T>(promise: Promise<T>) {
  const [result] = await Promise.allSettled([promise]);
  if (result.status === "rejected") console.error("dashboard_load_failed", result.reason instanceof Error ? result.reason.message : result.reason);
  return result;
}

export default async function Home() {
  if (!(await isAdmin())) redirect("/login");
  const rootDomain = getServerEnv().ROOT_DOMAIN;
  const serviceHostname = `domains.${rootDomain}`;
  const serviceUrl = `https://${serviceHostname}`;
  const [domains, targetsResult, operationsResult] = await Promise.all([
    listManagedDomains(),
    settle(listProviderTargets()),
    settle(listOperations()),
  ]);
  const targets = targetsResult.status === "fulfilled" ? targetsResult.value : [];
  const operations = operationsResult.status === "fulfilled" ? operationsResult.value : [];
  return <main className="app-shell">
    <header className="masthead"><a className="wordmark" href="#overview"><Image className="wordmark-icon" src="/icon.svg" alt="" width={30} height={30} priority />サブドメインメーカー</a><nav aria-label="主なメニュー"><a href="#domains"><i className="ui-icon icon-domains" />サブドメイン</a><a href="#operations"><i className="ui-icon icon-history" />履歴</a></nav><div><i className="connection-dot" />接続済み <LogoutButton /></div></header>
    <div className="registry" id="overview">
      <DomainManagementList domains={domains} targets={targets} serviceHostname={serviceHostname} serviceUrl={serviceUrl} />
      <DomainRegistration rootDomain={rootDomain} targets={targets} targetsUnavailable={targetsResult.status === "rejected"} />
      <section className="section history-section" id="operations"><div className="section-heading"><h2>操作履歴</h2></div><div className="history-list">{operations.length === 0 ? <p>まだ履歴はありません。</p> : operations.slice(0, 6).map((operation) => <div className="history-item" key={operation.id}><time>{formatJst(operation.startedAt)}</time><b>{operation.fqdn}</b><span>{operationTypeLabel[operation.type] ?? operation.type}</span><span>{operationStatusLabel[operation.status] ?? operation.status}</span></div>)}</div></section>
    </div>
  </main>;
}
