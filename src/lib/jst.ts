/** 日本時間の壁時刻（YYYY-MM-DDTHH:mm）を UTC の ISO 文字列にする。 */
export function toJstIso(value: string | null): string | null {
  if (!value) return null;
  const [date, time] = value.split("T");
  if (!date || !time) return null;
  return new Date(`${date}T${time}:00+09:00`).toISOString();
}

/** SQLite の CURRENT_TIMESTAMP は UTC だが、タイムゾーンの表記が付かない。 */
export function parseDatabaseTime(value: string): Date {
  return new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(" ", "T")}Z` : value);
}

export function formatJst(value: string): string {
  return new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short" }).format(parseDatabaseTime(value));
}
