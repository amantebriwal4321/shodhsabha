import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { enrichBrief, renderBrief } from "../lib/brief";
import { clearCache, readCache, writeCache } from "../lib/cache";
import {
  applyRulings,
  confidenceCap,
  disagreementsFrom,
  evidenceOf,
  findingsFrom,
  irrelevantClaimIds,
  stanceFrom,
} from "../lib/decision";
import { RESEARCH_QUESTION_ERROR, createGuard, researchQuestionError } from "../lib/guard";
import { buildClaims, confidenceFrom, verifyClaims } from "../lib/verify";
import type { Claim, SourceDoc } from "../lib/types";

const paper = (over: Partial<SourceDoc> = {}): SourceDoc => ({
  id: "p1",
  kind: "arxiv",
  title: "Retrieval cuts unsupported answers",
  url: "https://example.test/paper",
  excerpt: "Retrieval grounding reduced unsupported claims in the reported hallucination sample.",
  text: "Retrieval grounding reduced unsupported claims in the reported hallucination sample. The study did not measure a hospital deployment.",
  ...over,
});

function claim(over: Partial<Claim>): Claim {
  return {
    id: "c1",
    sourceId: "p1",
    title: "Retrieval cuts unsupported answers",
    url: "https://example.test/paper",
    kind: "arxiv",
    excerpt: "Retrieval grounding is one of the better LLM hallucination fixes in the reported sample.",
    status: "verified",
    note: "Excerpt is inside the fetched text.",
    ...over,
  };
}

test("a verified paper that answers the question is strong evidence", () => {
  const question = "What does the latest evidence say about LLM hallucination fixes?";
  const found = evidenceOf(question, claim({}));
  assert.equal(found.strength, "strong");
});

test("an encyclopedia page is weak when the question asks for latest evidence", () => {
  const question = "What does the latest evidence say about LLM hallucination fixes?";
  const found = evidenceOf(
    question,
    claim({
      id: "c2",
      kind: "wikipedia",
      title: "Hallucination (artificial intelligence)",
      url: "https://en.wikipedia.org/wiki/Hallucination_(artificial_intelligence)",
      excerpt: "In artificial intelligence, a hallucination is a response that is not grounded in the source.",
    }),
  );
  assert.equal(found.strength, "weak");
});

test("a money question with no costs refuses a decision", () => {
  const question = "Is it worth opening a cloud kitchen in Koramangala?";
  const claims = [
    claim({
      kind: "wikipedia",
      title: "Cloud kitchen",
      excerpt: "A cloud kitchen prepares delivery meals and has no dine in room.",
      url: "https://en.wikipedia.org/wiki/Cloud_kitchen",
    }),
  ];
  const findings = findingsFrom(question, claims);
  assert.equal(findings[0].strength, "weak");
  const stance = stanceFrom(question, claims, findings);
  assert.match(stance, /^Do not decide/);
  assert.equal(confidenceCap(stance, findings, 72), 36);
});

test("the checker upholds a bad quote and can overrule a loose flag", () => {
  const question = "What does the latest evidence say about LLM hallucination fixes?";
  const claims = [
    claim({}),
    claim({
      id: "c2",
      status: "rejected",
      url: "https://example.test/nope",
      title: "Invented",
      excerpt: "This sentence was never fetched.",
      note: "Excerpt does not match the fetched text.",
    }),
  ];
  const rows = disagreementsFrom(question, claims, [
    "c1 is simply wrong and should be dropped.",
    "c2 is not in the packet.",
    "c1 is the closest paper in the packet. One paper is not a settlement. Keep the quote, and do not treat it as closed.",
  ]);
  const byLine = (snippet: string) => rows.find((row) => row.skeptic.includes(snippet));
  assert.equal(byLine("simply wrong")?.ruling, "overruled");
  assert.equal(byLine("not in the packet")?.ruling, "upheld");
  assert.equal(byLine("not a settlement")?.ruling, "noted");
});

