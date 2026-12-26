import { expect, it } from "vitest";

import { formatJst, toJstIso } from "@/lib/jst";

it("DB の時刻は UTC として読み、日本時間で表示する", () => {
  expect(formatJst("2026-12-26 18:00:00")).toBe("2026/12/27 3:00");
  expect(formatJst("2026-12-26T18:00:00.000Z")).toBe("2026/12/27 3:00");
});

it("日本時間の入力を UTC にする", () => {
  expect(toJstIso("2026-12-27T03:00")).toBe("2026-12-26T18:00:00.000Z");
  expect(toJstIso("")).toBeNull();
});
