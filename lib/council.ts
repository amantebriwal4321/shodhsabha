import { randomUUID } from "crypto";
import { enrichBrief, renderBrief } from "./brief";
import { readCache, type CacheEntry } from "./cache";
import {
  answerFrom,
  applyRulings,
  checkerSpeech,
  confidenceCap,
  disagreementsFrom,
  extraChallenges,
  findingsFrom,
  irrelevantClaimIds,
  skepticAck,
  stanceFrom,
} from "./decision";
import { loadDemo, matchDemo } from "./demo";
import { researchQuestionError } from "./guard";
import { detectBrain, complete, lyzrReady, type Brain } from "./llm";
import { skillPrompt } from "./skills";
import { gatherSources, kindLabel } from "./sources";
import { attachSponsorTrail, buildSponsorTrail, stageForAgent } from "./sponsor-layer";
import { adalInstalled, adalQuery, agent37Configured, agent37Respond, mirrorToBand, readSponsorFlags } from "./sponsors";
import { clip, normalize, overlapRatio, parseJsonObject, plain, readableMessage, sleep } from "./text";
import type {
  A2AKind,
  A2AMessage,
  AgentId,
  Brief,
  Claim,
  Disagreement,
  Finding,
  RunOptions,
  Send,
  SourceDoc,
  SponsorNote,
} from "./types";
import {
  buildClaims,
  confidenceFrom,
  topicalClaims,
  unsupportedNumbers,
  verifyClaims,
  weakAgainstQuestion,
} from "./verify";

type Speaker = {
  send: Send;
  contextId: string;
  notes: SponsorNote[];
  mirror: boolean;
  pace: number;
};

function paceMs(): number {
  const raw = Number(process.env.DEMO_PACE_MS ?? "700");
  return Number.isFinite(raw) ? raw : 700;
}

async function noteSponsor(speaker: Speaker, note: SponsorNote): Promise<void> {
  const full: SponsorNote = { ...note, at: note.at ?? new Date().toISOString() };
  speaker.notes.push(full);
  await speaker.send({ type: "sponsor", note: full });
}

async function seedSponsors(speaker: Speaker, mode: Brief["mode"]): Promise<void> {
  const flags = await readSponsorFlags(mode);
  for (const entry of buildSponsorTrail([], flags)) {
    await noteSponsor(speaker, {
      sponsor: entry.id,
      state: entry.state,
      detail: entry.detail,
    });
  }
}

async function say(
  speaker: Speaker,
  from: AgentId,
  to: AgentId,
  kind: A2AKind,
  text: string,
): Promise<A2AMessage> {
  const message: A2AMessage = {
    messageId: randomUUID(),
    contextId: speaker.contextId,
    taskId: `${from}->${to}`,
    from,
    to,
    kind,
    text: text.trim(),
    createdAt: new Date().toISOString(),
  };
  await speaker.send({ type: "status", agent: from, state: "speaking" });
  await speaker.send({ type: "message", message });
  if (speaker.mirror) {
    const note = await mirrorToBand(message);
    const quiet = note.state === "skipped" || note.state === "off";
    const prior = speaker.notes.some((item) => item.sponsor === "band");
    if (!quiet) {
      const seenSame = speaker.notes.some((item) => item.sponsor === "band" && item.state === note.state);
      if (!seenSame) {
        await noteSponsor(speaker, {
          ...note,
          stage: stageForAgent(message.from),
          seat: message.from === "user" ? "scribe" : message.from,
        });
      }
    } else if (!prior) {
      await noteSponsor(speaker, { ...note, state: "off", stage: "plan" });
    }
  }
  if (speaker.pace > 0) await sleep(speaker.pace);
  await speaker.send({ type: "status", agent: from, state: "done" });
  return message;
}

function plannerText(question: string): string {
  return [
    `Question in the sabha: "${question}"`,
    "",
    "I want a decision, not a tour of the topic.",
    "Line A, what would count as an answer.",
    "Line B, papers and pages that actually bear on it, each with a URL and a quote.",
    "Line C, what is missing, especially numbers the question needs.",
    "",
    "Khabari, take the open web.",
    "Pathaka, take the papers.",
    "Sangshayi gets the next word, and Pramanika rules on every flag before Lekhaka writes.",
  ].join("\n");
}

