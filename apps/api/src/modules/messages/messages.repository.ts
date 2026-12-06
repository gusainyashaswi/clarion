export async function summarizeMessagesForUser(userId: string) {
  const { prisma } = await import("@clarion/database");
  const groups = await prisma.message.groupBy({
    by: ["processingStatus"],
    where: { userId },
    _count: { _all: true },
  });

  const summary = { pending: 0, processed: 0, failed: 0, total: 0 };
  for (const group of groups) {
    summary[group.processingStatus] = group._count._all;
    summary.total += group._count._all;
  }
  return summary;
}
