import { expect, test, vi } from "vitest";
import { resolveSelectedSpaces } from "../src/modules/chat/chat-spaces.js";

const selectedNames = ["2025 | Section E", "2025 | General"];
const space = (name: string, displayName: string, spaceType = "SPACE") => ({ name, displayName, spaceType });

test("selects exact names across pages and trims surrounding whitespace", async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({
      spaces: [space("spaces/first", "2025 | Section E "), space("spaces/other", "2025 | general")],
      nextPageToken: "next",
    }))
    .mockResolvedValueOnce(Response.json({ spaces: [space("spaces/second", "2025 | General")] }));

  await expect(resolveSelectedSpaces({ accessToken: "fixture", names: selectedNames.map((name) => ` ${name} `) }, fetcher))
    .resolves.toEqual([
      { displayName: selectedNames[0], status: "MATCHED", externalSpaceId: "spaces/first" },
      { displayName: selectedNames[1], status: "MATCHED", externalSpaceId: "spaces/second" },
    ]);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get("pageSize")).toBe("100");
  expect(new URL(String(fetcher.mock.calls[1][0])).searchParams.get("pageToken")).toBe("next");
});

test.each([
  ["excludes direct messages", [space("spaces/dm", selectedNames[0], "DIRECT_MESSAGE")], "NOT_FOUND"],
  ["reports ambiguous names", [space("spaces/one", selectedNames[0]), space("spaces/two", selectedNames[0])], "AMBIGUOUS"],
  ["reports missing names", [], "NOT_FOUND"],
] as const)("%s", async (_label, spaces, status) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ spaces }));
  await expect(resolveSelectedSpaces({ accessToken: "fixture", names: [selectedNames[0]] }, fetcher))
    .resolves.toEqual([{ displayName: selectedNames[0], status }]);
});
