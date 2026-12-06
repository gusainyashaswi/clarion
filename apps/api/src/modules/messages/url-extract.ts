export const PROCESSING_VERSION = 1;

export interface ExtractedUrl {
  url: string;
  host: string;
  position: number;
}

const trackingNames = new Set(["fbclid", "gclid", "_hsenc", "_hsmi"]);

function trimPunctuation(candidate: string): string {
  let depth = 0;
  const unmatchedClosing = new Set<number>();
  for (let index = 0; index < candidate.length; index += 1) {
    if (candidate[index] === "(") {
      depth += 1;
    } else if (candidate[index] === ")") {
      if (depth) {
        depth -= 1;
      } else {
        unmatchedClosing.add(index);
      }
    }
  }

  let end = candidate.length;
  while (/[.,;:!?'’”]/.test(candidate[end - 1] ?? "") || unmatchedClosing.has(end - 1)) {
    end -= 1;
  }
  return candidate.slice(0, end);
}

export function extractUrls(content?: string): ExtractedUrl[] {
  const urls = new Map<string, ExtractedUrl>();
  for (const match of (content ?? "").matchAll(/\bhttps?:\/\/[^\s<>"'“”‘’]+/gi)) {
    const parsed = URL.parse(trimPunctuation(match[0]));
    if (!parsed || parsed.username || parsed.password) {
      continue;
    }

    // Keep the original spelling and order of the retained query segments.
    const query = parsed.search.slice(1).split("&").filter((segment) => {
      const name = (new URLSearchParams(segment).keys().next().value ?? "").toLowerCase();
      return !name.startsWith("utm_") && !name.startsWith("mc_") && !trackingNames.has(name);
    });
    parsed.search = query.some(Boolean) ? query.join("&") : "";
    parsed.hash = "";
    const url = parsed.href;
    if (!urls.has(url)) {
      urls.set(url, { url, host: parsed.hostname, position: match.index });
    }
  }
  return [...urls.values()];
}
