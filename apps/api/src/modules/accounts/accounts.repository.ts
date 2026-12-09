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

const accountSummary = {
  id: true,
  email: true,
  status: true,
  grantedScopes: true,
  createdAt: true,
  updatedAt: true,
  sourceId: true,
} as const;

export async function listAccountsForUser(userId: string) {
  const { prisma } = await import("@clarion/database");
  return prisma.connectedAccount.findMany({
    where: { userId, provider: "gmail" },
    select: accountSummary,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
  });
}

export async function listAccountTokenTimestamps(userId: string) {
  const { prisma } = await import("@clarion/database");
  return prisma.connectedAccount.findMany({
    where: { userId },
    select: { provider: true, status: true, credential: { select: { createdAt: true } } },
    orderBy: [{ provider: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
}

export async function findAccountForUser(userId: string, accountId: string) {
  const { prisma } = await import("@clarion/database");
  return prisma.connectedAccount.findUnique({
    where: { id: accountId, userId, provider: "gmail" },
    select: accountSummary,
  });
}

export async function loadEncryptedRefreshToken(connectedAccountId: string) {
  const { prisma } = await import("@clarion/database");
  const credential = await prisma.oAuthCredential.findUnique({
    where: { connectedAccountId },
    select: { encryptedRefreshToken: true },
  });
  return credential?.encryptedRefreshToken;
}

export async function markAccountDisconnected(
  accountId: string,
  now: Date,
  revokedCiphertext: string,
): Promise<void> {
  const { prisma } = await import("@clarion/database");
  await prisma.$transaction(async (transaction) => {
    const account = await transaction.connectedAccount.findUniqueOrThrow({
      where: { id: accountId },
      select: { sourceId: true },
    });

    // Take locks in the same order as connect: source, account, then credential.
    if (account.sourceId) {
      await transaction.source.update({
        where: { id: account.sourceId },
        data: { status: "disconnected", updatedAt: now },
        select: { id: true },
      });
    }
    const updated = await transaction.connectedAccount.updateMany({
      where: { id: accountId, credential: { is: { encryptedRefreshToken: revokedCiphertext } } },
      data: { status: "disconnected", updatedAt: now },
    });
    if (updated.count === 0) {
      const current = await transaction.connectedAccount.findUniqueOrThrow({
        where: { id: accountId },
        select: { status: true },
      });
      if (current.status !== "disconnected") {
        // The account was reconnected after revocation began. Roll back the source update.
        throw new Error("Connected account changed during revocation");
      }
      return;
    }
    await transaction.oAuthCredential.delete({ where: { connectedAccountId: accountId } });
  });
}
