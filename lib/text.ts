const STOP = new Set([
  "what",
  "does",
  "the",
  "latest",
  "about",
  "how",
  "is",
  "it",
  "a",
  "an",
  "of",
  "for",
  "in",
  "on",
  "to",
  "and",
  "or",
  "with",
  "should",
  "would",
  "can",
  "do",
  "say",
  "from",
  "this",
  "that",
  "worth",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "its",
  "into",
  "over",
  "than",
  "then",
  "them",
  "their",
  "there",
  "have",
  "has",
  "had",
  "not",
  "but",
  "you",
  "your",
  "our",
  "who",
  "why",
  "when",
  "where",
  "which",
  "will",
  "just",
  "evidence",
]);

export function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Model prose sometimes arrives with dash characters. UI copy stays plain. */
export function plain(value: string): string {
  return collapse(value.replace(/[\u2014\u2013\u2015]/g, ", "));
}

export function normalize(value: string): string {
  return collapse(value).toLowerCase();
}

export function decodeEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCodePoint(n) : "";
    });
}

export function searchTerms(question: string): string {
  const words = question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2 && !STOP.has(word));
  const picked = words.slice(0, 8);
  return picked.join(" ") || collapse(question).slice(0, 120);
}

export function questionTokens(question: string): string[] {
  return searchTerms(question).split(" ").filter(Boolean);
}

export function clip(value: string, max: number): string {
  const clean = collapse(value);
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trim()}…`;
}

function startsAtBoundary(value: string): boolean {
  return /^[A-Z0-9]/.test(value) || /^["“][A-Z0-9]/.test(value);
}

function nextSentenceIndex(value: string): number {
  const match = /[.!?]\s+([A-Z0-9])/.exec(value);
  if (!match || match.index === undefined || match[1] === undefined) return -1;
  return match.index + match[0].length - 1;
}

/**
 * A fetched snippet sometimes opens mid-sentence (", facts) from a given story").
 * Move to the next sentence when one is there, otherwise to the next word.
 * The result stays a verbatim slice so the quote check can still find it.
 */
export function alignExcerpt(value: string): string {
  const clean = collapse(value);
  if (clean.length < 24 || startsAtBoundary(clean)) return clean;
  const next = nextSentenceIndex(clean);
  if (next > 0 && clean.length - next >= 40) return clean.slice(next);
  const broken = /^(?:[,;:)\]}"'`\s]*\S{0,24}\))\s+/.exec(clean);
  if (broken && clean.length - broken[0].length >= 24) {
    return alignExcerpt(clean.slice(broken[0].length));
  }
  const word = clean.search(/[A-Za-z0-9]/);
  if (word > 0 && clean.length - word >= 24) return clean.slice(word);
  return clean;
}

export function firstSentence(value: string): string {
  const clean = alignExcerpt(collapse(value));
  const match = clean.match(/^(.{40,}?[.!?])\s/);
  if (match) return match[1];
  return clip(clean, 220);
}

export function overlapRatio(question: string, text: string): number {
  const tokens = questionTokens(question);
  if (tokens.length === 0) return 0;
  const hay = normalize(text);
  const hits = tokens.filter((token) => hay.includes(token)).length;
  return hits / tokens.length;
}

export function parseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

function decodeJsonString(body: string): string {
  const trimmed = body.replace(/"\s*\}?\s*$/, "");
  try {
    return JSON.parse(`"${trimmed}"`) as string;
  } catch {
    return trimmed.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
}

function unwrapProse(value: string): string {
  const parsed = parseJsonObject(value);
  if (typeof parsed?.prose === "string" && parsed.prose.trim()) {
    const start = value.indexOf("{");
    const end = value.lastIndexOf("}");
    if (start >= 0 && end > start) return `${value.slice(0, start)}${parsed.prose}${value.slice(end + 1)}`;
    return parsed.prose;
  }
  const matched = /\{\s*"prose"\s*:\s*"((?:\\.|[^"\\])*)/.exec(value);
  if (!matched || matched.index === undefined) return value;
  const prose = decodeJsonString(matched[1]);
  const tail = value.slice(matched.index + matched[0].length).replace(/^"\s*\}?/, "");
  return `${value.slice(0, matched.index)}${prose}${tail}`;
}

/** Model seats are asked for {"prose":"..."}. The sabha should show that prose, never the fence. */
export function readableMessage(value: string): string {
  if (!value.includes("```") && !/"prose"\s*:/.test(value)) return value;
  let text = value;
  if (/```(?:json)?/i.test(text)) {
    const closed = /```(?:json)?\s*([\s\S]*?)```/i;
    text = closed.test(text)
      ? text.replace(/```(?:json)?\s*([\s\S]*?)```/gi, (_, inner: string) => unwrapProse(inner))
      : unwrapProse(text.replace(/```(?:json)?/gi, ""));
  }
  if (/"prose"\s*:/.test(text)) text = unwrapProse(text);
  const cleaned = text.replace(/[ \t]+\n/g, "\n").trim();
  return cleaned || value;
}

export function numbersIn(text: string): string[] {
  const found = text.match(/\d[\d,.]*/g) ?? [];
  return found.filter((item) => item.replace(/\D/g, "").length >= 2);
}

export function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function safeId(prefix: string, index: number): string {
  return `${prefix}${index}`;
}
