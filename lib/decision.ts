import { firstSentence, normalize, overlapRatio, readableMessage } from "./text";
import { topicalClaims, weakAgainstQuestion } from "./verify";
import type { Claim, Disagreement, EvidenceStrength, Finding, Ruling, SourceKind } from "./types";

const PAPERS = new Set<SourceKind>(["arxiv", "openalex", "europepmc", "crossref"]);

export function isDecisionQuestion(question: string): boolean {
  return /\b(worth|should i|should we|rent|profit|revenue|open a|opening)\b/i.test(question);
}

function hasMoney(text: string): boolean {
  return /\b(profit|rent|margin|revenue|loss|payback|cost)\b/i.test(text);
}

export function evidenceOf(question: string, claim: Claim): { strength: EvidenceStrength; why: string } {
  const weak = weakAgainstQuestion(question, claim);
  const paper = PAPERS.has(claim.kind);
  const blob = `${claim.title} ${claim.excerpt}`;
  if (isDecisionQuestion(question) && !hasMoney(blob)) {
    return {
      strength: "weak",
      why: "It touches the topic and says nothing about cost or return. It cannot support a yes.",
    };
  }
  if (weak && /encyclopedia/i.test(weak)) {
    return {
      strength: "weak",
      why: "The quote is in the page. An encyclopedia entry sets scope. It is weak as latest evidence.",
    };
  }
  if (weak) {
    return {
      strength: "weak",
      why: "The quote is in the page, and it shares little with the question. Background only.",
    };
  }
  if (claim.status === "verified" && paper) {
    return { strength: "strong", why: "Verified quote from a paper, and it answers the question." };
  }
  if (claim.status === "verified") {
    return { strength: "moderate", why: "Verified quote, and it answers the question." };
  }
  if (claim.status === "partial" && paper) {
    return { strength: "moderate", why: "Most of the quote is in the paper. Read it before you rely on it." };
  }
  return { strength: "weak", why: "Only a partial match. Treat it as a lead, not a result." };
}

export function findingsFrom(question: string, claims: Claim[]): Finding[] {
  const rank: Record<EvidenceStrength, number> = { strong: 0, moderate: 1, weak: 2 };
  return claims
    .filter((claim) => claim.status !== "rejected")
    .map((claim) => {
      const { strength, why } = evidenceOf(question, claim);
      const sentence = firstSentence(claim.excerpt);
      const text = /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
      return {
        id: claim.id,
        text,
        strength,
        status: claim.status,
        title: claim.title,
        url: claim.url,
        kind: claim.kind,
        why,
      } satisfies Finding;
    })
    .sort((a, b) => {
      const byStrength = rank[a.strength] - rank[b.strength];
      if (byStrength) return byStrength;
      return overlapRatio(question, `${b.title} ${b.text}`) - overlapRatio(question, `${a.title} ${a.text}`);
    })
    .slice(0, 6);
}

function relevanceHit(line: string): boolean {
  const text = line.replace(/[’‘]/g, "'");
  return (
    /\b(not relevant|irrelevant|unrelated|off[- ]topic|not answering)\b/i.test(text) ||
    /\b(does not|doesn't|do not|don't|cannot|can't|fails to|did not|didn't)\s+answer\b/i.test(text) ||
    /\bnot an answer\b/i.test(text) ||
    /\b(does not|doesn't|do not|don't)\s+(address|bear on)\b/i.test(text) ||
    /\b(none|nothing|neither)\b(?:\s+\w+){0,6}\s+answers?\b/i.test(text)
  );
}

function keepsQuote(line: string): boolean {
  return /\b(answers the question|is relevant|are relevant|supports the question|on point)\b/i.test(line) && !relevanceHit(line);
}

function looksLikeFlag(line: string): boolean {
  return (
    relevanceHit(line) ||
    /\b(wrong|drop|not in the packet|not a settlement|do not treat|background|little vocabulary|will not accept|too weak|unrelated|not support)\b/i.test(line)
  );
}

