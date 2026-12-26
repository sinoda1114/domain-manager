import { z } from "zod";

import { labelPattern, reservedLabels } from "@/lib/subdomain-rules";

export const providerSchema = z.enum(["vercel", "cloudflare_pages", "cloudflare_workers"]);

export const subdomainLabelSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine((value) => labelPattern.test(value), "サブドメインは英小文字・数字・ハイフンで入力してください。")
  .refine((value) => !reservedLabels.has(value), "このサブドメインは予約されています。");

export function toFqdn(label: string, rootDomain: string): string {
  return `${label}.${rootDomain.toLowerCase()}`;
}
