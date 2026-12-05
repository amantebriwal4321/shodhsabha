import { agentById } from "./agents";
import type {
  AgentId,
  Brief,
  SponsorId,
  SponsorNote,
  SponsorRunState,
  SponsorStage,
  SponsorTrailEntry,
} from "./types";

export type SponsorFlags = {
  mode: Brief["mode"];
  lyzr: boolean;
  band: boolean;
  finchSigning: boolean;
  agent37: boolean;
  adal: boolean;
};

type CatalogEntry = {
  id: SponsorId;
  name: string;
  role: string;
  stages: SponsorStage[];
  seats: AgentId[];
  why: string;
  env: string;
};

const STAGE_LABEL: Record<SponsorStage, string> = {
  plan: "Plan",
  gather: "Gather",
  challenge: "Challenge",
  rule: "Rule",
  write: "Write",
};

export const SPONSOR_STATE_LABEL: Record<SponsorRunState, string> = {
  used: "Used this run",
  loaded: "Loaded",
  ready: "Ready",
  off: "Off",
  failed: "Failed",
};

const CATALOG: CatalogEntry[] = [
  {
    id: "lyzr",
    name: "Lyzr",
    role: "Primary brain for the reasoning seats",
    stages: ["challenge", "write"],
    seats: ["skeptic", "scribe"],
    why: "Sangshayi and Lekhaka call Lyzr Studio when the key is set.",
    env: "LYZR_API_KEY and LYZR_AGENT_ID",
  },
  {
    id: "band",
    name: "BAND",
    role: "Mirrors each public line into a room",
    stages: ["plan", "gather", "challenge", "rule", "write"],
    seats: ["planner", "web_scout", "paper_scout", "skeptic", "fact_checker", "scribe"],
    why: "Judges can watch the same council lines outside this page.",
    env: "BAND_API_KEY, BAND_CHAT_ID, BAND_MENTION_HANDLE",
  },
  {
    id: "finch",
    name: "Finch",
    role: "Citation skill, and this app as a Finch agent",
    stages: ["challenge", "write"],
    seats: ["skeptic", "scribe"],
    why: "Citation discipline is pasted into Sangshayi and Lekhaka on a live model call.",
    env: "FINCH_KEY_ID and FINCH_REQUEST_SECRET to sign",
  },
  {
    id: "agent37",
    name: "Agent37",
    role: "Second scribe on an existing instance",
    stages: ["write"],
    seats: ["scribe"],
    why: "It may rewrite Lekhaka's draft. The packet can still reject the rewrite.",
    env: "AGENT37_API_KEY and AGENT37_INSTANCE_URL",
  },
  {
    id: "adal",
    name: "AdaL",
    role: "Local gap note from the CLI",
    stages: ["write"],
    seats: ["scribe"],
    why: "A logged-in adal binary can name one missing source. The shodh-scout file is not pasted into prompts.",
    env: "adal on PATH. No API key. ADAL_ENABLED=false skips it",
  },
];

const RANK: Record<SponsorRunState, number> = {
  off: 0,
  ready: 1,
  failed: 2,
  loaded: 3,
  used: 4,
};

export function normalizeSponsorState(state: SponsorNote["state"]): SponsorRunState {
  if (state === "skipped") return "off";
  return state;
}

export function stageForAgent(agent: AgentId): SponsorStage {
  if (agent === "planner") return "plan";
  if (agent === "web_scout" || agent === "paper_scout") return "gather";
  if (agent === "skeptic") return "challenge";
  if (agent === "fact_checker") return "rule";
  return "write";
}

function stagesLabel(stages: SponsorStage[]): string {
  return stages.map((stage) => STAGE_LABEL[stage]).join(", ");
}

function seatsLabel(seats: AgentId[]): string {
  return seats.map((seat) => agentById(seat).hindi || agentById(seat).name).join(", ");
}

function defaultState(id: SponsorId, flags: SponsorFlags): SponsorRunState {
  if (id === "finch") return "ready";
  if (id === "lyzr") return flags.lyzr ? "ready" : "off";
  if (id === "band") return flags.band ? "ready" : "off";
  if (id === "agent37") return flags.agent37 ? "ready" : "off";
  return flags.adal ? "ready" : "off";
}

function finchSuffix(flags: SponsorFlags): string {
  return flags.finchSigning
    ? " Finch signs /api/finch/* with FINCH_KEY_ID."
    : " GET /api/finch/health answers with no signature.";
}

function finchTail(detail: string): string {
  const at = detail.search(/GET \/api\/finch|Finch signs/);
  return at >= 0 ? detail.slice(at) : "";
}