function blanketRejection(line: string): boolean {
  if (!relevanceHit(line)) return false;
  return /\b(none|nothing|no claims?|no quotes?|no sources?|these (pages|quotes|sources|claims)|the packet|this packet|all of (them|these)|none of (them|these))\b/i.test(line);
}

function claimIdsIn(line: string): string[] {
  return [...new Set([...line.matchAll(/\bc(\d+)\b/gi)].map((match) => `c${match[1]}`))];
}

function clauseFor(id: string, line: string): string {
  const match = new RegExp(`\\b${id}\\b`, "i").exec(line);
  if (!match || match.index === undefined) return line.trim();
  const from = line.slice(match.index);
  const next = /\bc\d+\b/i.exec(from.slice(match[0].length));
  const end = next && next.index !== undefined ? match[0].length + next.index : from.length;
  return from.slice(0, end).trim();
}

function sentenceContaining(id: string, line: string): string {
  const parts = line.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
  return parts.find((part) => new RegExp(`\\b${id}\\b`, "i").test(part)) ?? line.trim();
}

/** True when this claim, not a neighbour in the same line, was marked as not answering. */
function markedIrrelevant(id: string, line: string): boolean {
  const sentences = line.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
  const homes = sentences.filter((sentence) => new RegExp(`\\b${id}\\b`, "i").test(sentence));
  const scope = homes.length ? homes : [line];
  return scope.some((sentence) => {
    const ids = claimIdsIn(sentence);
    if (!ids.includes(id)) return relevanceHit(sentence);
    if (ids.length <= 1) return relevanceHit(sentence);
    const mine = clauseFor(id, sentence);
    if (relevanceHit(mine)) return true;
    if (keepsQuote(mine) || (looksLikeFlag(mine) && !relevanceHit(mine))) return false;
    const others = ids.filter((other) => other !== id);
    if (others.some((other) => keepsQuote(clauseFor(other, sentence)))) return false;
    return relevanceHit(sentence);
  });
}

function rule(question: string, claim: Claim | undefined, line: string): { ruling: Ruling; checker: string } {
  if (/rent, margin, or payback|will not accept a yes/i.test(line)) {
    return {
      ruling: "upheld",
      checker: "Agreed. Nothing here shows rent, margin, or payback. The decision line stays at do not decide.",
    };
  }
  if (!claim) {
    return {
      ruling: "noted",
      checker: "No claim id on that flag. The scribe must not turn it into a new fact.",
    };
  }
  if (claim.status === "rejected") {
    return {
      ruling: "upheld",
      checker: "The quote is not in the fetched page. It stays out of the brief.",
    };
  }
  if (relevanceHit(line) || markedIrrelevant(claim.id, line)) {
    return {
      ruling: "upheld",
      checker: "The quote is in the page, and the flag stands. It does not answer the question, so it cannot carry the decision.",
    };
  }
  const weak = weakAgainstQuestion(question, claim);
  if (weak || (isDecisionQuestion(question) && !hasMoney(`${claim.title} ${claim.excerpt}`))) {
    return {
      ruling: "upheld",
      checker: "The quote is real, and the flag stands. It stays visible as background, not as a reason to act.",
    };
  }
  if (/not a settlement|do not treat it as closed|one paper|single paper/i.test(line)) {
    return {
      ruling: "noted",
      checker: "I am not dropping the quote. One source is not settlement, and the open questions will say so.",
    };
  }
  if (claim.status === "verified") {
    return {
      ruling: "overruled",
      checker: "The quote sits in the fetched text and it answers the question. The finding stays. It cannot be stretched past that excerpt.",
    };
  }
  return {
    ruling: "noted",
    checker: "The quote only partly matches. It can appear with a weak badge, not in the decision line.",
  };
}

