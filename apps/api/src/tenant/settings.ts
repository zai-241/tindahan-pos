import type { Client } from '@libsql/client';
import type { TaxSettings } from '@pos/core';
import { DEFAULT_TAX_SETTINGS } from './seed.js';

export interface TenantSettings {
  business: { name: string; type: string; address: string; tin: string; currency: string; timezone: string };
  tax: TaxSettings & { confirmed: boolean };
  receipt: { header: string; footer: string; paperWidthMm: 58 | 80 };
}

export async function readSettings(db: Client): Promise<TenantSettings> {
  const rs = await db.execute("SELECT key, value_json FROM settings WHERE key IN ('business','tax','receipt')");
  const raw: Record<string, Record<string, unknown>> = {};
  for (const r of rs.rows) raw[String(r.key)] = JSON.parse(String(r.value_json));
  const b = raw.business ?? {};
  const t = { ...DEFAULT_TAX_SETTINGS, ...(raw.tax ?? {}) } as Record<string, unknown>;
  const rc = raw.receipt ?? {};
  return {
    business: {
      name: String(b.name ?? ''),
      type: String(b.type ?? ''),
      address: String(b.address ?? ''),
      tin: String(b.tin ?? ''),
      currency: String(b.currency ?? 'PHP'),
      timezone: String(b.timezone ?? 'Asia/Manila'),
    },
    tax: {
      vatRegistered: Boolean(t.vat_registered),
      vatRateBasisPoints: Number(t.vat_rate_basis_points),
      pricesIncludeVat: Boolean(t.prices_include_vat),
      seniorPwdDiscountBasisPoints: Number(t.senior_pwd_discount_basis_points),
      seniorPwdVatExempt: Boolean(t.senior_pwd_vat_exempt),
      confirmed: Boolean(t.confirmed),
    },
    receipt: {
      header: String(rc.header ?? b.name ?? ''),
      footer: String(rc.footer ?? 'This is not an official receipt.'),
      paperWidthMm: Number(rc.paper_width_mm) === 80 ? 80 : 58,
    },
  };
}
