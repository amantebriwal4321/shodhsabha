export type AgentId =
  | "planner"
  | "web_scout"
  | "paper_scout"
  | "skeptic"
  | "fact_checker"
  | "scribe"
  | "user";

export type SourceKind = "arxiv" | "openalex" | "wikipedia" | "web" | "europepmc" | "crossref";

export type SourceDoc = {
  id: string;
  kind: SourceKind;
  title: string;
  url: string;
  excerpt: string;
  text: string;
  year?: string;
};

export type ClaimStatus = "verified" | "partial" | "rejected";

export type Claim = {
  id: string;
  sourceId: string;
  title: string;
  url: string;
  kind: SourceKind;
  excerpt: string;
  status: ClaimStatus;
  note: string;
};

export type A2AKind = "task" | "finding" | "challenge" | "verdict" | "brief";

export type A2AMessage = {
  messageId: string;
  contextId: string;
  taskId: string;
  from: AgentId;
  to: AgentId;
  kind: A2AKind;
  text: string;
  createdAt: string;
};

export type Citation = {
  id: string;
  title: string;
  url: string;
  kind: SourceKind;
  excerpt: string;
  status: ClaimStatus;
};

export type EvidenceStrength = "strong" | "moderate" | "weak";

export type Finding = {
  id: string;
  text: string;
  strength: EvidenceStrength;
  status: ClaimStatus;
  title: string;
  url: string;
  kind: SourceKind;
  why: string;
};

export type Ruling = "upheld" | "overruled" | "noted";

export type Disagreement = {
  claimId: string;
  skeptic: string;
  ruling: Ruling;
  checker: string;
};

export type Brief = {
  question: string;
  mode: "demo" | "keyless" | "live";
  provider: string;
  answer: string;
  markdown: string;
  confidence: number;
  openQuestions: string[];
  citations: Citation[];
  stance?: string;
  findings?: Finding[];
  disagreements?: Disagreement[];
  capturedAt?: string;
  sponsors?: SponsorTrailEntry[];
};

export type SponsorId = "lyzr" | "band" | "finch" | "agent37" | "adal";

export type SponsorRunState = "used" | "loaded" | "ready" | "off" | "failed";

export type SponsorStage = "plan" | "gather" | "challenge" | "rule" | "write";

export type SponsorNote = {
  sponsor: SponsorId;
  state: SponsorRunState | "skipped";
  detail: string;
  stage?: SponsorStage;
  seat?: AgentId;
  at?: string;
};

export type SponsorTrailEntry = {
  id: SponsorId;
  name: string;
  role: string;
  stagesLabel: string;
  seatsLabel: string;
  why: string;
  env: string;
  state: SponsorRunState;
  detail: string;
  when: string;
};

export type SabhaEvent =
  | {
      type: "meta";
      mode: Brief["mode"];
      provider: string;
      label: string;
      question: string;
      cached?: boolean;
    }
  | {
      type: "status";
      agent: AgentId;
      state: "listening" | "speaking" | "done";
    }
  | { type: "message"; message: A2AMessage }
  | { type: "brief"; brief: Brief }
  | { type: "sponsor"; note: SponsorNote };

export type Send = (event: SabhaEvent) => void | Promise<void>;

export type RunOptions = {
  question: string;
  demoId?: string;
  forceDemo?: boolean;
  send: Send;
};
