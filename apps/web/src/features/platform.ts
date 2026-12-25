/** The super-admin console's row types and the status filter for businesses. */

export interface TenantRow {
  id: string;
  slug: string;
  business_name: string;
  status: string;
  created_at: string;
  read_only_until: string | null;
  db_state: string;
  schema_version: number;
  last_error: string | null;
  sub_status: string | null;
  plan_name: string | null;
  billing_interval: string | null;
  renewal: string | null;
  trial_ends_at: string | null;
  current_period_end: string | null;
  grace_ends_at: string | null;
  price_centavos: number | null;
  devices: number;
  last_paid_at: string | null;
}

export const TRIAL_ENDING_DAYS = 7;

export const TENANT_FILTERS = [
  { value: 'all', label: 'All businesses' },
  { value: 'trial_ending', label: `Trial ending in ${TRIAL_ENDING_DAYS} days` },
  { value: 'trialing', label: 'On trial' },
  { value: 'paying', label: 'Paying' },
  { value: 'overdue', label: 'Overdue (grace)' },
  { value: 'read_only', label: 'Read-only' },
  { value: 'canceled', label: 'Canceled' },
  { value: 'no_plan', label: 'No plan (comped)' },
] as const;
export type TenantFilter = (typeof TENANT_FILTERS)[number]['value'];

/** The same rules as the numbers on the Overview tab, so a filter's count matches its tile. */
export function matchesFilter(t: TenantRow, filter: TenantFilter, now: number): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'trialing':
      return t.sub_status === 'trialing';
    case 'trial_ending': {
      if (t.sub_status !== 'trialing' || !t.trial_ends_at) return false;
      return new Date(t.trial_ends_at).getTime() - now <= TRIAL_ENDING_DAYS * 86_400_000;
    }
    case 'paying':
      return t.sub_status === 'active' && t.price_centavos !== null;
    case 'overdue':
      return t.sub_status === 'past_due' && t.status === 'active';
    case 'read_only':
      return t.status === 'read_only';
    case 'canceled':
      return t.sub_status === 'canceled';
    case 'no_plan':
      return t.sub_status === null;
  }
}

export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'expired' | 'mismatch';

export interface PlatformPayment {
  id: string;
  tenant_id: string;
  business_name: string;
  plan_name: string;
  billing_interval: 'monthly' | 'yearly';
  amount_centavos: number;
  kind: 'checkout' | 'auto_start' | 'renewal';
  status: PaymentStatus;
  method: string | null;
  note: string | null;
  created_at: string;
  read_only_until: string | null;
  paid_at: string | null;
}

export const PAYMENT_STATUS_TEXT: Record<PaymentStatus, string> = {
  paid: 'Paid',
  failed: 'Failed',
  mismatch: 'Needs checking',
  pending: 'Waiting',
  expired: 'Expired',
};
export const PAYMENT_STATUSES = Object.keys(PAYMENT_STATUS_TEXT) as PaymentStatus[];
