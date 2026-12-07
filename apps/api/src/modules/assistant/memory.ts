import type { GroundingItem } from "@clarion/ai";

type MessageItem = Extract<GroundingItem, { kind: "message" }>;
type StoredItem = Exclude<GroundingItem, MessageItem> | Omit<MessageItem, "subject" | "excerpt">;

type MemoryEntry = {
  userId: string;
  allowedIds: Set<string>;
  items: StoredItem[];
  routeKind: "routed";
  turns: number;
  expiresAt: number;
};

const idleMs = 30 * 60_000;
const followUpLimit = 3;

export function createConversationMemory({ capacity = 500, now = Date.now } = {}) {
  const entries = new Map<string, MemoryEntry>();

  return {
    clear(sessionId: string) {
      entries.delete(sessionId);
    },

    remember(sessionId: string, userId: string, items: GroundingItem[], allowedIds: Set<string>) {
      const time = now();
      for (const [key, entry] of entries) {
        if (entry.expiresAt <= time) {
          entries.delete(key);
        }
      }
      entries.delete(sessionId);
      if (entries.size >= capacity) {
        const oldest = entries.keys().next();
        if (!oldest.done) {
          entries.delete(oldest.value);
        }
      }
      const stored = items.map((item): StoredItem => {
        if (item.kind !== "message") {
          return item;
        }
        const { id, kind, sentAt, rank, processingStatus, classification } = item;
        return { id, kind, sentAt, rank, processingStatus, classification };
      });
      entries.set(sessionId, {
        userId, items: structuredClone(stored), allowedIds: new Set(allowedIds),
        routeKind: "routed", turns: 0, expiresAt: time + idleMs,
      });
    },

    takeFollowUp(sessionId: string, userId: string) {
      const entry = entries.get(sessionId);
      const time = now();
      if (entry && entry.expiresAt <= time) {
        entries.delete(sessionId);
      }
      if (!entry || entry.expiresAt <= time || entry.userId !== userId) {
        return { status: "missing" as const };
      }
      if (entry.turns >= followUpLimit) {
        return { status: "exhausted" as const, turns: entry.turns, count: entry.items.length };
      }
      // Reserve the turn before any asynchronous model work.
      entry.turns++;
      entry.expiresAt = time + idleMs;
      return { status: "ready" as const, entry: structuredClone(entry) };
    },
  };
}
