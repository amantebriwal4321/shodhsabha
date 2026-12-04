import { firstSentence, normalize, overlapRatio } from "./text";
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

export function disagreementsFrom(question: string, claims: Claim[], challenges: string[]): Disagreement[] {
  const out: Disagreement[] = [];
  const seen = new Set<string>();
  for (const raw of challenges) {
    const line = raw.trim();
    if (line.length < 12) continue;
    const match = line.match(/\bc(\d+)\b/i);
    const claim = match ? claims.find((item) => item.id === `c${match[1]}`) : undefined;
    const key = `${claim?.id ?? "general"}:${normalize(line).slice(0, 72)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const judged = rule(question, claim, line);
    out.push({
      claimId: claim?.id ?? "",
      skeptic: line,
      ruling: judged.ruling,
      checker: judged.checker,
    });
  }
  return out.slice(0, 6);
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

export function stanceFrom(question: string, claims: Claim[], findings: Finding[]): string {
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
  const strong = findings.filter((finding) => finding.strength === "strong");
  if (strong.length >= 2) {
    return `You can lean on ${strong.length} strong sources for a narrow claim. Read the limits before you act.`;
  }
  if (strong.length === 1) {
    return "One strong source supports a narrow claim. That is not enough to close the question.";
  }
  const moderate = findings.filter((finding) => finding.strength === "moderate").length;
  if (moderate > 0) {
    return "The overlap is real, and the evidence is only moderate. Use this as a map, not a verdict.";
  }
  return "The sources only brush the question. Use the findings as a map of the gap, not as a verdict.";
}

export function answerFrom(question: string, claims: Claim[], findings: Finding[]): string {
  const stance = stanceFrom(question, claims, findings);
  const useful = findings.filter((finding) => finding.strength === "strong" || finding.strength === "moderate").slice(0, 3);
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
