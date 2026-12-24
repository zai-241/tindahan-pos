import { useAppData } from '@/features/appData';
import { ApiError } from '@/lib/api';
import { navigate } from '@/lib/router';
import { Banner } from './ui/Banner';
import { Button } from './ui/Button';

/** True when the API refused because the plan's limit is reached (402 plan_limit). */
export const isPlanLimit = (e: unknown) => e instanceof ApiError && e.code === 'plan_limit';

/**
 * "Your Starter plan allows 3 staff members. Upgrade to add another." with a way to the Plan
 * page for the owner. A limit is a fact about the plan, not an error, so it is a warning.
 */
export function PlanLimitBanner({ message }: { message: string }) {
  const { me } = useAppData();
  const owner = me.role === 'owner';
  return (
    <Banner
      tone="warning"
      title={message}
      action={
        owner ? (
          <Button variant="secondary" onClick={() => navigate('/manage/billing')}>
            See plan
          </Button>
        ) : undefined
      }
    >
      {owner ? 'Or remove one you no longer use.' : 'Ask the owner to upgrade, or remove one you no longer use.'}
    </Banner>
  );
}