function scoutText(name: string, docs: SourceDoc[], notes: string[]): string {
  const head =
    docs.length === 0
      ? `${name}: I came back empty.`
      : `${name}: I pulled ${docs.length} source${docs.length === 1 ? "" : "s"}. These are quotes, not a conclusion.`;
  const body = docs.map((doc, index) => {
    return [
      `[${index + 1}] ${doc.title} (${kindLabel(doc.kind)}${doc.year ? `, ${doc.year}` : ""})`,
      doc.url,
      `"${doc.excerpt}"`,
    ].join("\n");
  });
  const foot = notes.length ? notes.join(" ") : "Packet is ready for Sangshayi.";
  return [head, "", ...body, "", foot].filter(Boolean).join("\n");
}

function skepticLines(question: string, claims: Claim[]): string[] {
  const lines: string[] = [];
  for (const claim of claims) {
    const weak = weakAgainstQuestion(question, claim);
    if (weak) lines.push(weak);
  }
  if (claims.length === 0) {
    lines.push("There is nothing to challenge because the scouts brought no pages.");
  }
  return lines.slice(0, 5);
}

function openQuestions(question: string, claims: Claim[], challenges: string[]): string[] {
  const items: string[] = [];
  const citeable = claims.filter((claim) => claim.status !== "rejected");
  if (citeable.length < 2) {
    items.push("A second primary source that uses the same terms as the question.");
  }
  if (/\b(worth|rent|profit|revenue|should)\b/i.test(question)) {
    const blob = citeable.map((claim) => claim.excerpt).join(" ");
    if (!/\b(profit|rent|margin|revenue|loss|payback|cost)\b/i.test(blob)) {
      items.push("Rent, margin, and whether the idea makes money are not in these pages.");
    }
  }
  if (/latest|202\d|evidence/i.test(question)) {
    items.push("Which of these results have been replicated, and which are a single paper.");
  }
  if (challenges.some((line) => /background|encyclopedia|little vocabulary|not a business case/i.test(line))) {
    items.push("A source that answers the decision, not just the surrounding topic.");
  }
  items.push("What would change the brief if it showed up next week.");
  return [...new Set(items)].slice(0, 4);
}

function uniqLines(lines: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    const key = normalize(trimmed).slice(0, 90);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out.slice(0, 6);
}

function claimPacket(claims: Claim[]): string {
  if (claims.length === 0) return "No claims.";
  return claims
    .map((claim) => `${claim.id} [${claim.kind}] ${claim.title}\n${clip(claim.excerpt, 320)}`)
    .join("\n\n");
}

async function modelProse(input: {
  role: AgentId;
  sessionId: string;
  system: string;
  user: string;
  fallback: string;
  until?: number;
}): Promise<{ text: string; failed?: string; brain?: Brain }> {
  if (input.until && Date.now() > input.until - 2000) {
    return { text: input.fallback, failed: "time budget spent" };
  }
  const timeoutMs = Math.min(11000, Math.max(4000, (input.until ?? Date.now() + 11000) - Date.now()));
  try {
    const raw = await complete({
      role: input.role,
      system: input.system,
      user: input.user,
      sessionId: input.sessionId,
      timeoutMs,
    });
    const parsed = parseJsonObject(raw.text);
    const fromJson = typeof parsed?.prose === "string" ? parsed.prose : "";
    const prose = fromJson.trim() ? fromJson : readableMessage(raw.text);
    const text = clip(plain(prose), 900);
    if (text.length < 24) return { text: input.fallback, failed: "empty model text", brain: raw.brain };
    return { text, brain: raw.brain };
  } catch (error) {
    const failed = error instanceof Error ? error.message : "model failed";
    return { text: input.fallback, failed };
  }
}

function scribeAccepts(text: string, docs: SourceDoc[], findings: Finding[], stance: string): boolean {
  if (unsupportedNumbers(text, docs).length > 0) return false;
  const ids = [...text.matchAll(/\bc(\d+)\b/g)].map((match) => `c${match[1]}`);
  const allowed = new Set(findings.map((finding) => finding.id));
  if (ids.some((id) => !allowed.has(id))) return false;
  if (/^do not|^there is nothing/i.test(stance) && /\b(you should|go ahead|worth opening|recommend)\b/i.test(text)) {
    return false;
  }
  if (text.length > 700) return false;
  if (overlapRatio(stance, text) < 0.05 && ids.length === 0) return false;
  return true;
}

