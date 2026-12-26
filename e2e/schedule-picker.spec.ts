import { expect, test, type Locator, type Page } from "@playwright/test";

import { record, register, remove, signIn } from "./admin";

/** locator.click() は overflow:hidden の中まで動かして押すため、画面だけを動かし、実際に押せる位置にあるかを確かめて押す。 */
async function clickWhereVisible(page: Page, target: Locator) {
  await target.evaluate((element) => {
    const { top, height } = element.getBoundingClientRect();
    window.scrollBy({ top: top + height / 2 - window.innerHeight / 2, behavior: "instant" });
  });
  const box = (await target.boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  expect(await target.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), point)).toBe(true);
  await page.mouse.click(point.x, point.y);
}

const picker = (page: Page) => page.getByRole("dialog", { name: "自動削除日時を指定" });

for (const width of [1440, 1100, 900]) {
  test(`幅 ${width}px: 登録フォームで日時を設定できる`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await signIn(page);
    await clickWhereVisible(page, page.locator("#delete-at"));
    await expect(picker(page)).toHaveAttribute("data-placement", "up");
    await clickWhereVisible(page, picker(page).getByRole("button", { name: "次の月" }));
    await clickWhereVisible(page, picker(page).locator(".schedule-calendar button:not(.outside)").nth(14));
    await clickWhereVisible(page, picker(page).getByRole("button", { name: "この日時に設定" }));
    await expect(page.locator("#delete-at")).toContainText("15日");
  });
}

test("一覧の行で日時を設定して解除できる", async ({ page }) => {
  await signIn(page);
  await register(page, "schedule", "日時の確認");
  const trigger = record(page, "schedule.shinodev.com").locator(".schedule-trigger");
  await clickWhereVisible(page, trigger);
  await clickWhereVisible(page, picker(page).getByRole("button", { name: "次の月" }));
  await clickWhereVisible(page, picker(page).locator(".schedule-calendar button:not(.outside)").nth(14));
  const saved = page.waitForResponse("**/api/domains/schedule");
  await clickWhereVisible(page, picker(page).getByRole("button", { name: "この日時に設定" }));
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(trigger).toContainText("15日");

  await clickWhereVisible(page, trigger);
  await clickWhereVisible(page, picker(page).getByRole("button", { name: "解除" }));
  await expect(trigger).toContainText("自動削除なし");
  await remove(page, "schedule.shinodev.com");
});

test("幅 390px: 画面の中央に開いて設定できる", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.locator("#delete-at").click();
  await expect(picker(page)).toHaveCSS("position", "fixed");
  await picker(page).getByRole("button", { name: "次の月" }).click();
  await picker(page).locator(".schedule-calendar button:not(.outside)").nth(14).click();
  await picker(page).getByRole("button", { name: "この日時に設定" }).click();
  await expect(page.locator("#delete-at")).toContainText("15日");
});

test("過去の時刻を選ぶと、理由を出して設定できなくする", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2030-05-15T12:00:00+09:00"));
  await signIn(page);
  await page.locator("#delete-at").click();
  await picker(page).getByLabel("時刻").selectOption("09:00");
  await expect(picker(page).getByText("過去の日時は指定できません")).toBeVisible();
  await expect(picker(page).getByRole("button", { name: "この日時に設定" })).toBeDisabled();
  await expect(picker(page)).toHaveAttribute("data-placement", "up");
});

test("時刻を選ばずに設定しても、表示されていた時刻になる", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2030-05-31T23:07:00+09:00"));
  await signIn(page);
  await page.locator("#delete-at").click();
  await expect(picker(page).getByLabel("時刻")).toHaveValue("00:15");
  await expect(picker(page).getByText("2030年6月")).toBeVisible();
  await picker(page).getByRole("button", { name: "この日時に設定" }).click();
  await expect(page.locator("#delete-at")).toContainText("2030年6月1日(土) 00:15");
});
