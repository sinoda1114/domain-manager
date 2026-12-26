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

test("反映に失敗したら理由を出し、保存した下書きを一覧に出す", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/domains/execute", (route) => route.fulfill({ status: 409, json: { error: "事前確認に失敗しました。" } }));
  await page.getByRole("radio", { name: "Pages" }).click();
  await page.getByLabel("サービス名", { exact: true }).fill("失敗の確認");
  await page.getByLabel("サブドメインを追加").fill("broken");
  await page.getByRole("button", { name: "反映内容を確認" }).click();
  const dialog = page.getByRole("dialog", { name: "反映内容を確認" });
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "反映を実行" }).click();

  await expect(dialog.getByRole("alert")).toContainText("事前確認に失敗しました。");
  await expect(record(page, "broken.shinodev.com")).toContainText("準備中");
  await dialog.getByRole("button", { name: "戻る" }).click();
  await remove(page, "broken.shinodev.com");
});

test("スマホの幅でも、一覧が画面の外へはみ出さない", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