function baselineDetail(id: SponsorId, flags: SponsorFlags): string {
  if (flags.mode === "demo") {
    if (id === "finch") {
      return `Not pasted into a prompt on this recorded run.${finchSuffix(flags)}`;
    }
    return "Not called on this recorded run.";
  }
  if (id === "lyzr") {
    return flags.lyzr
      ? "Configured. A live seat shows Used when Lyzr answers."
      : "Off until LYZR_API_KEY and LYZR_AGENT_ID are set.";
  }
  if (id === "band") {
    return flags.band
      ? "Configured. The next live line can post into the room."
      : "Off until BAND_API_KEY, BAND_CHAT_ID, and BAND_MENTION_HANDLE are set.";
  }
  if (id === "finch") {
    if (flags.mode === "keyless") {
      return `Skill file is on disk. This run made no model call, so it was not pasted in.${finchSuffix(flags)}`;
    }
    return `Skill file is on disk. A live run pastes it into Sangshayi and Lekhaka.${finchSuffix(flags)}`;
  }
  if (id === "agent37") {
    return flags.agent37
      ? "Configured. It runs on a live scribe pass when time remains."
      : "Off until AGENT37_API_KEY and AGENT37_INSTANCE_URL are set.";
  }
  return flags.adal
    ? "CLI is on PATH. A live run can ask it for one gap."
    : "Off. adal is not installed here. The shodh-scout file is not pasted into prompts.";
}

function pickState(notes: SponsorNote[]): SponsorRunState {
  let best: SponsorRunState = "off";
  for (const note of notes) {
    const state = normalizeSponsorState(note.state);
    if (RANK[state] > RANK[best]) best = state;
  }
  return best;
}

function whenOf(notes: SponsorNote[]): string {
  const bits: string[] = [];
  for (const note of notes) {
    const state = normalizeSponsorState(note.state);
    if (state === "off" || state === "ready") continue;
    const stage = note.stage ? STAGE_LABEL[note.stage] : "";
    const seat = note.seat ? agentById(note.seat).hindi || agentById(note.seat).name : "";
    const bit = [stage, seat].filter(Boolean).join(", ");
    if (bit && !bits.includes(bit)) bits.push(bit);
  }
  return bits.join("; ");
}

function detailFrom(id: SponsorId, notes: SponsorNote[], state: SponsorRunState, flags: SponsorFlags): string {
  const matching = notes.filter((note) => normalizeSponsorState(note.state) === state);
  const unique: string[] = [];
  for (const note of matching) {
    const text = note.detail.trim();
    if (text && !unique.includes(text)) unique.push(text);
  }
  const joined = id === "finch" && state === "loaded" ? unique.join(" ") : unique[unique.length - 1] ?? "";
  let detail = joined;
  if (id === "finch" && !detail.includes("/api/finch")) detail = `${detail}${finchSuffix(flags)}`.trim();
  return detail || baselineDetail(id, flags);
}

export function buildSponsorTrail(notes: SponsorNote[], flags: SponsorFlags): SponsorTrailEntry[] {
  return CATALOG.map((item) => {
    const mine = notes.filter((note) => note.sponsor === item.id);
    const state = mine.length ? pickState(mine) : defaultState(item.id, flags);
    const detail = mine.length ? detailFrom(item.id, mine, state, flags) : baselineDetail(item.id, flags);
    return {
      id: item.id,
      name: item.name,
      role: item.role,
      stagesLabel: stagesLabel(item.stages),
      seatsLabel: seatsLabel(item.seats),
      why: item.why,
      env: item.env,
      state,
      detail,
      when: whenOf(mine),
    };
  });
}

export function overlayTrail(baseline: SponsorTrailEntry[], notes: SponsorNote[]): SponsorTrailEntry[] {
  if (notes.length === 0) return baseline;
  return baseline.map((entry) => {
    const mine = notes.filter((note) => note.sponsor === entry.id);
    if (mine.length === 0) return entry;
    const state = pickState(mine);
    const matching = mine.filter((note) => normalizeSponsorState(note.state) === state);
    const unique: string[] = [];
    for (const note of matching) {
      const text = note.detail.trim();
      if (text && !unique.includes(text)) unique.push(text);
    }
    const when = whenOf(mine);
    let detail = entry.id === "finch" && state === "loaded" ? unique.join(" ") : unique[unique.length - 1] ?? "";
    if (entry.id === "finch" && !detail.includes("/api/finch")) {
      const tail = finchTail(entry.detail);
      if (tail) detail = `${detail} ${tail}`.trim();
    }
    return { ...entry, state, detail, when };
  });
}

export function sponsorTrailMarkdown(entries: SponsorTrailEntry[]): string {
  const lines = ["## Sponsor trail", ""];
  for (const entry of entries) {
    const when = entry.when ? ` At ${entry.when}.` : "";
    lines.push(`- ${entry.name} (${entry.state}). ${entry.role}. ${entry.stagesLabel}.${when} ${entry.detail} Env: ${entry.env}.`);
  }
  return lines.join("\n");
}

export function attachSponsorTrail(brief: Brief, notes: SponsorNote[], flags: SponsorFlags): Brief {
  if (brief.markdown.includes("## Sponsor trail")) return brief;
  const sponsors = buildSponsorTrail(notes, flags);
  return {
    ...brief,
    sponsors,
    markdown: `${brief.markdown}\n\n${sponsorTrailMarkdown(sponsors)}`,
  };
}

export function sponsorCatalogCopy(): string {
  return CATALOG.map((item) => [item.name, item.role, item.why, item.env, ...item.stages, ...item.seats].join(" ")).join("\n");
}
