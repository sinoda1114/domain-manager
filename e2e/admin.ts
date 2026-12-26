import { expect, type Page } from "@playwright/test";

export const ADMIN_PASSWORD = "e2e-password";

export async function signIn(page: Page) {
  // 配置先のアイコンは外部の画像なので読み込まない
  await page.route((url) => url.hostname !== "localhost", (route) => route.abort());
  await page.goto("/login");
  await page.getByLabel("パスワード").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "ログイン" }).click();
  await expect(page.getByRole("heading", { name: "サブドメインを管理" })).toBeVisible();
}

export function record(page: Page, fqdn: string) {
  return page.locator(".record", { hasText: fqdn });
}

export async function register(page: Page, label: string, displayName: string) {
  await page.getByLabel("サービス名", { exact: true }).fill(displayName);
  await page.getByLabel("サブドメインを追加").fill(label);
  await page.getByRole("button", { name: "反映内容を確認" }).click();
  const dialog = page.getByRole("dialog", { name: "反映内容を確認" });
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "反映を実行" }).click();
  await expect(dialog).toBeHidden();
  await expect(record(page, `${label}.shinodev.com`)).toContainText("反映確認中");
}

export async function remove(page: Page, fqdn: string) {
  await record(page, fqdn).getByRole("button", { name: "削除", exact: true }).click();
  await page.getByLabel("削除確認").fill(`${fqdn}を削除`);
  await page.getByRole("button", { name: "削除を実行" }).click();
  await expect(record(page, fqdn)).toHaveCount(0);
}