async function deliberate(
  speaker: Speaker,
  question: string,
  docs: SourceDoc[],
  draft: Claim[],
  base: string[],
): Promise<{ claims: Claim[]; challenges: string[]; disagreements: Disagreement[]; findings: Finding[] }> {
  const claims = verifyClaims(draft, docs);
  const challenges = uniqLines([...base, ...extraChallenges(question, claims)].map((line) => readableMessage(line)));
  await say(
    speaker,
    "skeptic",
    "fact_checker",
    "challenge",
    ["Holding each claim up to the question.", "", ...challenges, "", "Pramanika, rule on these flags. A quote stays only if it is in the page."].join("\n"),
  );
  const disagreements = disagreementsFrom(question, claims, challenges);
  await say(speaker, "fact_checker", "skeptic", "verdict", checkerSpeech(claims, disagreements));
  await say(speaker, "skeptic", "scribe", "challenge", skepticAck(disagreements));
  return { claims, challenges, disagreements, findings: findingsFrom(question, claims) };
}

async function finish(input: {
  speaker: Speaker;
  question: string;
  mode: Brief["mode"];
  provider: string;
  claims: Claim[];
  challenges: string[];
  answer: string;
  confidence: number;
  stance: string;
  findings: Finding[];
  disagreements: Disagreement[];
  capturedAt?: string;
  sponsorNotes?: SponsorNote[];
}): Promise<Brief> {
  const opens = openQuestions(input.question, input.claims, input.challenges);
  const brief = renderBrief({
    question: input.question,
    mode: input.mode,
    provider: input.provider,
    answer: input.answer,
    confidence: input.confidence,
    openQuestions: opens,
    claims: input.claims,
    challenges: input.challenges,
    capturedAt: input.capturedAt,
    stance: input.stance,
    findings: input.findings,
    disagreements: input.disagreements,
  });
  await say(
    input.speaker,
    "scribe",
    "user",
    "brief",
    [
      `Decision: ${brief.stance}`,
      "",
      `Confidence ${brief.confidence} out of 100, from the quote check.`,
      `Findings ${input.findings.length}. Flags ruled ${input.disagreements.length}.`,
      "Rejected quotes stay out of the decision and stay visible in the quote check.",
    ].join("\n"),
  );
  const notes = [...input.speaker.notes, ...(input.sponsorNotes ?? [])];
  const flags = await readSponsorFlags(input.mode);
  const published = attachSponsorTrail(brief, notes, flags);
  await input.speaker.send({ type: "brief", brief: published });
  return published;
}

async function openCouncil(question: string, send: Send, mirror: boolean): Promise<Speaker> {
  const speaker: Speaker = { send, contextId: randomUUID(), notes: [], mirror, pace: 0 };
  await send({ type: "status", agent: "planner", state: "speaking" });
  await send({ type: "status", agent: "web_scout", state: "speaking" });
  await send({ type: "status", agent: "paper_scout", state: "speaking" });
  return speaker;
}

function providerLabel(primary: string, used: Array<Brain | undefined>): string {
  const names = used.filter((item): item is Brain => Boolean(item));
  const unique = [...new Set(names)];
  if (unique.length === 0) return primary;
  return unique.join(" then ");
}

type GatheredBrief = {
  docs: SourceDoc[];
  claims: Claim[];
  challenges: string[];
  answer: string;
  confidence: number;
  stance: string;
  findings: Finding[];
  disagreements: Disagreement[];
  provider: string;
};

