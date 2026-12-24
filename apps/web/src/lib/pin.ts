/**
 * Same rule as the API (apps/api/src/tenant/pins.ts), checked here first so the owner hears
 * about an easy PIN before anything is sent. The server still decides.
 */
export function weakPinReason(pin: string): string | null {
  if (!/^\d{4,6}$/.test(pin)) return 'PIN must be 4 to 6 digits';
  const d = [...pin].map(Number);
  if (d.every((x) => x === d[0])) return 'Pick a PIN that isn’t one digit repeated';
  const steps = d.slice(1).map((x, i) => x - d[i]!);
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) return 'Pick a PIN that isn’t a straight run like 1234';
  return null;
}
