import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { findingsFrom } from "../lib/decision";
import { briefToPdf } from "../lib/pdf";
import { bestExcerpt } from "../lib/sources";
import {
  attachSponsorTrail,
  buildSponsorTrail,
  overlayTrail,
  sponsorCatalogCopy,
  type SponsorFlags,
} from "../lib/sponsor-layer";
import { alignExcerpt } from "../lib/text";
import { renderBrief } from "../lib/brief";
import { buildClaims, verifyClaims } from "../lib/verify";
import type { SourceDoc, SponsorNote } from "../lib/types";

const flags = (over: Partial<SponsorFlags> = {}): SponsorFlags => ({
  mode: "live",
  lyzr: false,
  band: false,
  finchSigning: false,
  agent37: false,
  adal: false,
  ...over,
});

const doc = (over: Partial<SourceDoc>): SourceDoc => ({
  id: "s1",
  kind: "wikipedia",
  title: "Hallucination",
  url: "https://example.test/wiki",
  excerpt: "",
  text: "",
  ...over,
});

test("excerpt that opens mid sentence moves to the next sentence", () => {
  const text = ", facts) from a given story. Retrieval grounding reduced unsupported claims in the reported sample.";
  const excerpt = bestExcerpt("retrieval grounding unsupported claims", text, 420);
  assert.equal(text.includes(excerpt), true);
  assert.match(excerpt, /^Retrieval grounding/);
  assert.equal(/^[,;:)\]}]/.test(excerpt), false);
});

test("excerpt with no later sentence starts on a word", () => {
  const text = ", facts) from a given story about street vendors and cash payments today";
  const excerpt = alignExcerpt(text);
  assert.equal(text.includes(excerpt), true);
  assert.match(excerpt, /^[A-Za-z]/);
  assert.equal(excerpt.startsWith(","), false);
});

test("a verified finding does not open mid sentence", () => {
  const text =
    ", facts) from a given story. Retrieval grounding reduced unsupported claims in the reported sample. The study did not measure a hospital deployment.";
  const excerpt = bestExcerpt("retrieval grounding unsupported claims", text, 420);
  const source = doc({ text, excerpt });
  const [claim] = verifyClaims(buildClaims([source]), [source]);
  assert.equal(claim.status, "verified");
  const [finding] = findingsFrom("What helps with retrieval grounding?", [claim]);
  assert.match(finding.text, /^[A-Z]/);
  assert.equal(finding.text.startsWith(","), false);
});

test("sponsor trail keeps keyed sponsors off and finch ready with no secrets", () => {
  const trail = buildSponsorTrail([], flags());
  assert.equal(trail.find((item) => item.id === "lyzr")?.state, "off");
  assert.equal(trail.find((item) => item.id === "band")?.state, "off");
  assert.equal(trail.find((item) => item.id === "agent37")?.state, "off");
  assert.equal(trail.find((item) => item.id === "adal")?.state, "off");
  const finch = trail.find((item) => item.id === "finch");
  assert.equal(finch?.state, "ready");
  assert.match(finch?.detail ?? "", /\/api\/finch\/health/);
  assert.match(finch?.env ?? "", /FINCH_KEY_ID/);
  assert.match(trail.find((item) => item.id === "lyzr")?.env ?? "", /LYZR_API_KEY/);
  assert.match(trail.find((item) => item.id === "band")?.env ?? "", /BAND_API_KEY/);
  assert.match(trail.find((item) => item.id === "agent37")?.env ?? "", /AGENT37_API_KEY/);
  assert.match(finch?.stagesLabel ?? "", /Challenge/);
  assert.match(finch?.seatsLabel ?? "", /Sangshayi/);
});

