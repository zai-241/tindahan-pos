import { useCallback, useEffect, useState } from 'react';
import { Banner, StateView } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card, CardDescription, CardTitle, GroupedList, ListRow } from '@/components/ui/Card';
import { TextField } from '@/components/ui/Field';
import { ConfirmSheet, Sheet } from '@/components/ui/Sheet';
import { useAppData } from '@/features/appData';
import { dateTimeOf } from '@/features/types';
import { api, ApiError } from '@/lib/api';
import { navigate } from '@/lib/router';
import { session } from '@/lib/session';

interface DeviceList {
  devices: { id: string; name: string; registeredAt: string; lastSeenAt: string | null }[];
  limit: number | null;
  planName: string | null;
  thisDeviceId: string | null;
}

/**
 * Manage → Registers. A register is a device the shop sells on, where staff sign in with
 * PINs. Set one up by signing in with email on that device; remove one to sign it out at once.
 */
export function Registers() {
  const { me } = useAppData();
  const [list, setList] = useState<DeviceList | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [rename, setRename] = useState<DeviceList['devices'][number] | null>(null);
  const [remove, setRemove] = useState<DeviceList['devices'][number] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await api<DeviceList>('/api/devices'));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(500, String(e)));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!list) {
    return error ? (
      <StateView kind="error" title="Couldn’t load registers" message={error.message} action={<Button onClick={() => void load()}>Try again</Button>} />
    ) : (
      <StateView kind="loading" title="Loading registers" />
    );
  }

  const atLimit = list.limit !== null && list.devices.length >= list.limit;

  return (
    <div className="space-y-4">
      {notice && <Banner tone="success" title={notice} action={<Button variant="plain" onClick={() => setNotice(null)}>Dismiss</Button>} />}
      {failure && <Banner tone="danger" title={failure} />}

      {me.via === 'account' ? (
        <SetUpThisDevice atLimit={atLimit} list={list} />
      ) : (
        <Card>
          <CardTitle>Add another register</CardTitle>
          <CardDescription className="mt-1">On the new device, open this app, sign in with the owner’s or a manager’s email, and choose Manage → Registers → Set up this device.</CardDescription>
        </Card>
      )}

      <GroupedList
        header="Registers"
        footer={list.limit === null ? undefined : `Your ${list.planName ?? ''} plan allows ${list.limit} register${list.limit === 1 ? '' : 's'}. ${list.devices.length} in use.`}
      >
        {list.devices.length === 0 ? (
          <ListRow title={<span className="text-fg-muted">No registers yet.</span>} />
        ) : (
          list.devices.map((d) => (
            <ListRow
              key={d.id}
              title={
                <>
                  {d.name}
                  {d.id === list.thisDeviceId && <span className="ml-2 rounded-full bg-accent-soft px-2 py-0.5 text-caption font-semibold text-accent-text">This device</span>}
                </>
              }
              detail={d.lastSeenAt ? `Last used ${dateTimeOf(d.lastSeenAt)}` : `Set up ${dateTimeOf(d.registeredAt)}`}
              trailing={
                <div className="flex gap-1">
                  <Button variant="tinted" onClick={() => setRename(d)} aria-label={`Rename ${d.name}`}>
                    Rename
                  </Button>
                  <Button variant="destructive-plain" onClick={() => setRemove(d)} aria-label={`Remove ${d.name}`}>
                    Remove
                  </Button>
                </div>
              }
            />
          ))
        )}
      </GroupedList>

      <RenameSheet
        key={rename?.id ?? 'none'}
        device={rename}
        onClose={() => setRename(null)}
        onSaved={async (name) => {
          setNotice(`Renamed to ${name}.`);
          await load();
        }}
      />
      <ConfirmSheet
        open={remove !== null}
        onOpenChange={(o) => !o && setRemove(null)}
        title={`Remove ${remove?.name ?? 'register'}?`}
        description={
          remove?.id === list.thisDeviceId
            ? 'This is the device you are using. It signs out right away and goes back to the email sign-in. Sales already made stay saved.'
            : 'Whoever is using it is signed out at their next tap, and it can’t sign in again until it is set up again. Sales already made stay saved.'
        }
        confirmLabel="Remove register"
        onConfirm={async () => {
          setFailure(null);
          try {
            await api(`/api/devices/${remove!.id}`, { method: 'DELETE' });
          } catch (e) {
            setFailure(e instanceof ApiError ? e.message : 'Could not remove the register');
            return;
          }
          if (remove!.id === list.thisDeviceId) return session.forgetRegister();
          setNotice(`${remove!.name} removed.`);
          await load();
        }}
      />
    </div>
  );
}

function SetUpThisDevice({ atLimit, list }: { atLimit: boolean; list: DeviceList }) {
  const { me } = useAppData();
  const [name, setName] = useState('Counter tablet');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const setUp = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ device: { id: string; name: string }; deviceToken: string }>('/api/devices', { method: 'POST', body: { name: name.trim() } });
      session.becomeRegister({ token: res.deviceToken, id: res.device.id, name: res.device.name });
      navigate('/', { replace: true });
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(500, String(e)));
    } finally {
      setBusy(false);
    }
  };

  const limitError = error?.code === 'plan_limit' || atLimit;
  return (
    <Card className="space-y-4">
      <div>
        <CardTitle>Set up this device as a register</CardTitle>
        <CardDescription className="mt-1">
          Staff will sign in here with their PIN. Your email sign-in leaves this device, so do this on the shop’s tablet or phone, not your own.
        </CardDescription>
      </div>
      {limitError ? (
        <Banner
          tone="warning"
          title={error?.code === 'plan_limit' ? error.message : `Your ${list.planName ?? ''} plan allows ${list.limit} register${list.limit === 1 ? '' : 's'}. Upgrade to add another.`}
          action={
            me.role === 'owner' ? (
              <Button variant="secondary" onClick={() => navigate('/manage/billing')}>
                See plan
              </Button>
            ) : undefined
          }
        >
          {me.role === 'owner' ? 'Or remove a register you no longer use.' : 'Ask the owner to upgrade, or remove a register you no longer use.'}
        </Banner>
      ) : (
        <>
          <TextField label="Register name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} hint="For example Counter tablet or Kitchen phone." />
          {error && <Banner tone="danger" title={error.message} />}
          <Button size="lg" loading={busy} disabled={!name.trim()} onClick={() => void setUp()}>
            Set up this device
          </Button>
        </>
      )}
    </Card>
  );
}

function RenameSheet({ device, onClose, onSaved }: { device: DeviceList['devices'][number] | null; onClose: () => void; onSaved: (name: string) => Promise<void> }) {
  const [name, setName] = useState(device?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet
      open={device !== null}
      onOpenChange={(o) => !o && onClose()}
      title="Rename register"
      footer={
        <Button
          size="lg"
          block
          loading={busy}
          disabled={!name.trim()}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await api(`/api/devices/${device!.id}`, { method: 'PATCH', body: { name: name.trim() } });
              await onSaved(name.trim());
              onClose();
            } catch (e) {
              setError(e instanceof ApiError ? e.message : 'Could not rename');
            } finally {
              setBusy(false);
            }
          }}
        >
          Save name
        </Button>
      }
    >
      <div className="space-y-3 rounded-md bg-surface p-4 shadow-1">
        <TextField label="Register name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus />
        {error && <Banner tone="danger" title={error} />}
      </div>
    </Sheet>
  );
}