test("markdown keeps the decision and leaves rejected quotes out", () => {
  const source = paper();
  const claims = verifyClaims(buildClaims([source]), [source]);
  claims.push({
    ...claims[0],
    id: "c2",
    url: "https://example.test/nope",
    title: "Invented",
    status: "rejected",
    excerpt: "This sentence was never fetched.",
  });
  const brief = renderBrief({
    question: "What helps with hallucination?",
    mode: "keyless",
    provider: "none",
    answer: "A narrow claim, with the limit attached.",
    confidence: 40,
    openQuestions: ["A replication."],
    claims,
    challenges: ["c2 is not in the packet."],
  });
  assert.match(brief.markdown, /## Decision/);
  assert.match(brief.markdown, /## Findings/);
  assert.match(brief.markdown, /## Where the council disagreed/);
  assert.doesNotMatch(brief.markdown, /This sentence was never fetched/);
  assert.equal(brief.findings?.some((finding) => finding.id === "c2"), false);
  assert.equal(brief.disagreements?.some((item) => item.ruling === "upheld"), true);
});

test("a recorded brief grows a stance when the old answer was generic", () => {
  const source = paper();
  const [kept] = verifyClaims(buildClaims([source]), [source]);
  const brief = renderBrief({
    question: "What helps with hallucination?",
    mode: "demo",
    provider: "recording",
    answer: "The fetched pages support a narrow reading. Something vague.",
    confidence: 50,
    openQuestions: ["A second paper."],
    claims: [kept],
    challenges: ["c1 is the closest paper in the packet. One paper is not a settlement. Keep the quote, and do not treat it as closed."],
    stance: "One strong source supports a narrow claim. That is not enough to close the question.",
    findings: findingsFrom("What helps with hallucination?", [kept]),
  });
  const old = { ...brief, stance: undefined, findings: undefined, disagreements: undefined, answer: "The fetched pages support a narrow reading. Something vague." };
  const next = enrichBrief(old);
  assert.match(next.stance ?? "", /not enough|narrow|Do not|sources/);
  assert.equal((next.findings ?? []).length > 0, true);
  assert.doesNotMatch(next.answer, /narrow reading/);
});

test("rate limit and in flight cap reject the next call", () => {
  const gate = createGuard(3, 60_000, 1);
  const first = gate.takeSlot("demo-ip", 1_000);
  assert.equal(first.ok, true);
  const busy = gate.takeSlot("demo-ip", 1_001);
  assert.equal(busy.ok, false);
  if (!busy.ok) assert.equal(busy.reason, "busy");
  if (first.ok) first.release();
  const second = gate.takeSlot("demo-ip", 1_002);
  assert.equal(second.ok, true);
  if (second.ok) second.release();
  const third = gate.takeSlot("demo-ip", 1_003);
  assert.equal(third.ok, false);
  if (!third.ok) assert.equal(third.reason, "rate");
});

test("cache returns a finished brief and skips empty packets", () => {
  clearCache();
  const brief = renderBrief({
    question: "Cached question about retrieval?",
    mode: "live",
    provider: "groq",
    answer: "One source, not a close.",
    confidence: 40,
    openQuestions: ["A replication."],
    claims: verifyClaims(buildClaims([paper()]), [paper()]),
    challenges: [],
  });
  writeCache(brief.question, brief, [{ type: "brief", brief }], 5_000);
  const hit = readCache("cached question about retrieval", 5_100);
  assert.equal(hit?.brief.confidence, 40);
  writeCache("empty one", { ...brief, citations: [], question: "empty one" }, [], 5_000);
  assert.equal(readCache("empty one", 5_100), null);
});

function creatineClaim(id: string): Claim {
  return claim({
    id,
    sourceId: id,
    kind: "arxiv",
    title: `Creatine safety in healthy adults (${id})`,
    url: `https://example.test/${id}`,
    excerpt: "Creatine safety in healthy adults was observed in the reported trial sample.",
    status: "verified",
  });
}

test("a verified quote the skeptic marks irrelevant is not strong support", () => {
  const question = "Is creatine safe for healthy adults?";
  const claims = [creatineClaim("c1"), creatineClaim("c2"), creatineClaim("c3")];
  for (const item of claims) assert.equal(evidenceOf(question, item).strength, "strong");
  const packed = '```json\n{"prose":"c1 is not relevant, c2 does not answer the question, c3 is irrelevant."}\n```';
  const rows = disagreementsFrom(question, claims, [packed]);
  assert.equal(rows.length, 3);
  assert.equal(rows.every((row) => row.ruling === "upheld"), true);
  assert.doesNotMatch(rows.map((row) => row.skeptic).join("\n"), /```|prose/);
  const blocked = irrelevantClaimIds(question, claims, [packed]);
  assert.deepEqual([...blocked].sort(), ["c1", "c2", "c3"]);
  const findings = applyRulings(findingsFrom(question, claims), blocked);
  assert.equal(findings.every((finding) => finding.strength === "weak"), true);
  const stance = stanceFrom(question, claims, findings, blocked);
  assert.match(stance, /^Do not treat/);
  assert.match(stance, /do not answer/i);
  const open = confidenceFrom(claims, 0, question);
  const shut = confidenceCap(stance, findings, confidenceFrom(claims, 0, question, blocked));
  assert.ok(open >= 75, `unblocked score ${open}`);
  assert.ok(shut <= 36, `blocked score ${shut}`);
  assert.ok(shut < open);
});

test("a relevant verified quote stays strong when a neighbour does not answer", () => {
  const question = "Is creatine safe for healthy adults?";
  const claims = [creatineClaim("c1"), creatineClaim("c2"), creatineClaim("c3")];
  const challenges = ["c2 is not relevant, c3 does not answer the question."];
  const blocked = irrelevantClaimIds(question, claims, challenges);
  assert.equal(blocked.has("c1"), false);
  assert.equal(blocked.has("c2"), true);
  assert.equal(blocked.has("c3"), true);
  const findings = applyRulings(findingsFrom(question, claims), blocked);
  assert.equal(findings.find((finding) => finding.id === "c1")?.strength, "strong");
  assert.equal(findings.find((finding) => finding.id === "c2")?.strength, "weak");
  assert.equal(findings.find((finding) => finding.id === "c3")?.strength, "weak");
  const stance = stanceFrom(question, claims, findings, blocked);
  assert.match(stance, /One strong source/);
  const open = confidenceFrom(claims, 0, question);
  const shut = confidenceFrom(claims, 0, question, blocked);
  assert.ok(shut < open, `open ${open} shut ${shut}`);
});

test("a loose flag on a quote that answers is still overruled", () => {
  const question = "Is creatine safe for healthy adults?";
  const claims = [creatineClaim("c1")];
  const line = "c1 is simply wrong and should be dropped.";
  const rows = disagreementsFrom(question, claims, [line]);
  assert.equal(rows[0]?.ruling, "overruled");
  const blocked = irrelevantClaimIds(question, claims, [line]);
  assert.equal(blocked.size, 0);
  assert.equal(applyRulings(findingsFrom(question, claims), blocked)[0]?.strength, "strong");
});

test("greetings, gibberish, and a single word are not research questions", () => {
  const bad = ["hey", "HEY", "HEY!!!", "hi", "hello", "hello!", "hello there", "test", "testing", "asdf", "qwerty", "ok", "thanks", "creatine", "???"];
  for (const sample of bad) {
    assert.equal(researchQuestionError(sample), RESEARCH_QUESTION_ERROR, sample);
  }
  const good = [
    "Is creatine safe?",
    "Does intermittent fasting work?",
    "What does the latest evidence say about LLM hallucination fixes?",
    "Is it worth opening a cloud kitchen in Koramangala?",
    "What are the health effects of microplastics?",
    "hey is creatine safe?",
  ];
  for (const sample of good) assert.equal(researchQuestionError(sample), null, sample);
  assert.equal(researchQuestionError("   "), null);
});

test("small talk is not a research question", () => {
  const bad = [
    "hey how are you",
    "how are you",
    "hi how r u",
    "whats up",
    "who are you",
    "hello how is it going",
    "what is your name",
    "how are you doing?",
    "how are you today",
    "how r u",
    "how ru",
    "how is it going",
    "hows it going",
    "what's up",
    "wassup",
    "how have you been",
    "what are you",
    "what can you do",
    "are you there",
    "are you ai",
    "are you real?",
    "are you a bot",
    "nice to meet you",
    "how's life",
    "how's your day",
    "good morning",
    "good evening everyone",
  ];
  for (const sample of bad) {
    assert.equal(researchQuestionError(sample), RESEARCH_QUESTION_ERROR, sample);
  }
  const good = [
    "Is creatine safe?",
    "How does intermittent fasting affect insulin?",
    "What are the side effects of metformin",
    "Does sleep affect memory",
    "who discovered penicillin",
    "are you supposed to stretch before running?",
  ];
  for (const sample of good) assert.equal(researchQuestionError(sample), null, sample);
});

test("interface copy has no em or en dashes", () => {
  const files = ["components/SabhaApp.tsx", "components/IntroSplash.tsx", "components/introBoot.ts", "app/page.tsx", "lib/decision.ts", "app/globals.css", "README.md"];
  for (const file of files) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.equal(/\u2014|\u2013|\u2015/.test(text), false, file);
  }
});
