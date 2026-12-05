type Bucket = { count: number; reset: number };

export type Gate = { ok: true; release: () => void } | { ok: false; reason: "rate" | "busy" };

export function createGuard(limit = 12, windowMs = 60_000, maxFlight = 4) {
  const buckets = new Map<string, Bucket>();
  let inFlight = 0;

  function takeSlot(ip: string, now = Date.now()): Gate {
    const key = ip || "local";
    const current = buckets.get(key);
    if (!current || now > current.reset) {
      buckets.set(key, { count: 1, reset: now + windowMs });
    } else if (current.count >= limit) {
      return { ok: false, reason: "rate" };
    } else {
      current.count += 1;
    }
    if (inFlight >= maxFlight) return { ok: false, reason: "busy" };
    inFlight += 1;
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        inFlight = Math.max(0, inFlight - 1);
      },
    };
  }

  return { takeSlot };
}

export const guard = createGuard();

export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const first = forwarded.split(",")[0]?.trim();
  return first || request.headers.get("x-real-ip")?.trim() || "local";
}

export function cleanQuestion(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const question = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  if (question.length < 3 || question.length > 500) return null;
  return question;
}

export const RESEARCH_QUESTION_ERROR =
  "That is not a research question yet. Try one the council can look up, for example: Is creatine safe?";

const AUX = new Set([
  "a",
  "an",
  "the",
  "of",
  "for",
  "in",
  "on",
  "to",
  "and",
  "or",
  "with",
  "from",
  "about",
  "into",
  "than",
  "then",
  "that",
  "this",
  "these",
  "those",
  "it",
  "its",
  "if",
  "as",
  "at",
  "by",
  "not",
  "no",
  "yes",
  "any",
  "some",
  "is",
  "are",
  "was",
  "were",
  "am",
  "be",
  "been",
  "being",
  "do",
  "does",
  "did",
  "doing",
  "can",
  "could",
  "should",
  "would",
  "will",
  "may",
  "might",
  "must",
  "what",
  "why",
  "how",
  "when",
  "where",
  "who",
  "whom",
  "which",
  "whose",
  "there",
  "here",
  "just",
  "really",
  "very",
  "please",
  "pls",
  "i",
  "me",
  "my",
  "mine",
  "you",
  "your",
  "yours",
  "u",
  "ur",
  "we",
  "us",
  "our",
  "they",
  "them",
  "their",
  "he",
  "him",
  "his",
  "she",
  "her",
  "going",
  "goin",
  "today",
  "now",
  "up",
  "whats",
  "wats",
  "wassup",
  "fine",
  "good",
  "well",
  "bro",
  "buddy",
  "dude",
  "man",
  "sir",
  "maam",
  "everyone",
]);

const FILLER = new Set([
  "hi",
  "hii",
  "hey",
  "heya",
  "hello",
  "hiya",
  "yo",
  "sup",
  "howdy",
  "hola",
  "namaste",
  "thanks",
  "thank",
  "thankyou",
  "thx",
  "ok",
  "okay",
  "test",
  "testing",
  "asdf",
  "qwerty",
  "foo",
  "bar",
  "baz",
  "abc",
  "xyz",
  "lol",
  "hmm",
  "huh",
  "blah",
  "lorem",
  "ipsum",
]);

const GREETING_LINE =
  /^(?:hi+|hey+|hello+|helo+|heya|hiya|yo+|sup|howdy|hola|namaste|namaskar)$|^(?:hi+|hey+|hello+|heya|hiya|yo+|sup|howdy|hola)\s+(?:there|everyone|all|team|folks|guys|world|sabha|you|again)$|^(?:thanks|thank you|thankyou|thx|ty|ok|okay|k|cool|bye+|goodbye|cheers|wassup|whats up)$|^(?:good morning|good afternoon|good evening|good night)$|^(?:test|testing|foo|bar|baz|abc|xyz|lol+|lmao|hmm+|huh|blah)$|^(?:(?:asdf)+|(?:qwerty)+)$/;

