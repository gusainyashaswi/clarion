const defaultZone = "Asia/Kolkata";

export function formatDisplayDate(iso: string, zone = defaultZone): string {
  // Dates without a time represent a calendar day independent of any offset.
  const timeZone = /^\d{4}-\d{2}-\d{2}$/u.test(iso) ? "UTC" : zone;
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone }).format(new Date(iso));
}

export function formatDisplayDateTime(iso: string, zone = defaultZone): string {
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium", timeStyle: "short", hourCycle: "h12", timeZone: zone,
  }).format(new Date(iso)).replace(/\b(?:AM|PM)\b/gu, (period) => period.toLowerCase());
}
