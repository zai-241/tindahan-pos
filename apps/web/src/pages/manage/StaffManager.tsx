import { useCallback, useEffect, useState } from 'react';
import { Banner, StateView } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { GroupedList, ListRow } from '@/components/ui/Card';
import { TextField } from '@/components/ui/Field';
import { RadioCards } from '@/components/ui/RadioCards';
import { ConfirmSheet, Sheet } from '@/components/ui/Sheet';
import { isPlanLimit, PlanLimitBanner } from '@/components/PlanLimitBanner';
import { useAppData } from '@/features/appData';
import { atLeast, ROLE_LABEL, type Role } from '@/features/types';
import { api, ApiError } from '@/lib/api';
import { weakPinReason } from '@/lib/pin';

interface Member {
  id: string;
  name: string;
  role: Role;
  active: boolean;
  hasPin: boolean;
  hasEmail: boolean;
}

const outranks = (a: Role, b: Role) => atLeast(a, b) && a !== b;

/**
 * Manage → Staff. Managers add cashiers; the owner also adds managers. Each person gets a
 * PIN for the register. People are turned off, never deleted, so old receipts keep their name.
 */
export function StaffManager() {
  const { me } = useAppData();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setMembers((await api<{ members: Member[] }>('/api/members')).members);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(500, String(e)));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!members) {
    return error ? (
      <StateView kind="error" title="Couldn’t load the staff list" message={error.message} action={<Button onClick={() => void load()}>Try again</Button>} />
    ) : (
      <StateView kind="loading" title="Loading staff" />
    );
  }

  const active = members.filter((m) => m.active);
  const off = members.filter((m) => !m.active);
  const done = async (msg: string) => {
    setNotice(msg);
    await load();
  };

  return (
    <div className="space-y-4">
      {notice && <Banner tone="success" title={notice} action={<Button variant="plain" onClick={() => setNotice(null)}>Dismiss</Button>} />}
      <Button onClick={() => setEditing('new')}>Add staff</Button>
      <GroupedList header="Staff" footer="Everyone with a PIN appears on the register’s sign-in screen.">
        {active.map((m) => (
          <ListRow
            key={m.id}
            title={
              <>
                {m.name}
                {m.id === me.member.id && <span className="ml-2 text-footnote text-fg-muted">(you)</span>}
              </>
            }
            detail={`${ROLE_LABEL[m.role]}${m.hasPin ? '' : ' · no PIN yet'}${m.hasEmail ? ' · email sign-in' : ''}`}
            trailing={
              m.id === me.member.id || outranks(me.role, m.role) ? (
                <Button variant="tinted" onClick={() => setEditing(m.id)} aria-label={`Edit ${m.name}`}>
                  Edit
                </Button>
              ) : null
            }
          />
        ))}
      </GroupedList>
      {off.length > 0 && (
        <GroupedList header="Turned off" footer="They can’t sign in. Their past sales keep their name.">
          {off.map((m) => (
            <ListRow
              key={m.id}
              title={m.name}
              detail={ROLE_LABEL[m.role]}
              trailing={
                outranks(me.role, m.role) ? (
                  <Button variant="tinted" onClick={() => setEditing(m.id)} aria-label={`Edit ${m.name}`}>
                    Edit
                  </Button>
                ) : null
              }
            />
          ))}
        </GroupedList>
      )}
      <StaffEditor key={String(editing)} member={editing && editing !== 'new' ? members.find((m) => m.id === editing) ?? null : null} open={editing !== null} myRole={me.role} myId={me.member.id} onClose={() => setEditing(null)} onSaved={done} />
    </div>
  );
}

