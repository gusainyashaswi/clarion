const publicUser = {
  id: true,
  email: true,
  displayName: true,
  createdAt: true,
} as const;

export async function findUserByEmail(email: string) {
  const { prisma } = await import("@clarion/database");
  return prisma.user.findUnique({ where: { email }, select: publicUser });
}

export async function createUserWithProfile(data: {
  email: string;
  passwordHash: string;
  displayName?: string;
}) {
  const { prisma } = await import("@clarion/database");
  return prisma.$transaction(async (transaction) => {
    const user = await transaction.user.create({ data, select: publicUser });
    await transaction.userProfile.create({ data: { userId: user.id } });
    return user;
  });
}

export async function findUserForLogin(email: string) {
  const { prisma } = await import("@clarion/database");
  return prisma.user.findUnique({
    where: { email },
    select: { ...publicUser, passwordHash: true },
  });
}

export async function createSession(data: { userId: string; tokenHash: string; expiresAt: Date }) {
  const { prisma } = await import("@clarion/database");
  try {
    return await prisma.session.create({ data, select: { id: true } });
  } catch {
    // Prisma errors can include query arguments, including the token hash.
    throw new Error("Could not create session");
  }
}

export async function findActiveSessionByTokenHash(tokenHash: string, now: Date) {
  const { prisma } = await import("@clarion/database");
  try {
    return await prisma.session.findUnique({
      where: { tokenHash, revokedAt: null, expiresAt: { gt: now } },
      select: { id: true, user: { select: publicUser } },
    });
  } catch {
    throw new Error("Could not look up session");
  }
}

export async function revokeSession(sessionId: string, now: Date): Promise<void> {
  const { prisma } = await import("@clarion/database");
  await prisma.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: now },
  });
}
