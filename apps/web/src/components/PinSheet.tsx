import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { PinPad } from './PinPad';
import { Button } from './ui/Button';
import { Sheet } from './ui/Sheet';

/**
 * Manager approval. The PIN goes to the server once; the server checks it and returns a
 * 5-minute approval that only works for this action on this order. The PIN is never stored.
 */
export function PinSheet({
  open,
  onOpenChange,
  action,
  orderId,
  purpose,
  onApproved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  action: 'discount' | 'void' | 'refund';
  orderId: string;
  purpose: string;
  onApproved: (approvalToken: string, approverName: string) => void | Promise<void>;
}) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = (o: boolean) => {
    if (!o) {
      setPin('');
      setError(null);
    }
    onOpenChange(o);
  };

  const submit = async () => {
    if (pin.length < 4 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ approvalToken: string; approverName: string }>('/api/approvals', { method: 'POST', body: { pin, action, orderId } });
      setPin('');
      await onApproved(res.approvalToken, res.approverName);
      close(false);
    } catch (err) {
      setPin('');
      setError(err instanceof ApiError ? err.message : 'Could not check the PIN');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={close}
      title="Manager approval"
      description={purpose}
      footer={
        <Button size="lg" block onClick={submit} disabled={pin.length < 4} loading={busy}>
          Approve
        </Button>
      }
    >
      <PinPad
        label="Manager PIN"
        pin={pin}
        onChange={(p) => {
          setError(null);
          setPin(p);
        }}
        onSubmit={() => void submit()}
        error={error}
      />
    </Sheet>
  );
}
