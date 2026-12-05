import {
  answerFrom,
  applyRulings,
  disagreementsFrom,
  findingsFrom,
  irrelevantClaimIds,
  stanceFrom,
} from "./decision";
import { kindLabel } from "./sources";
import { firstSentence } from "./text";
import type { Brief, Claim, ClaimStatus, Disagreement, Finding } from "./types";

const STATUS_WORD: Record<ClaimStatus, string> = {
  verified: "verified",
  partial: "partial",
  rejected: "rejected",
};

const RULING_WORD: Record<Disagreement["ruling"], string> = {
  upheld: "upheld",
  overruled: "overruled",
  noted: "noted",
};

export function renderBrief(input: {
  question: string;
  mode: Brief["mode"];
  provider: string;
  answer: string;
  confidence: number;
  openQuestions: string[];
  claims: Claim[];
  challenges: string[];
  capturedAt?: string;
  stance?: string;
  findings?: Finding[];
  disagreements?: Disagreement[];
}): Brief {
  const disagreements =
    input.disagreements ?? disagreementsFrom(input.question, input.claims, input.challenges);
  const blocked = irrelevantClaimIds(input.question, input.claims, input.challenges);
  const findings = applyRulings(input.findings ?? findingsFrom(input.question, input.claims), blocked);
  const stance = input.stance || stanceFrom(input.question, input.claims, findings, blocked);
  const citeable = input.claims.filter((claim) => claim.status !== "rejected");
  const lines: string[] = [];
  lines.push(`# ${input.question}`);
  lines.push("");
  lines.push("## Decision");
  lines.push(stance);
  lines.push("");
  lines.push("## Findings");
  if (findings.length === 0) {
    lines.push("Nothing survived the quote check.");
  } else {
    for (const finding of findings) {
      lines.push(`- ${finding.strength}. ${finding.text} ([${finding.id}](${finding.url})) ${finding.why}`);
    }
  }
  lines.push("");
  lines.push("## Where the council disagreed");
  if (disagreements.length === 0) {
    lines.push("No flag was raised.");
  } else {
    for (const item of disagreements) {
      const who = item.claimId ? `${item.claimId}, ` : "";
      lines.push(`- ${who}${RULING_WORD[item.ruling]}. Skeptic: ${item.skeptic} Checker: ${item.checker}`);
    }
  }
  lines.push("");
  lines.push("## Short answer");
  lines.push(input.answer);
  lines.push("");
  lines.push("## What the sources support");
  if (citeable.length === 0) {
    lines.push("Nothing survived the quote check.");
  } else {
    for (const claim of citeable) {
      lines.push(`- ${firstSentence(claim.excerpt)} ([${claim.id}](${claim.url}))`);
    }
  }
  lines.push("");
  lines.push("## What they do not support");
  const challenges = input.challenges.length
    ? input.challenges
    : ["The packet does not, by itself, close the question."];
  for (const line of challenges) lines.push(`- ${line}`);
  lines.push("");
  lines.push("## Confidence");
  lines.push(
    `${input.confidence} / 100. The score counts quotes that matched the fetched text and still answer the question. A verified quote that does not answer it does not raise the score. It is not a probability that a decision will work.`,
  );
  lines.push("");
  lines.push("## Open questions");
  for (const line of input.openQuestions) lines.push(`- ${line}`);
  lines.push("");
  lines.push("## Sources");
  input.claims.forEach((claim, index) => {
    lines.push(
      `${index + 1}. ${claim.title} (${kindLabel(claim.kind)}, ${STATUS_WORD[claim.status]}). ${claim.url}`,
    );
  });
  if (input.mode === "demo") {
    lines.push("");
    lines.push(`Recorded run${input.capturedAt ? `, captured ${input.capturedAt}` : ""}. Not a live model call.`);
  } else if (input.mode === "keyless") {
    lines.push("");
    lines.push("Keyless gather. Public sources, extractive brief, no model call.");
  } else {
    lines.push("");
    lines.push(`Live council via ${input.provider}. Quotes still had to match a fetched page.`);
  }

  return {
    question: input.question,
    mode: input.mode,
    provider: input.provider,
    answer: input.answer,
    markdown: lines.join("\n"),
    confidence: input.confidence,
    openQuestions: input.openQuestions,
    citations: input.claims.map((claim) => ({
      id: claim.id,
      title: claim.title,
      url: claim.url,
      kind: claim.kind,
      excerpt: claim.excerpt,
      status: claim.status,
    })),
    stance,
    findings,
    disagreements,
    capturedAt: input.capturedAt,
  };
}

export function enrichBrief(brief: Brief): Brief {
  if (brief.stance && brief.findings && brief.findings.length && brief.disagreements) return brief;
  const claims: Claim[] = brief.citations.map((citation) => ({
    id: citation.id,
    sourceId: citation.id,
    title: citation.title,
    url: citation.url,
    kind: citation.kind,
    excerpt: citation.excerpt,
    status: citation.status,
    note:
      citation.status === "verified"
        ? "Excerpt is inside the fetched text."
        : citation.status === "partial"
          ? "Most excerpt words appear in the fetched text."
          : "Excerpt does not match the fetched text.",
  }));
  const challenges = challengesFromMarkdown(brief.markdown);
  const blocked = irrelevantClaimIds(brief.question, claims, challenges);
  const findings = applyRulings(
    brief.findings?.length ? brief.findings : findingsFrom(brief.question, claims),
    blocked,
  );
  const disagreements = brief.disagreements?.length
    ? brief.disagreements
    : disagreementsFrom(brief.question, claims, challenges);
  const stance = brief.stance || stanceFrom(brief.question, claims, findings, blocked);
  const stale = /^The fetched pages support a narrow reading|^The scouts fetched|^I cannot answer/.test(brief.answer);
  const answer = !brief.answer || stale ? answerFrom(brief.question, claims, findings, blocked) : brief.answer;
  return renderBrief({
    question: brief.question,
    mode: brief.mode,
    provider: brief.provider,
    answer,
    confidence: brief.confidence,
    openQuestions: brief.openQuestions,
    claims,
    challenges,
    findings,
    disagreements,
    stance,
    capturedAt: brief.capturedAt,
  });
}

function challengesFromMarkdown(markdown: string): string[] {
  const part = markdown.split("## What they do not support")[1]?.split("## ")[0] ?? "";
  return part
    .split("\n")
    .map((line) => line.replace(/^- /, "").trim())
    .filter((line) => line.length > 0);
}
