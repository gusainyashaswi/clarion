export async function upsertGoogleAccount(input: {
  userId: string;
  externalAccountId: string;
  email: string;
  grantedScopes: string[];
  encryptedRefreshToken: string;
}) {
  const { prisma } = await import("@clarion/database");
  const { userId, externalAccountId, email, grantedScopes, encryptedRefreshToken } = input;
  const identity = { userId, provider: "gmail" as const, externalAccountId };
  const where = { userId_provider_externalAccountId: identity };

  return prisma.$transaction(async (transaction) => {
    const sourceValues = { status: "active" as const, displayName: email };
    const source = await transaction.source.upsert({
      where,
      create: { ...identity, ...sourceValues },
      update: sourceValues,
      select: { id: true },
    });

    const accountValues = { email, status: "active" as const, grantedScopes, sourceId: source.id };
    const account = await transaction.connectedAccount.upsert({
      where,
      create: { ...identity, ...accountValues },
      update: accountValues,
      select: { id: true, email: true, status: true, grantedScopes: true },
    });

    const credentialValues = { encryptedRefreshToken, keyVersion: 1 };
    await transaction.oAuthCredential.upsert({
      where: { connectedAccountId: account.id },
      create: { connectedAccountId: account.id, ...credentialValues },
      update: credentialValues,
      select: { id: true },
    });
    return account;
  });
}