// Words that can trail a small-talk phrase without turning it into a question.
const SMALL_TALK_TAIL =
  "(?:\\s+(?:doing|going|goin|today|now|up|fine|good|well|bro|buddy|dude|man|sir|maam|everyone|there|too|also|again|friend|pal|mate|folks|guys|all|team|thanks|thank|please|pls|lol|ok|okay|right|yeah|ya|lately|my|mine|you|your|yours|u|i|me|we|us|and))*";

// Checked on canon text after a leading greeting is stripped. Apostrophes are already spaces.
const SMALL_TALK = new RegExp(
  "^(?:" +
    [
      `how (?:are|r) (?:you|u|ya)${SMALL_TALK_TAIL}`,
      "how ru",
      `how (?:is|s) it goin(?:g)?${SMALL_TALK_TAIL}`,
      `hows it goin(?:g)?${SMALL_TALK_TAIL}`,
      `how have you been${SMALL_TALK_TAIL}`,
      `(?:what s up|whats up|whatsup|wats up|wassup)${SMALL_TALK_TAIL}`,
      `who are you${SMALL_TALK_TAIL}`,
      `what are you${SMALL_TALK_TAIL}`,
      `what (?:is|s) (?:your|ur) name${SMALL_TALK_TAIL}`,
      `whats (?:your|ur) name${SMALL_TALK_TAIL}`,
      `what can you do${SMALL_TALK_TAIL}`,
      `are you (?:there|ai|real|a bot|a robot|an ai|human)${SMALL_TALK_TAIL}`,
      `nice to meet you${SMALL_TALK_TAIL}`,
      `how (?:is|s) life${SMALL_TALK_TAIL}`,
      `hows life${SMALL_TALK_TAIL}`,
      `how (?:is|s) your day${SMALL_TALK_TAIL}`,
      `hows your day${SMALL_TALK_TAIL}`,
      "good (?:morning|afternoon|evening|night)(?:\\s.*)?",
    ].join("|") +
    ")$",
);

function canonQuestion(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function looksLikeGibberish(token: string): boolean {
  if (FILLER.has(token)) return true;
  if (/(.)\1{3,}/i.test(token)) return true;
  if (token.length >= 4 && !/[aeiouy]/i.test(token)) return true;
  if (/^(?:asdf|qwer|zxcv|hjkl|uiop)+$/i.test(token)) return true;
  return false;
}

function asksSomething(original: string, text: string): boolean {
  if (original.includes("?")) return true;
  return /^(?:how|what|why|when|where|who|which|is|are|was|were|do|does|did|can|could|should|would|will|has|have|had|may|might)\b/.test(text);
}

/**
 * Greetings, small talk, keyboard mash, and a single word are not research questions.
 * Returns the message to show, or null when the council should run.
 * Empty input returns null so the length check can keep its own message.
 */
export function researchQuestionError(value: string): string | null {
  const text = canonQuestion(value);
  if (!text) return value.trim() ? RESEARCH_QUESTION_ERROR : null;
  if (GREETING_LINE.test(text)) return RESEARCH_QUESTION_ERROR;
  const body = text.replace(/^(?:hi+|hey+|hello+|heya|hiya|yo+|sup|howdy|hola|namaste|please|pls)\s+/, "");
  if (SMALL_TALK.test(body)) return RESEARCH_QUESTION_ERROR;
  const tokens = body.split(" ").filter(Boolean);
  const content = tokens.filter((token) => token.length > 2 && !AUX.has(token) && !FILLER.has(token));
  const useful = content.filter((token) => !looksLikeGibberish(token));
  if (useful.length === 0) return RESEARCH_QUESTION_ERROR;
  if (!asksSomething(value, body) && useful.length < 2) return RESEARCH_QUESTION_ERROR;
  return null;
}