function StaffEditor({
  member,
  open,
  myRole,
  myId,
  onClose,
  onSaved,
}: {
  member: Member | null;
  open: boolean;
  myRole: Role;
  myId: string;
  onClose: () => void;
  onSaved: (msg: string) => Promise<void>;
}) {
  const isNew = !member;
  const self = member?.id === myId;
  const [id] = useState(() => member?.id ?? crypto.randomUUID());
  const [name, setName] = useState(member?.name ?? '');
  const [role, setRole] = useState<'cashier' | 'manager'>(member?.role === 'manager' ? 'manager' : 'cashier');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const [limitHit, setLimitHit] = useState(false);

  const changingPin = isNew || pin.length > 0;
  const pinProblem = changingPin ? (weakPinReason(pin) ?? (pin !== pin2 ? 'The two PINs don’t match' : null)) : null;
  const problem = !name.trim() ? 'Enter a name' : pinProblem;
  const canPickManager = myRole === 'owner';

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    try {
      const msg = await fn();
      await onSaved(msg);
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
      setLimitHit(isPlanLimit(e));
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    setTouched(true);
    if (problem) return;
    void run(async () => {
      if (isNew) {
        await api(`/api/members/${id}`, { method: 'PUT', body: { name: name.trim(), role, pin } });
        return `${name.trim()} added. They can sign in on any register with their PIN.`;
      }
      const patch: Record<string, unknown> = {};
      if (name.trim() !== member.name) patch.name = name.trim();
      if (member.role !== 'owner' && role !== member.role) patch.role = role;
      if (!member.active) patch.active = true;
      if (Object.keys(patch).length) await api(`/api/members/${member.id}`, { method: 'PATCH', body: patch });
      if (pin) await api(`/api/members/${member.id}/pin`, { method: 'PUT', body: { pin, ...(self ? { currentPin } : {}) } });
      return `${name.trim()} saved.`;
    });
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={isNew ? 'Add staff' : self ? 'Your details' : `Edit ${member.name}`}
      footer={
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <Button size="lg" block loading={busy} onClick={save}>
            {isNew ? 'Add to staff' : member.active ? 'Save' : `Save and turn ${member.name} back on`}
          </Button>
          {!isNew && !self && member.active && member.role !== 'owner' && (
            <Button variant="destructive-plain" size="lg" block onClick={() => setConfirmOff(true)}>
              Turn off {member.name}
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        <div className="space-y-4 rounded-md bg-surface p-4 shadow-1">
          <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} hint="Shown on the register sign-in screen and on receipts." autoFocus={isNew} />
          {member?.role !== 'owner' && (
            <div>
              <p className="mb-2 text-footnote font-semibold text-fg">Role</p>
              <RadioCards
                label="Role"
                value={role}
                onChange={(v) => (v === 'manager' && !canPickManager ? null : setRole(v))}
                options={[
                  { value: 'cashier', label: 'Cashier', description: 'Sells, runs the queue, reprints receipts, marks items sold out.' },
                  ...(canPickManager || role === 'manager'
                    ? [{ value: 'manager' as const, label: 'Manager', description: 'Also edits the menu, adds cashiers, sets up registers, and approves discounts and voids with their PIN.' }]
                    : []),
                ]}
              />
            </div>
          )}
        </div>
        <div className="space-y-4 rounded-md bg-surface p-4 shadow-1">
          <p className="text-headline text-fg">{isNew ? 'PIN' : self ? 'Change your PIN' : `Reset ${member.name}’s PIN`}</p>
          {!isNew && <p className="text-footnote text-fg-muted">Leave empty to keep the current PIN.</p>}
          {self && member.hasPin && (
            <TextField label="Current PIN" type="password" inputMode="numeric" autoComplete="current-password" maxLength={6} value={currentPin} onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, ''))} />
          )}
          <TextField
            label={isNew ? 'PIN (4 to 6 digits)' : 'New PIN (4 to 6 digits)'}
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            hint={isNew ? 'Tell them the PIN in person. Not 1111 or 1234.' : undefined}
          />
          <TextField label="Type the PIN again" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))} />
        </div>
        {limitHit && error ? <PlanLimitBanner message={error} /> : (error || (touched && problem)) && <Banner tone="danger" title={error ?? problem!} />}
      </div>
      {member && (
        <ConfirmSheet
          open={confirmOff}
          onOpenChange={setConfirmOff}
          title={`Turn off ${member.name}?`}
          description={`${member.name} is signed out everywhere and can’t sign in. Their past sales keep their name. You can turn them back on later.`}
          confirmLabel={`Turn off ${member.name}`}
          onConfirm={() =>
            run(async () => {
              await api(`/api/members/${member.id}`, { method: 'PATCH', body: { active: false } });
              return `${member.name} is turned off.`;
            })
          }
        />
      )}
    </Sheet>
  );
}