test("a loaded finch note outranks the ready baseline", () => {
  const notes: SponsorNote[] = [
    {
      sponsor: "finch",
      state: "ready",
      detail: "Skill file is on disk. A live run pastes it into Sangshayi and Lekhaka. GET /api/finch/health answers with no signature.",
    },
    {
      sponsor: "finch",
      state: "loaded",
      detail: "Citation discipline pasted into Sangshayi's prompt.",
      stage: "challenge",
      seat: "skeptic",
    },
    {
      sponsor: "finch",
      state: "loaded",
      detail: "Citation discipline pasted into Lekhaka's prompt.",
      stage: "write",
      seat: "scribe",
    },
  ];
  const trail = buildSponsorTrail(notes, flags());
  const finch = trail.find((item) => item.id === "finch");
  assert.equal(finch?.state, "loaded");
  assert.match(finch?.detail ?? "", /Sangshayi/);
  assert.match(finch?.detail ?? "", /Lekhaka/);
  assert.match(finch?.detail ?? "", /\/api\/finch\/health/);
  assert.match(finch?.when ?? "", /Challenge, Sangshayi/);
  assert.match(finch?.when ?? "", /Write, Lekhaka/);
  const over = overlayTrail(buildSponsorTrail([], flags()), notes);
  assert.equal(over.find((item) => item.id === "finch")?.state, "loaded");
});

test("used beats a skipped note, and lyzr lights up only from a real note", () => {
  const notes: SponsorNote[] = [
    { sponsor: "band", state: "skipped", detail: "Set BAND_API_KEY, BAND_CHAT_ID, and BAND_MENTION_HANDLE to mirror the sabha into a room." },
    { sponsor: "lyzr", state: "used", detail: "Sangshayi answered through the Lyzr inference chat.", stage: "challenge", seat: "skeptic" },
  ];
  const trail = buildSponsorTrail(notes, flags({ lyzr: true }));
  assert.equal(trail.find((item) => item.id === "band")?.state, "off");
  assert.equal(trail.find((item) => item.id === "lyzr")?.state, "used");
  assert.match(trail.find((item) => item.id === "lyzr")?.when ?? "", /Sangshayi/);
});

test("brief markdown and pdf gain a sponsor trail", async () => {
  const brief = renderBrief({
    question: "What helps?",
    mode: "keyless",
    provider: "none",
    answer: "A narrow reading.",
    confidence: 40,
    openQuestions: ["A replication."],
    claims: [],
    challenges: ["The packet is thin."],
  });
  assert.equal(brief.markdown.includes("## Sponsor trail"), false);
  const next = attachSponsorTrail(brief, [], flags({ mode: "keyless" }));
  assert.match(next.markdown, /## Sponsor trail/);
  assert.match(next.markdown, /Finch \(ready\)/);
  assert.match(next.markdown, /not pasted in/);
  assert.equal(/\u2014|\u2013|\u2015|--/.test(next.markdown.split("## Sponsor trail")[1] ?? ""), false);
  const pdf = Buffer.from(await briefToPdf(next));
  const inflated = pdfText(pdf);
  assert.match(inflated, /Sponsor trail/);
  assert.match(inflated, /Finch/);
});

function pdfText(pdf: Buffer): string {
  const src = pdf.toString("latin1");
  const parts: string[] = [];
  const streams = /stream\r?\n([\s\S]*?)endstream/g;
  let match: RegExpExecArray | null;
  while ((match = streams.exec(src))) {
    const raw = Buffer.from(match[1], "latin1");
    try {
      parts.push(inflateSync(raw).toString("latin1"));
    } catch {
      parts.push(raw.toString("latin1"));
    }
  }
  return parts
    .join("\n")
    .replace(/<([0-9A-Fa-f]+)>/g, (_, hex: string) => Buffer.from(hex, "hex").toString("latin1"));
}

test("sponsor copy has no dash characters", () => {
  const copy = [
    sponsorCatalogCopy(),
    readFileSync(new URL("../components/SponsorStrip.tsx", import.meta.url), "utf8"),
    readFileSync(new URL("../lib/sponsor-layer.ts", import.meta.url), "utf8"),
  ].join("\n");
  assert.equal(/\u2014|\u2013|\u2015/.test(copy), false);
  assert.equal(copy.includes("--"), false);
});