async function publishGathered(input: {
  speaker: Speaker;
  question: string;
  mode: Brief["mode"];
  provider: string;
  started: number;
  web: SourceDoc[];
  papers: SourceDoc[];
  notes: string[];
  live: boolean;
}): Promise<GatheredBrief> {
  const { speaker, question } = input;
  await say(speaker, "planner", "web_scout", "task", plannerText(question));
  const webNotes = input.notes.filter((note) => /Web Scout|search source|Wikipedia|DuckDuckGo/i.test(note));
  const paperNotes = input.notes.filter((note) => /Paper Scout|paper index|arXiv|OpenAlex|Europe|Crossref/i.test(note));
  await say(speaker, "web_scout", "skeptic", "finding", scoutText("Khabari", input.web, webNotes));
  await say(speaker, "paper_scout", "skeptic", "finding", scoutText("Pathaka", input.papers, paperNotes));

  const docs = [...input.web, ...input.papers];
  const draft = buildClaims(docs).map((claim, index) => ({ ...claim, id: `c${index + 1}` }));
  let base = skepticLines(question, draft);
  const brains: Array<Brain | undefined> = [];
  if (input.live && Date.now() - input.started < 34000) {
    await speaker.send({ type: "status", agent: "skeptic", state: "speaking" });
    const skill = skillPrompt();
    await noteSponsor(speaker, {
      sponsor: "finch",
      state: "loaded",
      detail: "Citation discipline pasted into Sangshayi's prompt.",
      stage: "challenge",
      seat: "skeptic",
    });
    const skeptic = await modelProse({
      role: "skeptic",
      sessionId: speaker.contextId,
      system: [
        "You are Sangshayi, the skeptic in ShodhSabha.",
        "Challenge claims that do not answer the question. Refer to ids like c1.",
        "Do not add sources, URLs, or numbers.",
        "Short sentences. No dash characters.",
        skill,
        'Return JSON only: {"prose":"..."}',
      ].join(" "),
      user: `Question: ${question}\n\nClaims:\n${claimPacket(draft)}\n\nLocal flags:\n${base.join("\n")}`,
      fallback: base.join("\n"),
      until: input.started + 36000,
    });
    brains.push(skeptic.brain);
    if (skeptic.brain === "lyzr") {
      await noteSponsor(speaker, {
        sponsor: "lyzr",
        state: "used",
        detail: "Sangshayi answered through the Lyzr inference chat.",
        stage: "challenge",
        seat: "skeptic",
      });
    }
    if (!skeptic.failed) base = uniqLines([...skeptic.text.split(/\n+/), ...base]);
  }

  const ruled = await deliberate(speaker, question, docs, draft, base);
  const blocked = irrelevantClaimIds(question, ruled.claims, ruled.challenges);
  const findings = applyRulings(ruled.findings, blocked);
  const stance = stanceFrom(question, ruled.claims, findings, blocked);
  let answer = answerFrom(question, ruled.claims, findings, blocked);
  const locked = /^do not|^there is nothing/i.test(stance);
  if (input.live && !locked && Date.now() - input.started < 46000) {
    const skill = skillPrompt();
    await noteSponsor(speaker, {
      sponsor: "finch",
      state: "loaded",
      detail: "Citation discipline pasted into Lekhaka's prompt.",
      stage: "write",
      seat: "scribe",
    });
    const scribe = await modelProse({
      role: "scribe",
      sessionId: speaker.contextId,
      system: [
        "You are Lekhaka, the scribe in ShodhSabha.",
        "Write two or three sentences a person could act on.",
        "Cite findings as (c1). Use only the findings you are given.",
        "Do not add numbers, URLs, or papers. No dash characters.",
        skill,
        'Return JSON only: {"prose":"..."}',
      ].join(" "),
      user: `Question: ${question}\n\nDecision draft:\n${stance}\n\nFindings:\n${findings
        .map((finding) => `${finding.id} [${finding.strength}] ${finding.text}`)
        .join("\n")}`,
      fallback: answer,
      until: input.started + 48000,
    });
    brains.push(scribe.brain);
    if (scribe.brain === "lyzr") {
      await noteSponsor(speaker, {
        sponsor: "lyzr",
        state: "used",
        detail: "Lekhaka answered through the Lyzr inference chat.",
        stage: "write",
        seat: "scribe",
      });
    }
    if (!scribe.failed && scribeAccepts(scribe.text, docs, findings, stance)) {
      answer = scribe.text;
    }
  }

  const moneyGap =
    /\b(worth|rent|profit|revenue|should)\b/i.test(question) &&
    topicalClaims(question, ruled.claims).every((claim) => !/\b(profit|rent|margin|revenue|loss|payback|cost)\b/i.test(claim.excerpt));
  const confidence = confidenceCap(
    stance,
    findings,
    confidenceFrom(ruled.claims, moneyGap ? 28 : 0, question, blocked),
  );
  return {
    docs,
    claims: ruled.claims,
    challenges: ruled.challenges,
    answer,
    confidence,
    stance,
    findings,
    disagreements: ruled.disagreements,
    provider: input.live ? providerLabel(input.provider, brains) : input.provider,
  };
}

