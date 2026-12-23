// Picking when an email or a text goes out: values are the date picker's
// local "YYYY-MM-DDTHH:MM".

export function localStamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// The quick choices under "Send at": in an hour, tomorrow at 9, next Monday at 9.
export function laterPresets(): { label: string; value: string }[] {
  const hour = new Date(Date.now() + 60 * 60_000);
  hour.setSeconds(0, 0);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const monday = new Date();
  // next Monday, a week out when today is Monday
  monday.setDate(monday.getDate() + (((8 - monday.getDay()) % 7) || 7));
  monday.setHours(9, 0, 0, 0);
  return [
    { label: 'In 1 hour', value: localStamp(hour) },
    { label: 'Tomorrow, 9:00 AM', value: localStamp(tomorrow) },
    { label: 'Monday, 9:00 AM', value: localStamp(monday) }
  ];
}

// at least a minute from now
export function laterOk(value: string): boolean {
  const at = new Date(value).getTime();
  return !Number.isNaN(at) && at > Date.now() + 60_000;
}
