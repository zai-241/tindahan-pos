import { useEffect } from 'react';
import { AppShell, NavLink } from '@/components/AppShell';
import { useAppData } from '@/features/appData';
import { atLeast, type Role } from '@/features/types';
import { cn } from '@/lib/cn';
import { navigate } from '@/lib/router';
import { Billing } from './manage/Billing';
import { BusinessSettings } from './manage/BusinessSettings';
import { MenuManager } from './manage/MenuManager';
import { Registers } from './manage/Registers';
import { Reports } from './manage/Reports';
import { Shift } from './manage/Shift';
import { StaffManager } from './manage/StaffManager';
import { Stock } from './manage/Stock';

export type Section = 'menu' | 'reports' | 'stock' | 'shift' | 'staff' | 'registers' | 'business' | 'billing';

const SECTIONS: { id: Section; label: string; min: Role }[] = [
  { id: 'menu', label: 'Menu', min: 'cashier' },
  { id: 'shift', label: 'Shift', min: 'cashier' },
  { id: 'reports', label: 'Reports', min: 'manager' },
  { id: 'stock', label: 'Stock', min: 'manager' },
  { id: 'staff', label: 'Staff', min: 'manager' },
  { id: 'registers', label: 'Registers', min: 'manager' },
  { id: 'business', label: 'Business', min: 'owner' },
  { id: 'billing', label: 'Plan', min: 'owner' },
];

/**
 * Menu, staff, registers and business settings. Each person sees only what their role may
 * change (a cashier sees the menu with sold-out switches). The API checks every change again.
 */
export function Manage({ section }: { section: Section }) {
  const { me } = useAppData();
  const visible = SECTIONS.filter((s) => atLeast(me.role, s.min));
  const allowed = visible.some((s) => s.id === section);

  useEffect(() => {
    if (!allowed) navigate('/manage', { replace: true });
  }, [allowed]);

  return (
    <AppShell wide>
      <h1 className="mb-3 text-title2 text-fg">Manage</h1>
      {visible.length > 1 && (
        <nav aria-label="Manage sections" className="mb-4 flex gap-2 overflow-x-auto pb-1">
          {visible.map((s) => {
            const active = s.id === section;
            return (
              <NavLink
                key={s.id}
                href={s.id === 'menu' ? '/manage' : `/manage/${s.id}`}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'pressable flex h-12 shrink-0 items-center rounded-full px-5 text-body font-semibold',
                  active ? 'bg-accent text-on-accent' : 'bg-surface text-fg shadow-1 active:bg-surface-pressed',
                )}
              >
                {s.label}
              </NavLink>
            );
          })}
        </nav>
      )}
      {!allowed || section === 'menu' ? (
        <MenuManager />
      ) : section === 'shift' ? (
        <Shift />
      ) : section === 'reports' ? (
        <Reports />
      ) : section === 'stock' ? (
        <Stock />
      ) : section === 'staff' ? (
        <StaffManager />
      ) : section === 'registers' ? (
        <Registers />
      ) : section === 'billing' ? (
        <Billing />
      ) : (
        <BusinessSettings />
      )}
    </AppShell>
  );
}
