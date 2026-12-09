import { z } from "zod";
import { AppError } from "../../errors/app-error.js";

const pageSchema = z.object({
  spaces: z.array(z.object({
    name: z.string().regex(/^spaces\/[^/]+$/),
    spaceType: z.string(),
    displayName: z.string().optional(),
  })).default([]),
  nextPageToken: z.string().optional(),
});

export type SelectedSpace =
  | { displayName: string; status: "MATCHED"; externalSpaceId: string }
  | { displayName: string; status: "NOT_FOUND" | "AMBIGUOUS" };

export async function resolveSelectedSpaces(
  { accessToken, names }: { accessToken: string; names: readonly string[] },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<SelectedSpace[]> {
  const configuredNames = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  const matches = new Map(configuredNames.map((name) => [name, new Set<string>()]));
  if (!configuredNames.length) return [];

  try {
    let pageToken: string | undefined;
    const seenTokens = new Set<string>();
    do {
      const url = new URL("https://chat.googleapis.com/v1/spaces");
      url.searchParams.set("pageSize", "100");
      url.searchParams.set("fields", "spaces(name,spaceType,displayName),nextPageToken");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const response = await fetchImpl(url, {
        headers: { authorization: `Bearer ${accessToken}` },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error();
      const page = pageSchema.parse(await response.json());
      for (const space of page.spaces) {
        if (space.spaceType === "SPACE" && space.displayName) {
          matches.get(space.displayName.trim())?.add(space.name);
        }
      }
      pageToken = page.nextPageToken;
      if (pageToken) {
        if (seenTokens.has(pageToken)) throw new Error();
        seenTokens.add(pageToken);
      }
    } while (pageToken);
  } catch {
    // The upstream response can contain space names, IDs, or credentials.
    throw new AppError("Could not list Google Chat spaces", 502, "CHAT_SPACES_LIST_FAILED", true);
  }

  return configuredNames.map((displayName) => {
    const ids = matches.get(displayName)!;
    if (ids.size === 0) return { displayName, status: "NOT_FOUND" };
    if (ids.size > 1) return { displayName, status: "AMBIGUOUS" };
    return { displayName, status: "MATCHED", externalSpaceId: [...ids][0] };
  });
}
