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