function judgeAll(question: string, claims: Claim[], challenges: string[]): Disagreement[] {
  const out: Disagreement[] = [];
  const seen = new Set<string>();
  const push = (claim: Claim | undefined, line: string) => {
    const shown = line.trim();
    if (shown.length < 12) return;
    const key = `${claim?.id ?? "general"}:${normalize(shown).slice(0, 72)}`;
    if (seen.has(key)) return;
    seen.add(key);
    const judged = rule(question, claim, shown);
    out.push({
      claimId: claim?.id ?? "",
      skeptic: shown,
      ruling: judged.ruling,
      checker: judged.checker,
    });
  };

  for (const raw of challenges) {
    const line = readableMessage(raw).trim();
    if (line.length < 12) continue;
    const ids = claimIdsIn(line);
    if (ids.length === 0 && blanketRejection(line)) {
      const citeable = claims.filter((claim) => claim.status !== "rejected");
      if (citeable.length === 0) push(undefined, line);
      else for (const claim of citeable) push(claim, line);
      continue;
    }
    if (ids.length <= 1) {
      const claim = ids[0] ? claims.find((item) => item.id === ids[0]) : undefined;
      push(claim, line);
      continue;
    }
    for (const id of ids) {
      const claim = claims.find((item) => item.id === id);
      const sentence = sentenceContaining(id, line);
      const clause = clauseFor(id, sentence);
      if (!markedIrrelevant(id, line) && !looksLikeFlag(clause)) continue;
      push(claim, markedIrrelevant(id, line) ? sentence : clause);
    }
  }
  return out;
}

export function disagreementsFrom(question: string, claims: Claim[], challenges: string[]): Disagreement[] {
  return judgeAll(question, claims, challenges).slice(0, 6);
}

/** Claims Sangshayi marked as not answering. A verified substring does not keep them in support. */
export function irrelevantClaimIds(question: string, claims: Claim[], challenges: string[]): Set<string> {
  const ids = new Set<string>();
  for (const item of judgeAll(question, claims, challenges)) {
    if (item.ruling !== "upheld" || !item.claimId || !relevanceHit(item.skeptic)) continue;
    const claim = claims.find((entry) => entry.id === item.claimId);
    if (!claim || claim.status === "rejected") continue;
    ids.add(item.claimId);
  }
  return ids;
}

export function applyRulings(findings: Finding[], blocked: ReadonlySet<string>): Finding[] {
  if (blocked.size === 0) return findings;
  return findings.map((finding) => {
    if (!blocked.has(finding.id) || finding.strength === "weak") return finding;
    return {
      ...finding,
      strength: "weak",
      why: "The quote is in the page. Sangshayi showed it does not answer the question, so it is not support.",
    };
  });
}

export function extraChallenges(question: string, claims: Claim[]): string[] {
  const lines: string[] = [];
  const solid = claims.find(
    (claim) => claim.status !== "rejected" && !weakAgainstQuestion(question, claim) && PAPERS.has(claim.kind),
  );
  if (solid) {
    lines.push(
      `${solid.id} is the closest paper in the packet. One paper is not a settlement. Keep the quote, and do not treat it as closed.`,
    );
  }
  if (isDecisionQuestion(question)) {
    const blob = claims.map((claim) => `${claim.title} ${claim.excerpt}`).join(" ");
    if (!hasMoney(blob)) {
      lines.push(
        "None of these pages show rent, margin, or payback. A nearby page is not a business case. I will not accept a yes.",
      );
    }
  }
  return lines;
}

export function confidenceCap(stance: string, findings: Finding[], score: number): number {
  const refusal = /^do not decide|^there is nothing|^do not treat/i.test(stance);
  const allWeak = findings.length > 0 && findings.every((finding) => finding.strength === "weak");
  if (refusal || allWeak) return Math.max(8, Math.min(score, 36));
  return score;
}

function liveFindings(findings: Finding[], blocked?: ReadonlySet<string>): Finding[] {
  if (!blocked || blocked.size === 0) return findings;
  return findings.map((finding) => (blocked.has(finding.id) ? { ...finding, strength: "weak" as const } : finding));
}