export async function runKeyless(question: string, send: Send, mirror = false): Promise<Brief> {
  const started = Date.now();
  const speaker = await openCouncil(question, send, mirror);
  await send({
    type: "meta",
    mode: "keyless",
    provider: "none",
    label: "Keyless gather. Public sources, no model call.",
    question,
  });
  await seedSponsors(speaker, "keyless");
  const gathered = await gatherSources(question);
  const demo = matchDemo(question);
  if (gathered.web.length + gathered.papers.length === 0 && demo) {
    return replayDemo(demo.id, send);
  }
  const packet = await publishGathered({
    speaker,
    question,
    mode: "keyless",
    provider: "none",
    started,
    web: gathered.web,
    papers: gathered.papers,
    notes: gathered.notes,
    live: false,
  });
  return finish({
    speaker,
    question,
    mode: "keyless",
    provider: packet.provider,
    claims: packet.claims,
    challenges: packet.challenges,
    answer: packet.answer,
    confidence: packet.confidence,
    stance: packet.stance,
    findings: packet.findings,
    disagreements: packet.disagreements,
  });
}

export async function runLive(question: string, send: Send): Promise<Brief> {
  const brain = detectBrain();
  const started = Date.now();
  const speaker = await openCouncil(question, send, true);
  await send({
    type: "meta",
    mode: "live",
    provider: brain,
    label: `Live council via ${brain}. If that model fails, the next configured one answers.`,
    question,
  });
  await seedSponsors(speaker, "live");
  const gathered = await gatherSources(question);
  const demo = matchDemo(question);
  if (gathered.web.length + gathered.papers.length === 0 && demo) {
    return replayDemo(demo.id, send);
  }

  const packet = await publishGathered({
    speaker,
    question,
    mode: "live",
    provider: brain,
    started,
    web: gathered.web,
    papers: gathered.papers,
    notes: gathered.notes,
    live: true,
  });
  let answer = packet.answer;
  if (!speaker.notes.some((note) => note.sponsor === "finch" && note.state === "loaded")) {
    await noteSponsor(speaker, {
      sponsor: "finch",
      state: "ready",
      detail: "Skill file is on disk. This run did not reach a model call, so it was not pasted in.",
      stage: "write",
    });
  }
  if (lyzrReady() && !speaker.notes.some((note) => note.sponsor === "lyzr" && note.state === "used")) {
    const named = packet.provider;
    const other = named !== "lyzr" && !named.startsWith("lyzr");
    await noteSponsor(speaker, {
      sponsor: "lyzr",
      state: "ready",
      detail: other
        ? `Configured. This run answered with ${named}.`
        : "Configured. No Lyzr reply landed, so the seat kept its fallback.",
      stage: "write",
    });
  }

  if (agent37Configured() && Date.now() - started < 40000) {
    try {
      const second = await agent37Respond(
        [
          "You are a second scribe for ShodhSabha.",
          "Rewrite the answer in four sentences.",
          "Do not add URLs, papers, or numbers that are not already in the draft.",
          `Question: ${question}`,
          `Draft: ${answer}`,
        ].join("\n"),
      );
      const invented = unsupportedNumbers(second.text, packet.docs);
      if (invented.length === 0 && scribeAccepts(plain(second.text), packet.docs, packet.findings, packet.stance)) {
        answer = plain(second.text);
        await noteSponsor(speaker, {
          sponsor: "agent37",
          state: "used",
          detail: "Agent37 rewrote the scribe pass on the configured instance.",
          stage: "write",
          seat: "scribe",
        });
      } else {
        await noteSponsor(speaker, {
          sponsor: "agent37",
          state: "failed",
          detail: invented.length
            ? `Agent37 added ${invented.join(", ")}, which is not in the packet. Draft kept.`
            : "Agent37 drifted off the packet. Draft kept.",
          stage: "write",
          seat: "scribe",
        });
      }
    } catch (error) {
      await noteSponsor(speaker, {
        sponsor: "agent37",
        state: "failed",
        detail: error instanceof Error ? error.message : "Agent37 call failed.",
        stage: "write",
        seat: "scribe",
      });
    }
  } else if (agent37Configured()) {
    await noteSponsor(speaker, {
      sponsor: "agent37",
      state: "ready",
      detail: "Keys are set. Not enough time left to call the instance.",
      stage: "write",
      seat: "scribe",
    });
  } else if (process.env.AGENT37_API_KEY || process.env.AGENT37_INSTANCE_URL) {
    await noteSponsor(speaker, {
      sponsor: "agent37",
      state: "off",
      detail: "Needs both AGENT37_API_KEY and AGENT37_INSTANCE_URL.",
      stage: "write",
      seat: "scribe",
    });
  }

  if (process.env.ADAL_ENABLED === "false") {
    await noteSponsor(speaker, {
      sponsor: "adal",
      state: "off",
      detail: "ADAL_ENABLED is false. The CLI was not called.",
      stage: "write",
      seat: "scribe",
    });
  } else if (Date.now() - started >= 45000) {
    await noteSponsor(speaker, {
      sponsor: "adal",
      state: "ready",
      detail: "Not enough time left to call the AdaL CLI.",
      stage: "write",
      seat: "scribe",
    });
  } else if (!(await adalInstalled())) {
    await noteSponsor(speaker, {
      sponsor: "adal",
      state: "off",
      detail: "adal is not installed on this host. The shodh-scout file is a coding skill and is not pasted into prompts.",
      stage: "write",
      seat: "scribe",
    });
  } else {
    try {
      const note = await adalQuery(
        ["Do not edit files. In three sentences, name one missing source for this research question.", question].join("\n"),
      );
      answer = `${answer}\n\nAdaL, on the local CLI, flagged a gap: ${clip(plain(note), 400)}`;
      await noteSponsor(speaker, {
        sponsor: "adal",
        state: "used",
        detail: "Local AdaL CLI returned a gap note.",
        stage: "write",
        seat: "scribe",
      });
    } catch {
      await noteSponsor(speaker, {
        sponsor: "adal",
        state: "failed",
        detail: "adal is installed but the query failed. The brief was not changed.",
        stage: "write",
        seat: "scribe",
      });
    }
  }

  return finish({
    speaker,
    question,
    mode: "live",
    provider: packet.provider,
    claims: packet.claims,
    challenges: packet.challenges,
    answer,
    confidence: packet.confidence,
    stance: packet.stance,
    findings: packet.findings,
    disagreements: packet.disagreements,
  });
}

