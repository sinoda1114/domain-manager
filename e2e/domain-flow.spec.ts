import { expect, test } from "@playwright/test";

import { record, register, remove, signIn } from "./admin";

test("ログインしていなければログイン画面へ移る", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
});

test("登録、サービス名の変更、削除、同じ名前での再登録ができる", async ({ page }) => {
  await signIn(page);
  await register(page, "flow", "流れの確認");

  const row = record(page, "flow.shinodev.com");
  await row.getByRole("button", { name: "変更" }).click();
  await row.getByLabel("サービス名").fill("新しい名前");
  await row.getByRole("button", { name: "保存" }).click();
  await expect(row.locator(".domain-name")).toContainText("新しい名前");
  await page.reload();
  await expect(row.locator(".domain-name")).toContainText("新しい名前");

  await remove(page, "flow.shinodev.com");
  await register(page, "flow", "2 回目");
  await remove(page, "flow.shinodev.com");
});