export function stanceFrom(question: string, claims: Claim[], findings: Finding[], blocked?: ReadonlySet<string>): string {
  const citeable = claims.filter((claim) => claim.status !== "rejected");
  if (citeable.length === 0) {
    return "There is nothing to decide. The scouts did not bring a page that answers this.";
  }
  if (topicalClaims(question, citeable).length === 0) {
    return "Do not treat this packet as an answer. The pages are about a nearby topic, not the question you asked.";
  }
  if (isDecisionQuestion(question)) {
    const blob = citeable.map((claim) => `${claim.title} ${claim.excerpt}`).join(" ");
    if (!hasMoney(blob)) {
      return "Do not decide from this packet. It has no rent, margin, or payback for the question you asked.";
    }
  }
  const live = liveFindings(findings, blocked);
  const strong = live.filter((finding) => finding.strength === "strong");
  if (strong.length >= 2) {
    return `You can lean on ${strong.length} strong sources for a narrow claim. Read the limits before you act.`;
  }
  if (strong.length === 1) {
    return "One strong source supports a narrow claim. That is not enough to close the question.";
  }
  const moderate = live.filter((finding) => finding.strength === "moderate").length;
  if (moderate > 0) {
    return "The overlap is real, and the evidence is only moderate. Use this as a map, not a verdict.";
  }
  if (blocked && blocked.size > 0) {
    return "Do not treat this packet as an answer. The quotes are in the pages, and they do not answer the question you asked.";
  }
  return "The sources only brush the question. Use the findings as a map of the gap, not as a verdict.";
}

export function answerFrom(question: string, claims: Claim[], findings: Finding[], blocked?: ReadonlySet<string>): string {
  const stance = stanceFrom(question, claims, findings, blocked);
  const useful = liveFindings(findings, blocked)
    .filter((finding) => finding.strength === "strong" || finding.strength === "moderate")
    .slice(0, 3);
  if (useful.length === 0) {
    return `${stance} The findings below show what came back, including the weak pages.`;
  }
  const detail = useful.map((finding) => `${finding.text.replace(/[.]+$/, "")} (${finding.id}).`).join(" ");
  return `${stance} ${detail}`;
}

export function checkerSpeech(claims: Claim[], disagreements: Disagreement[]): string {
  const verified = claims.filter((claim) => claim.status === "verified").length;
  const partial = claims.filter((claim) => claim.status === "partial").length;
  const rejected = claims.filter((claim) => claim.status === "rejected").length;
  const lines = [
    `Quote check against the fetched text. Verified ${verified}, partial ${partial}, rejected ${rejected}.`,
    "",
    "Sangshayi, here are the rulings.",
  ];
  if (disagreements.length === 0) {
    lines.push("No flag to rule on. Scribe, stay inside the verified quotes and do not close the question.");
  } else {
    for (const item of disagreements) {
      const who = item.claimId ? `${item.claimId}: ` : "";
      const word = item.ruling === "upheld" ? "Upheld." : item.ruling === "overruled" ? "Overruled." : "Noted.";
      lines.push(`${who}${word} ${item.checker}`);
    }
  }
  lines.push("");
  lines.push("Rejected quotes stay out. Weak findings stay visible and stay out of the decision.");
  return lines.join("\n");
}

export function skepticAck(disagreements: Disagreement[]): string {
  const upheld = disagreements.filter((item) => item.ruling === "upheld").length;
  const overruled = disagreements.filter((item) => item.ruling === "overruled").length;
  const noted = disagreements.filter((item) => item.ruling === "noted").length;
  const parts: string[] = [];
  if (upheld) parts.push(`I accept ${upheld} upheld flag${upheld === 1 ? "" : "s"}. Those do not carry the decision.`);
  if (overruled) parts.push(`I yield on ${overruled} overruled flag${overruled === 1 ? "" : "s"}. The quotes are in the pages.`);
  if (noted) parts.push(`${noted} flag${noted === 1 ? " stays" : "s stay"} as a limit, not as a deletion.`);
  if (parts.length === 0) parts.push("I have no further flag.");
  parts.push("Scribe, if the packet cannot support a yes, say that in the first line.");
  return parts.join(" ");
}
