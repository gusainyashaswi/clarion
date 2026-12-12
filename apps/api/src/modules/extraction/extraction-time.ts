import { ClassifierError, type ExtractionResult } from "@clarion/ai";

export const defaultZone = "Asia/Kolkata";
const dayMs = 86_400_000;

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  try {
    if (!/^[A-Za-z][\w+-]*(?:\/[\w+-]+)*$/.test(timeZone)) {
      throw new RangeError("Invalid zone name");
    }
    return new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" });
  } catch {
    throw new ClassifierError("AI_INVALID_OUTPUT");
  }
}

function offsetAt(formatter: Intl.DateTimeFormat, timestamp: number): number {
  const label = formatter.formatToParts(timestamp).find(({ type }) => type === "timeZoneName")?.value;
  if (label === "GMT") {
    return 0;
  }
  const parts = /^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(label ?? "");
  if (!parts) {
    throw new ClassifierError("AI_INVALID_OUTPUT");
  }
  const [, sign, hours, minutes, seconds = "0"] = parts;
  return (sign === "-" ? -1 : 1) * (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000;
}

function localToUtc(value: string | null | undefined, formatter: Intl.DateTimeFormat): Date | null {
  if (value == null) {
    return null;
  }
  const wallClock = Date.parse(`${value}:00Z`);
  // Try the neighboring offsets and round-trip them. Gaps and repeated wall times have no unique instant.
  const offsets = new Set([-dayMs, 0, dayMs].map((shift) => offsetAt(formatter, wallClock + shift)));
  const matches = [...offsets].map((offset) => wallClock - offset)
    .filter((instant) => instant + offsetAt(formatter, instant) === wallClock);
  if (matches.length !== 1) {
    throw new ClassifierError("AI_INVALID_OUTPUT");
  }
  return new Date(matches[0]);
}

export function kolkataMidnightUtc(date: string): Date {
  return localToUtc(`${date}T00:00`, zoneFormatter(defaultZone))!;
}

export function extractionReferenceTime(sentAt: Date): string {
  const offset = offsetAt(zoneFormatter(defaultZone), sentAt.getTime());
  const shifted = new Date(sentAt.getTime() + offset).toISOString().slice(0, -1);
  const minutes = Math.floor(Math.abs(offset) / 60_000);
  const hoursPart = String(Math.floor(minutes / 60)).padStart(2, "0");
  const minutesPart = String(minutes % 60).padStart(2, "0");
  return `${shifted}${offset < 0 ? "-" : "+"}${hoursPart}:${minutesPart}`;
}

export function convertExtractionTimes(fields: Extract<ExtractionResult, { status: "extracted" }>["fields"]) {
  const event = "startLocal" in fields ? fields : undefined;
  const startsAt = event?.startLocal;
  const endsAt = event?.endLocal;
  const registrationDeadline = event?.registrationDeadlineLocal;
  const applicationDeadline = "applicationDeadlineLocal" in fields ? fields.applicationDeadlineLocal : null;
  const zone = fields.timezoneName ?? defaultZone;
  const formatter = zoneFormatter(zone);
  return {
    name: fields.name, organizer: fields.organizer, registrationUrl: fields.registrationUrl,
    timezoneName: fields.timezoneName ?? (startsAt || endsAt || registrationDeadline || applicationDeadline ? zone : null),
    location: event?.location ?? null,
    startsAt: localToUtc(startsAt, formatter),
    endsAt: localToUtc(endsAt, formatter),
    registrationDeadline: localToUtc(registrationDeadline, formatter),
    applicationDeadline: localToUtc(applicationDeadline, formatter),
  };
}
