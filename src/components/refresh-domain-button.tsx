"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function RefreshDomainButton({ domainId }: { domainId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = async () => {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/domains/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ domainId }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) setError(body.error ?? "確認できませんでした。");
      router.refresh();
    } catch { setError("確認できませんでした。通信状況を確認してください。"); } finally { setBusy(false); }
  };

  return <><button type="button" disabled={busy} onClick={refresh}>{busy ? "確認中…" : "今すぐ確認"}</button>{error && <span className="schedule-error" role="alert">{error}</span>}</>;
}
