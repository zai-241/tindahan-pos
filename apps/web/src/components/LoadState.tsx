import { useAppData } from '@/features/appData';
import type { ApiError } from '@/lib/api';
import { navigate } from '@/lib/router';
import { StateView } from './ui/Banner';
import { Button } from './ui/Button';

/** Loading, couldn't load, or not part of this plan (402 plan_feature) with a way to upgrade. */
export function LoadState({ error, onRetry, what }: { error: ApiError | null; onRetry: () => void; what: string }) {
  const { me } = useAppData();
  if (!error) return <StateView kind="loading" title={`Loading ${what}`} />;
  if (error.code === 'plan_feature') {
    return (
      <StateView
        kind="empty"
        title="Not part of your plan"
        message={me.role === 'owner' ? error.message : `${error.message} Ask the owner.`}
        action={me.role === 'owner' ? <Button onClick={() => navigate('/manage/billing')}>See plans</Button> : undefined}
      />
    );
  }
  return <StateView kind="error" title={`Couldn’t load ${what}`} message={error.message} action={<Button onClick={onRetry}>Try again</Button>} />;
}
