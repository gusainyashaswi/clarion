const dayMs = 24 * 60 * 60 * 1000;
// These thresholds describe the OAuth Testing-mode window. A token can stop working sooner.
const testingWindowDays = 7;
const warningDays = 2;

export function tokenExpiryStatus({ credentialCreatedAt, now }: {
  credentialCreatedAt: Date;
  now: Date;
}): { daysIssued: number; daysRemaining: number; state: "ok" | "soon" | "expired" } {
  const daysIssued = Math.max(0, Math.floor((now.getTime() - credentialCreatedAt.getTime()) / dayMs));
  // Count a partial day left until expiry, so zero starts at the actual seven-day boundary.
  const daysRemaining = Math.max(0, testingWindowDays - daysIssued);
  const state = daysRemaining === 0 ? "expired" : daysRemaining <= warningDays ? "soon" : "ok";
  return { daysIssued, daysRemaining, state };
}