export async function replayDemo(demoId: string, send: Send): Promise<Brief> {
  const demo = loadDemo(demoId);
  const pace = paceMs();
  const flags = await readSponsorFlags("demo");
  const brief = attachSponsorTrail(enrichBrief(demo.brief), [], flags);
  await send({
    type: "meta",
    mode: "demo",
    provider: "recording",
    label: demo.label,
    question: demo.question,
  });
  for (const entry of buildSponsorTrail([], flags)) {
    await send({
      type: "sponsor",
      note: {
        sponsor: entry.id,
        state: entry.state,
        detail: entry.detail,
        at: new Date().toISOString(),
      },
    });
  }
  for (const event of demo.events) {
    if (event.type === "meta") continue;
    if (event.type === "message") {
      await send({ type: "status", agent: event.message.from, state: "speaking" });
      await send(event);
      if (pace > 0) await sleep(pace);
      await send({ type: "status", agent: event.message.from, state: "done" });
      continue;
    }
    if (event.type === "brief") {
      await send({ type: "brief", brief });
      continue;
    }
    if (event.type === "sponsor" || event.type === "status") {
      await send(event);
    }
  }
  return brief;
}

async function replayCached(entry: CacheEntry, send: Send): Promise<Brief> {
  for (const event of entry.events) {
    if (event.type === "status") continue;
    if (event.type === "meta") {
      await send({
        ...event,
        cached: true,
        label: "Cached council. Same checked sources, no new model call.",
      });
      continue;
    }
    if (event.type === "message") {
      await send({ type: "status", agent: event.message.from, state: "speaking" });
      await send(event);
      await sleep(260);
      await send({ type: "status", agent: event.message.from, state: "done" });
      continue;
    }
    await send(event);
  }
  return entry.brief;
}

export async function runSabha(options: RunOptions): Promise<Brief> {
  const question = options.question.trim();
  const rejection = researchQuestionError(question);
  if (rejection) throw new Error(rejection);
  const brain = detectBrain();
  const named = options.demoId ? { id: options.demoId } : null;
  const matched = matchDemo(question);
  const demo = named ?? matched;
  const useDemo = options.forceDemo || (brain === "none" && Boolean(demo));
  if (useDemo && demo) {
    try {
      return await replayDemo(demo.id, options.send);
    } catch (error) {
      if (options.forceDemo || options.demoId) throw error;
    }
  }

  if (!options.forceDemo) {
    const hit = readCache(question);
    if (hit) return replayCached(hit, options.send);
  }

  let started = false;
  const send: Send = async (event) => {
    started = true;
    await options.send(event);
  };
  try {
    if (brain === "none") return await runKeyless(question, send, false);
    return await runLive(question, send);
  } catch (error) {
    if (!started && matched) return replayDemo(matched.id, options.send);
    throw error;
  }
}

export { matchDemo };
