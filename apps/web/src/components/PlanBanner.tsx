import { useAppData } from '@/features/appData';
import { daysWord, shortDate } from '@/features/billing';
import { navigate } from '@/lib/router';
import { Banner } from './ui/Banner';
import { Button } from './ui/Button';

/**
 * The plan's state at the top of every screen, when there is something to know:
 * a trial or paid period ending within 7 days, a payment overdue (grace), or read-only.
 * The owner gets a button to the Plan page; everyone else is told to ask the owner.
 */
export function PlanBanner() {
  const { billing, me } = useAppData();
  const owner = me.role === 'owner';
  const action = (label: string) =>
    owner ? (
      <Button size="md" variant="secondary" className="shrink-0" onClick={() => navigate('/manage/billing')}>
        {label}
      </Button>
    ) : undefined;
  const ask = owner ? '' : ' Ask the owner to renew.';
  const b = billing;

  if (me.status === 'read_only' || b.access === 'read_only') {
    return (
      <Banner tone="danger" title="Selling is paused: the plan has lapsed" live="off" action={action('Pay now')}>
        Orders, receipts and reprints still work. Paying reopens selling right away.{ask}
      </Banner>
    );
  }
  if (me.status === 'canceled' || b.access === 'canceled') {
    return (
      <Banner tone="danger" title="The plan was canceled" live="off" action={action('Choose a plan')}>
        Selling is off. Orders, receipts and reprints still work.{ask}
      </Banner>
    );
  }
  if (!b.hasPlan || b.daysLeft === null) return null;

  if (b.status === 'past_due') {
    return (
      <Banner tone="warning" title={`Payment overdue: selling stops on ${shortDate(b.graceEndsAt)}`} live="off" action={action('Pay now')}>
        {b.renewal === 'auto' ? 'Maya auto-renew didn’t go through yet.' : 'The paid time has ended.'} Everything works until then.{ask}
      </Banner>
    );
  }
  if (b.cancelAtPeriodEnd) {
    return (
      <Banner tone="neutral" title={`The plan ends on ${shortDate(b.paidThrough)}`} live="off" action={action('Keep plan')}>
        After that the business becomes read-only. Nothing is deleted.
      </Banner>
    );
  }
  if (b.daysLeft > 7) return null;
  if (b.status === 'trialing') {
    return (
      <Banner tone="info" title={`Free trial: ${daysWord(Math.max(b.daysLeft, 0))} left`} live="off" action={action('Choose a plan')}>
        The trial ends on {shortDate(b.trialEndsAt)}.{owner ? ' Pay any time; your paid month starts after the trial.' : ''}
      </Banner>
    );
  }
  if (b.renewal === 'manual') {
    return (
      <Banner tone="info" title={`Paid time ends in ${daysWord(Math.max(b.daysLeft, 0))}`} live="off" action={action('Pay')}>
        Paid through {shortDate(b.paidThrough)}. Paying early adds to the end, so nothing is lost.
      </Banner>
    );
  }
  return null;
}
