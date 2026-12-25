import { useSyncExternalStore } from 'react';
import { storage } from './storage';

const ACCOUNT_KEY = 'pos.token';
const REFRESH_KEY = 'pos.refresh';
const DEVICE_KEY = 'pos.device';
const STAFF_KEY = 'pos.staff';
const BROWSER_ID_KEY = 'pos.deviceId';
const SAVED = 'pos.saved.';

export interface RegisteredDevice {
  token: string;
  id: string;
  name: string;
}

export interface StaffSession {
  token: string;
  member: { id: string; name: string; role: 'owner' | 'manager' | 'cashier' };
}

/**
 * Three kinds of sign-in live on a device:
 *  - account: an owner or manager signed in by email (their own phone, or while setting up)
 *  - device:  this device is a registered register of one business (no person yet)
 *  - staff:   someone signed in on that register with their PIN
 * API calls use the staff session when there is one, otherwise the account sign-in.
 */
export const session = {
  token: () => session.staff()?.token || storage.get(ACCOUNT_KEY) || null,
  account: () => storage.get(ACCOUNT_KEY) || null,
  refreshToken: () => storage.get(REFRESH_KEY) || null,

  signIn: (token: string, refreshToken?: string | null) => {
    storage.set(ACCOUNT_KEY, token.trim());
    storage.set(REFRESH_KEY, refreshToken ?? '');
    changed();
  },
  signOut: () => {
    storage.set(ACCOUNT_KEY, '');
    storage.set(REFRESH_KEY, '');
    storage.clear(`${SAVED}account`);
    changed();
  },

  device: (): RegisteredDevice | null => readJson<RegisteredDevice>(DEVICE_KEY),
  /** After registering, the owner's email sign-in leaves this device: from now on it is a register. */
  becomeRegister: (d: RegisteredDevice) => {
    storage.set(DEVICE_KEY, JSON.stringify(d));
    storage.set(STAFF_KEY, '');
    storage.set(ACCOUNT_KEY, '');
    storage.set(REFRESH_KEY, '');
    changed();
  },
  forgetRegister: () => {
    storage.clear(SAVED);
    storage.set(DEVICE_KEY, '');
    storage.set(STAFF_KEY, '');
    changed();
  },

  staff: (): StaffSession | null => readJson<StaffSession>(STAFF_KEY),
  startStaff: (s: StaffSession) => {
    storage.set(STAFF_KEY, JSON.stringify(s));
    changed();
  },
  /** Back to the PIN screen. The cart stays on the device. */
  lock: () => {
    storage.set(STAFF_KEY, '');
    changed();
  },
};

/**
 * The last good answer for this sign-in, so the app also opens without internet. Kept per person and
 * removed when they sign out or the register is taken away.
 */
export const savedCopy = {
  key: (what: string) => {
    const [device, staff] = [session.device(), session.staff()];
    return `${SAVED}${device ? `${device.id}.${staff?.member.id ?? ''}` : 'account'}.${what}`;
  },
  read: <T>(key: string): T | null => readJson<T>(key),
  write: (key: string, value: unknown) => storage.set(key, JSON.stringify(value)),
};

function readJson<T>(key: string): T | null {
  const raw = storage.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function changed() {
  window.dispatchEvent(new Event('pos:session'));
}

const subscribe = (cb: () => void) => {
  window.addEventListener('pos:session', cb);
  window.addEventListener('storage', cb);
  return () => {
    window.removeEventListener('pos:session', cb);
    window.removeEventListener('storage', cb);
  };
};

export type SessionMode = 'staff' | 'register' | 'account' | 'none';

/** Which screen family to show, re-rendered whenever any sign-in changes. */
export function useSessionMode(): SessionMode {
  return useSyncExternalStore(subscribe, () => {
    if (session.device()) return session.staff() ? 'staff' : 'register';
    return session.account() ? 'account' : 'none';
  });
}

/**
 * The id sent with every order: the registered register's id, or a random id for this browser
 * when an owner sells from their own phone.
 */
export function deviceId(): string {
  const registered = session.device();
  if (registered) return registered.id;
  let id = storage.get(BROWSER_ID_KEY);
  if (!id) {
    id = crypto.randomUUID();
    storage.set(BROWSER_ID_KEY, id);
  }
  return id;
}
