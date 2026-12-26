/** 画面と API の両方で使う規則。画面にも読み込まれるため、検証ライブラリに依存させない。 */
export const reservedLabels = new Set([
  "www", "api", "admin", "domains", "mail", "smtp", "imap", "pop", "ftp",
  "cdn", "static", "assets", "status", "support", "help", "docs", "dev", "test",
  "staging", "_acme-challenge",
]);

export const labelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
