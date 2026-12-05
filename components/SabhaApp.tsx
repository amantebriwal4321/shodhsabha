"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { COUNCIL, agentById } from "@/lib/agents";
import { researchQuestionError } from "@/lib/guard";
import { buildSponsorTrail, overlayTrail } from "@/lib/sponsor-layer";
import { readableMessage } from "@/lib/text";
import type { A2AMessage, AgentId, Brief, Citation, Disagreement, Finding, SponsorNote, SponsorTrailEntry } from "@/lib/types";
import { SponsorStrip, SponsorTick, sponsorMark } from "./SponsorStrip";

type DemoChip = { id: string; question: string; blurb: string };
type Health = {
  brain: string;
  sponsors: Record<string, boolean>;
  sponsorTrail?: SponsorTrailEntry[];
  demos: DemoChip[];
};

type FeedItem =
  | { kind: "message"; key: string; message: A2AMessage }
  | { kind: "sponsor"; key: string; note: SponsorNote };

const FALLBACK_TRAIL = buildSponsorTrail([], {
  mode: "live",
  lyzr: false,
  band: false,
  finchSigning: false,
  agent37: false,
  adal: false,
});

type SeatState = "idle" | "speaking" | "done";
type Phase = "idle" | "running" | "done" | "failed";

const FALLBACK_DEMOS: DemoChip[] = [
  {
    id: "hallucination",
    question: "What does the latest evidence say about LLM hallucination fixes?",
    blurb: "Papers against an encyclopedia page",
  },
  {
    id: "cloud-kitchen",
    question: "Is it worth opening a cloud kitchen in Koramangala?",
    blurb: "Refuses a yes when the money is missing",
  },
  {
    id: "microplastics",
    question: "What are the health effects of microplastics?",
    blurb: "What the reviews support, and the gap",
  },
];

const KICKER: Record<string, string> = {
  hallucination: "Latest evidence",
  "cloud-kitchen": "A local bet",
  microplastics: "Health effects",
};

const DOING: Record<string, string> = {
  planner: "splitting the question",
  web_scout: "reading the open web",
  paper_scout: "searching papers",
  skeptic: "challenging weak claims",
  fact_checker: "ruling on each flag",
  scribe: "writing the decision",
};

const IDLE: Record<string, string> = {
  planner: "Sets the plan",
  web_scout: "Brings back pages",
  paper_scout: "Brings back papers",
  skeptic: "Pushes back",
  fact_checker: "Rules in code",
  scribe: "Writes the decision",
};

const PHASES = [
  { id: "plan", label: "Plan" },
  { id: "gather", label: "Gather" },
  { id: "challenge", label: "Challenge" },
  { id: "rule", label: "Rule" },
  { id: "write", label: "Write" },
];

const KIND_LABEL: Record<string, string> = {
  task: "Task",
  finding: "Finding",
  challenge: "Challenge",
  verdict: "Verdict",
  brief: "Brief",
};

const SOURCE_LABEL: Record<string, string> = {
  arxiv: "arXiv",
  openalex: "OpenAlex",
  wikipedia: "Wikipedia",
  web: "Web",
  europepmc: "Europe PMC",
  crossref: "Crossref",
};

const STRENGTH_LABEL: Record<string, string> = {
  strong: "Strong",
  moderate: "Moderate",
  weak: "Weak",
};

const RULING_LABEL: Record<string, string> = {
  upheld: "Upheld",
  overruled: "Overruled",
  noted: "Noted",
};

class FriendlyError extends Error {}

async function readSSE(response: Response, onEvent: (event: string, data: Record<string, unknown>) => void) {
  const reader = response.body?.getReader();
  if (!reader) throw new FriendlyError("The council could not open a connection. Try again.");
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() ?? "";
    for (const chunk of chunks) {
      if (chunk.startsWith(":")) continue;
      let event = "message";
      const dataLines: string[] = [];
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;
      try {
        onEvent(event, JSON.parse(dataLines.join("\n")) as Record<string, unknown>);
      } catch {
        /* a half written chunk is skipped */
      }
    }
  }
}

function Mark({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="mark">
      <g transform="translate(24 24)">
        {[0, 60, 120, 180, 240, 300].map((deg, i) => (
          <ellipse key={deg} cx="0" cy="-12" rx="5.2" ry="11" transform={`rotate(${deg})`} fill={COUNCIL[i].color} opacity="0.92" />
        ))}
        <circle r="5.4" fill="var(--bg)" />
        <circle r="2.6" fill="var(--saffron)" />
      </g>
    </svg>
  );
}

function Monogram({ id, size = 34 }: { id: AgentId; size?: number }) {
  const agent = agentById(id);
  return (
    <span
      className="mono"
      style={{
        width: size,
        height: size,
        background: `color-mix(in srgb, ${agent.color} 22%, transparent)`,
        borderColor: agent.color,
        color: agent.color,
      }}
    >
      {agent.hindi.slice(0, 1) || "·"}
    </span>
  );
}

function friendly(message: string): string {
  if (/not a research question/i.test(message)) return message;
  if (/already in session|few seconds/i.test(message)) return "The council is already in session. Wait a few seconds and try again.";
  if (/timed? ?out|abort|504|gateway/i.test(message)) return "The council ran out of time on that one. Try a shorter question, or pick a sample.";
  if (/characters|ask a question|too short/i.test(message)) return "Ask a question, from 3 to 500 characters.";
  if (/429|rate|too many/i.test(message)) return "Too many questions at once. Give it a minute and try again.";
  if (message && message.length < 180 && !/error|exception|stack|undefined/i.test(message)) return message;
  return "The council hit a snag and could not finish. Try again, or pick one of the samples.";
}

function useCount(target: number) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setShown(target);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 700);
      setShown(Math.round(target * (1 - Math.pow(1 - t, 3))));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return shown;
}

function HoverCite({ finding, label }: { finding: Finding; label: string }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef(0);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const open = () => {
    window.clearTimeout(closeTimer.current);
    const rect = anchor.current?.getBoundingClientRect();
    if (!rect) return;
    setPlace({ top: rect.bottom - 4, left: Math.min(rect.left, window.innerWidth - 336) });
  };
  const close = () => {
    closeTimer.current = window.setTimeout(() => setPlace(null), 160);
  };
  return (
    <span className="cite-wrap" onMouseEnter={open} onMouseLeave={close} onFocus={open} onBlur={() => setPlace(null)}>
      <button
        type="button"
        ref={anchor}
        className="cite-btn"
        data-testid="cite-chip"
        onClick={() => document.getElementById(`claim-${finding.id}`)?.scrollIntoView({ block: "nearest" })}
      >
        {label}
      </button>
      {place ? createPortal(
        <span className="hover-card" style={{ top: place.top, left: Math.max(12, place.left) }} role="tooltip" onMouseEnter={open} onMouseLeave={close}>
          <span className={`badge ${finding.strength}`}>{STRENGTH_LABEL[finding.strength]}</span>
          <strong>{finding.title}</strong>
          <q>{finding.text}</q>
          <a className="url" href={finding.url} target="_blank" rel="noreferrer">
            {finding.url}
          </a>
        </span>,
        document.body,
      ) : null}
    </span>
  );
}

function RichText({ text, findings }: { text: string; findings: Finding[] }) {
  const parts = text.split(/(\(c\d+\))/g);
  return (
    <>
      {parts.map((part, index) => {
        const match = part.match(/^\((c\d+)\)$/);
        if (!match) return <span key={index}>{part}</span>;
        const finding = findings.find((item) => item.id === match[1]);
        if (!finding) {
          return (
            <a key={index} className="cite-ref" href={`#claim-${match[1]}`}>
              {match[1]}
            </a>
          );
        }
        return <HoverCite key={index} finding={finding} label={match[1]} />;
      })}
    </>
  );
}

function Meter({ value, reason }: { value: number; reason: string }) {
  const shown = useCount(value);
  const band = value >= 75 ? "Well supported" : value >= 45 ? "Partly supported" : "Thin evidence";
  const tone = value >= 75 ? "good" : value >= 45 ? "mid" : "low";
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - Math.max(0, Math.min(100, value)) / 100);
  return (
    <div className={`ring-meter ${tone}`} role="img" aria-label={`Confidence ${value} out of 100, ${band}`}>
      <div className="ring-wrap">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle className="ring-track" cx="50" cy="50" r={radius} />
          <circle className="ring-value" cx="50" cy="50" r={radius} strokeDasharray={circumference} strokeDashoffset={offset} />
        </svg>
        <div className="ring-num">
          <strong data-testid="confidence">{shown}</strong>
          <span>/ 100</span>
        </div>
      </div>
      <div className="ring-copy">
        <b>{band}</b>
        <p>{reason}</p>
      </div>
    </div>
  );
}

const BEAMS = [
  { from: 0, to: 1, step: 1, arch: false },
  { from: 0, to: 2, step: 1, arch: true },
  { from: 1, to: 3, step: 2, arch: true },
  { from: 2, to: 3, step: 2, arch: false },
  { from: 3, to: 4, step: 3, arch: false },
  { from: 4, to: 5, step: 4, arch: false },
];

function BeamLayer({ phaseAt, running }: { phaseAt: number; running: boolean }) {
  const doneRun = !running && phaseAt >= PHASES.length;
  return (
    <svg className="beams" viewBox="0 0 600 46" preserveAspectRatio="none" aria-hidden="true">
      {BEAMS.map((link) => {
        const x1 = 50 + link.from * 100;
        const x2 = 50 + link.to * 100;
        const mid = (x1 + x2) / 2;
        const d = link.arch ? `M ${x1} 36 Q ${mid} 6 ${x2} 36` : `M ${x1} 36 H ${x2}`;
        const state = doneRun || phaseAt > link.step ? "done" : phaseAt === link.step && running ? "live" : "idle";
        return <path key={`${link.from}-${link.to}`} d={d} className={`beam ${state}`} />;
      })}
    </svg>
  );
}

function FindingCard({ finding }: { finding: Finding }) {
  return (
    <li id={`claim-${finding.id}`} className={`finding ${finding.strength}`} data-testid="finding">
      <div className="quote-head">
        <span className={`badge ${finding.strength}`}>{STRENGTH_LABEL[finding.strength]}</span>
        <span className="chip">{SOURCE_LABEL[finding.kind] ?? "Web"}</span>
        <HoverCite finding={finding} label={finding.id} />
      </div>
      <p className="finding-text">{finding.text}</p>
      <a href={finding.url} target="_blank" rel="noreferrer" className="quote-title">
        {finding.title}
      </a>
      <p className="quote-why">{finding.why}</p>
    </li>
  );
}

function Clash({ item }: { item: Disagreement }) {
  return (
    <li className={`clash ${item.ruling}`} data-testid="disagreement">
      <div className="voice skeptic">
        <header>
          <b>Sangshayi</b>
          {item.claimId ? <span className="chip">{item.claimId}</span> : null}
        </header>
        <p>{item.skeptic}</p>
      </div>
      <div className="voice checker">
        <header>
          <b>Pramanika</b>
          <span className={`badge ${item.ruling}`}>{RULING_LABEL[item.ruling]}</span>
        </header>
        <p>{item.checker}</p>
      </div>
    </li>
  );
}

function Quote({ citation }: { citation: Citation }) {
  const icon = citation.status === "verified" ? "✓" : citation.status === "partial" ? "~" : "×";
  return (
    <li className={`quote ${citation.status}`}>
      <div className="quote-head">
        <span className={`badge ${citation.status}`}>
          <span aria-hidden="true">{icon}</span> {citation.status === "verified" ? "Verified" : citation.status === "partial" ? "Partial" : "Rejected"}
        </span>
        <span className="chip">{SOURCE_LABEL[citation.kind] ?? "Web"}</span>
      </div>
      <a href={citation.url} target="_blank" rel="noreferrer" className="quote-title">
        {citation.title}
      </a>
      <blockquote>{citation.excerpt}</blockquote>
      <p className="quote-why">
        {citation.status === "verified"
          ? "This text is inside the page the scout fetched."
          : citation.status === "partial"
            ? "Most of this text matched. Read the source before relying on it."
            : "Could not be matched to fetched text. It stays out of the decision."}
      </p>
    </li>
  );
}

function Bubble({ message }: { message: A2AMessage }) {
  const [open, setOpen] = useState(false);
  const from = agentById(message.from);
  const to = agentById(message.to);
  const text = readableMessage(message.text);
  const long = text.length > 280;
  return (
    <article className={`bubble kind-${message.kind}`} data-testid={`msg-${message.kind}`}>
      <Monogram id={message.from} size={30} />
      <div className="bubble-body">
        <header>
          <b style={{ color: from.color }}>{from.hindi || from.name}</b>
          <span className="arrow">to</span>
          <span>{message.to === "user" ? "you" : to.hindi || to.name}</span>
          <em className="kind">{KIND_LABEL[message.kind] ?? message.kind}</em>
        </header>
        <p className={long && !open ? "clamped" : ""}>{text}</p>
        {long ? (
          <button type="button" className="link" onClick={() => setOpen((value) => !value)}>
            {open ? "Show less" : "Show full message"}
          </button>
        ) : null}
      </div>
    </article>
  );
}

export function SabhaApp() {
  const [health, setHealth] = useState<Health | null>(null);
  const [question, setQuestion] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [seats, setSeats] = useState<Record<string, SeatState>>({});
  const [brief, setBrief] = useState<Brief | null>(null);
  const [mode, setMode] = useState("");
  const [cached, setCached] = useState(false);
  const [baseline, setBaseline] = useState<SponsorTrailEntry[]>(FALLBACK_TRAIL);
  const [notes, setNotes] = useState<SponsorNote[]>([]);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState<"" | "md" | "pdf">("");
  const [exportError, setExportError] = useState("");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [showThread, setShowThread] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const lastQuestion = useRef("");
  const abortRef = useRef<AbortController | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const demos = health?.demos?.length ? health.demos : FALLBACK_DEMOS;
  const running = phase === "running";

  useEffect(() => {
    fetch("/api/health")
      .then((response) => response.json())
      .then((payload: Health) => {
        setHealth(payload);
        if (payload.sponsorTrail?.length) setBaseline(payload.sponsorTrail);
      })
      .catch(() => setHealth(null));
    const saved = window.localStorage.getItem("sabha-theme");
    const initial = saved === "light" || saved === "dark" ? saved : "dark";
    setTheme(initial);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => {
    const node = threadRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [feed.length, running]);

  const flip = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    window.localStorage.setItem("sabha-theme", next);
  };

  const working = useMemo(() => {
    if (!running) return new Set<string>();
    const done = (id: string) => seats[id] === "done";
    const set = new Set<string>();
    for (const [id, state] of Object.entries(seats)) if (state === "speaking") set.add(id);
    if (!done("planner")) set.add("planner");
    else if (!done("web_scout") || !done("paper_scout")) {
      if (!done("web_scout")) set.add("web_scout");
      if (!done("paper_scout")) set.add("paper_scout");
    } else if (!done("skeptic")) set.add("skeptic");
    else if (!done("fact_checker")) set.add("fact_checker");
    else if (!done("scribe")) set.add("scribe");
    return set;
  }, [seats, running]);

  const convene = useCallback(
    async (nextQuestion: string, demoId?: string) => {
      const trimmed = nextQuestion.trim();
      if (!trimmed || running) return;
      const rejection = researchQuestionError(trimmed);
      if (rejection) {
        lastQuestion.current = trimmed;
        setQuestion(trimmed);
        setBrief(null);
        setFeed([]);
        setNotes([]);
        setMode("");
        setCached(false);
        setSeats({});
        setPhase("idle");
        setError(rejection);
        return;
      }
      lastQuestion.current = trimmed;
      setQuestion(trimmed);
      setPhase("running");
      setFeed([]);
      setBrief(null);
      setNotes([]);
      setError("");
      setExportError("");
      setMode("");
      setCached(false);
      setSeats({});
      const controller = new AbortController();
      abortRef.current = controller;
      const watchdog = window.setTimeout(() => controller.abort(), 75000);
      let gotBrief = false;
      let serverError = false;
      window.setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
      try {
        const response = await fetch("/api/sabha", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ question: trimmed, demoId, forceDemo: Boolean(demoId) && health?.brain === "none" }),
        });
        if (!response.ok || !response.body) {
          const payload = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new FriendlyError(payload?.error ? friendly(payload.error) : response.status === 504 ? friendly("504") : friendly(""));
        }
        await readSSE(response, (event, data) => {
          if (event === "meta") {
            setMode(String(data.mode ?? ""));
            setCached(Boolean(data.cached));
          } else if (event === "status") {
            const agent = String(data.agent ?? "");
            const state = data.state === "speaking" || data.state === "done" ? data.state : "idle";
            setSeats((current) => ({ ...current, [agent]: state }));
          } else if (event === "message") {
            const message = data.message as A2AMessage;
            setFeed((current) => [...current, { kind: "message", key: message.messageId, message }]);
          } else if (event === "brief") {
            gotBrief = true;
            setBrief(data.brief as Brief);
          } else if (event === "sponsor") {
            const note = data.note as SponsorNote;
            setNotes((current) => [...current, note]);
            if (note.state === "used" || note.state === "loaded" || note.state === "failed") {
              setFeed((current) => [
                ...current,
                { kind: "sponsor", key: `${note.sponsor}-${note.at ?? current.length}-${note.seat ?? "run"}`, note },
              ]);
            }
          }
          else if (event === "error") {
            serverError = true;
            setError(friendly(String(data.message ?? "")));
          }
        });
        if (!gotBrief && !serverError) setError("The council was cut short before the scribe finished. Try again, or pick a sample.");
        setPhase(gotBrief ? "done" : "failed");
      } catch (err) {
        if (gotBrief) setPhase("done");
        else {
          setError(err instanceof FriendlyError ? err.message : friendly(err instanceof Error ? err.message : ""));
          setPhase("failed");
        }
      } finally {
        window.clearTimeout(watchdog);
      }
    },
    [health?.brain, running],
  );

  async function download(format: "md" | "pdf") {
    if (!brief || exporting) return;
    setExporting(format);
    setExportError("");
    try {
      const response = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brief, format }),
      });
      if (!response.ok) throw new Error("export");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = format === "md" ? "shodhsabha-brief.md" : "shodhsabha-brief.pdf";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch {
      setExportError(`Could not make the ${format === "md" ? "Markdown" : "PDF"} file. Try once more.`);
    } finally {
      setExporting("");
    }
  }

  const counts = useMemo(() => {
    const tally = { verified: 0, partial: 0, rejected: 0 };
    for (const item of brief?.citations ?? []) tally[item.status] += 1;
    return tally;
  }, [brief]);

  const started = phase !== "idle";
  const trail = useMemo(() => overlayTrail(baseline, notes), [baseline, notes]);
  const modeLabel = mode === "demo" ? "Recorded run" : mode === "keyless" ? "Keyless gather" : mode === "live" ? "Live council" : "";
  const active = COUNCIL.filter((agent) => working.has(agent.id));
  const nowLine =
    active.length === 0
      ? "Council in session"
      : active.length === 1
        ? `${active[0].hindi} is ${DOING[active[0].id]}`
        : `${active.map((agent) => agent.hindi).join(" and ")} are working`;

  const phaseAt = (() => {
    if (!started) return -1;
    if (!running && brief) return PHASES.length;
    const done = (id: string) => seats[id] === "done";
    if (working.has("scribe") || done("fact_checker")) return 4;
    if (working.has("fact_checker") || done("skeptic")) return 3;
    if (working.has("skeptic") || (done("web_scout") && done("paper_scout"))) return 2;
    if (working.has("web_scout") || working.has("paper_scout") || done("planner")) return 1;
    return 0;
  })();

  const stance = brief?.stance || "";
  const cautious = /do not|nothing to decide|nearby topic|not enough|only moderate|only brush/i.test(stance);
  const extra =
    brief && stance && brief.answer !== stance && !brief.answer.startsWith(stance) ? brief.answer : brief && stance && brief.answer.startsWith(stance) ? brief.answer.slice(stance.length).trim() : "";
  const findings = brief?.findings ?? [];
  const disagreements = brief?.disagreements ?? [];

  return (
    <div className="page">
      <header className="top">
        <a className="brand" href="/" aria-label="ShodhSabha home">
          <Mark />
          <span className="wordmark">ShodhSabha</span>
          <span className="deva" lang="hi">
            शोध सभा
          </span>
        </a>
        <div className="top-right">
          {modeLabel ? (
            <span className="pill live" data-testid="mode-badge">
              {modeLabel}
            </span>
          ) : (
            <span className="pill" data-testid="mode-badge">
              {health ? "Ready" : "Waking up"}
            </span>
          )}
          {cached ? <span className="pill">Cached</span> : null}
          <button type="button" className="icon-btn" onClick={flip} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`} title="Theme">
            {theme === "dark" ? "☀" : "☾"}
          </button>
        </div>
      </header>
      <div className="torana" aria-hidden="true" />

      <main>
        <section className={started ? "hero compact" : "hero"}>
          {!started ? (
            <>
              <p className="eyebrow">Six agents. One decision. Quotes checked in code.</p>
              <h1>
                A brief you can <em className="mark-word">decide</em> from.
              </h1>
              <p className="lede">
                Ask one hard question. The council fetches real pages, argues in public, and writes findings with evidence strength, the flags it upheld, and what is still open.
              </p>
            </>
          ) : null}
          <form
            className="ask"
            onSubmit={(event) => {
              event.preventDefault();
              void convene(question);
            }}
          >
            <label htmlFor="q" className="sr">
              Your question
            </label>
            <input
              id="q"
              data-testid="question-input"
              value={question}
              onChange={(event) => {
                setQuestion(event.target.value);
                if (!started) setError("");
              }}
              placeholder="Is it worth opening a cloud kitchen in Koramangala?"
              maxLength={500}
              autoComplete="off"
              disabled={running}
            />
            <span className="spring-caret" aria-hidden="true" />
            <button type="submit" data-testid="start-button" disabled={running || !question.trim()}>
              {running ? "Council in session" : "Convene the sabha"}
            </button>
          </form>
          {error && !started ? (
            <div className="alert" role="alert" data-testid="research-error">
              <div>
                <b>That did not go through.</b>
                <p>{error}</p>
              </div>
            </div>
          ) : null}
          <div className={started ? "samples compact" : "samples"} role="group" aria-label="Sample questions">
            {demos.map((demo) => (
              <button
                key={demo.id}
                type="button"
                className="sample-card"
                data-testid={`demo-${demo.id}`}
                disabled={running}
                onClick={() => void convene(demo.question, demo.id)}
              >
                <span className="kicker">{KICKER[demo.id] ?? "Sample"}</span>
                <strong>{demo.question}</strong>
                <span>{demo.blurb}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="council" aria-label="The council">
          {started ? (
            <div className="nowbar" role="status">
              <span className={running ? "pulse-dot" : "pulse-dot still"} aria-hidden="true" />
              <b>{running ? nowLine : "Brief is in"}</b>
              {running ? <span className="now-time">{elapsed}s</span> : null}
            </div>
          ) : null}
          {started ? (
            <ol className="phases" aria-label="Council phases">
              {PHASES.map((item, index) => {
                const state = phaseAt > index ? "done" : phaseAt === index && running ? "working" : "idle";
                return (
                  <li key={item.id} className={state}>
                    <span className="step-no">{state === "done" ? "✓" : index + 1}</span>
                    {item.label}
                  </li>
                );
              })}
            </ol>
          ) : null}
          {started ? <BeamLayer phaseAt={phaseAt} running={running} /> : null}
          <ol className="seats">
            {COUNCIL.map((agent, index) => {
              const spoken = seats[agent.id];
              const state = spoken === "speaking" || (working.has(agent.id) && spoken !== "done") ? "working" : spoken === "done" ? "done" : "idle";
              const task = state === "working" ? DOING[agent.id] : state === "done" ? "Done" : started ? "Waiting" : IDLE[agent.id];
              return (
                <li key={agent.id} className={`seat ${state}`} style={{ ["--c" as string]: agent.color }} data-testid={`seat-${agent.id}`} tabIndex={0}>
                  <span className="tip">
                    <b>{agent.hindi}</b>
                    <span>{agent.role}</span>
                    <em>{task}</em>
                  </span>
                  <span className="seat-no">{index + 1}</span>
                  <span className="seat-dot" aria-hidden="true">
                    {state === "done" ? "✓" : ""}
                  </span>
                  <div>
                    <b>{agent.hindi}</b>
                    <span className="seat-name">{agent.name}</span>
                    <p>{task}</p>
                    <span className="seat-marks">
                      {[...new Set(notes.filter((note) => note.seat === agent.id && (note.state === "used" || note.state === "loaded")).map((note) => note.sponsor))].map((sponsor) => (
                        <span key={sponsor} className="seat-badge" data-testid={`badge-${agent.id}-${sponsor}`}>
                          {sponsorMark(sponsor)}
                        </span>
                      ))}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>

        <div ref={resultRef}>
        <SponsorStrip trail={trail} />
        {started ? (
          <div className="result">
            {error ? (
              <div className="alert" role="alert">
                <div>
                  <b>That did not go through.</b>
                  <p>{error}</p>
                </div>
                <button type="button" onClick={() => void convene(lastQuestion.current)}>
                  Try again
                </button>
              </div>
            ) : null}
            <div className="grid">
              <section className="thread-col" aria-label="Council transcript">
                <div className="col-head">
                  <h2>The sabha</h2>
                  <button type="button" className="link only-mobile" onClick={() => setShowThread((value) => !value)}>
                    {showThread ? "Hide" : "Show"}
                  </button>
                </div>
                {showThread ? (
                  <div className="thread" ref={threadRef}>
                    {feed.length === 0 && running ? <p className="muted">Mukhiya is reading the question. Scouts are already fetching.</p> : null}
                    {feed.map((item) =>
                      item.kind === "message" ? (
                        <Bubble key={item.key} message={item.message} />
                      ) : (
                        <SponsorTick key={item.key} note={item.note} />
                      ),
                    )}
                  </div>
                ) : null}
              </section>

              <aside className="brief" data-testid="brief-panel" aria-live="polite">
                <div className="col-head">
                  <h2>The brief</h2>
                  {brief ? (
                    <span className="chip">
                      {counts.verified} of {brief.citations.length} quotes verified
                    </span>
                  ) : null}
                </div>
                {!brief ? (
                  <div className="skeleton" aria-hidden={!running}>
                    <p className="muted">{running ? "Lekhaka writes last, after Pramanika rules on Sangshayi." : "No brief for this run."}</p>
                    {running ? (
                      <>
                        <i />
                        <i />
                        <i className="short" />
                      </>
                    ) : null}
                  </div>
                ) : (
                  <>
                    <h3 className="q">{brief.question}</h3>
                    {stance ? (
                      <div className={cautious ? "stance warn arrive" : "stance arrive"} data-testid="stance">
                        <span className="kicker">Decision</span>
                        <p>
                          <RichText text={stance} findings={findings} />
                        </p>
                      </div>
                    ) : null}
                    <Meter
                      value={brief.confidence}
                      reason={
                        cautious || brief.confidence < 45
                          ? "The quotes can match and still miss the decision."
                          : brief.confidence < 75
                            ? "Matched quotes, with gaps the council would not close."
                            : "Strong matches. One packet still cannot make it 100."
                      }
                    />
                    {extra ? (
                      <p className="answer arrive">
                        <RichText text={extra} findings={findings} />
                      </p>
                    ) : null}
                    <h4>Findings</h4>
                    {findings.length ? (
                      <ul className="findings">
                        {findings.map((finding) => (
                          <FindingCard key={finding.id} finding={finding} />
                        ))}
                      </ul>
                    ) : (
                      <p className="muted">No finding survived the quote check.</p>
                    )}
                    <h4>Where they disagreed</h4>
                    {disagreements.length ? (
                      <ul className="clashes">
                        {disagreements.map((item, index) => (
                          <Clash key={`${item.claimId}-${index}`} item={item} />
                        ))}
                      </ul>
                    ) : (
                      <p className="muted">No flag was raised on this packet.</p>
                    )}
                    <h4>Still open</h4>
                    <ul className="open">
                      {brief.openQuestions.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    <div className="tallies">
                      <span className="badge verified">✓ {counts.verified} verified</span>
                      <span className="badge partial">~ {counts.partial} partial</span>
                      <span className="badge rejected">× {counts.rejected} rejected</span>
                    </div>
                    <h4>Quote check</h4>
                    {brief.citations.length ? (
                      <ul className="quotes">
                        {brief.citations.map((citation) => (
                          <Quote key={citation.id} citation={citation} />
                        ))}
                      </ul>
                    ) : (
                      <p className="muted">No sources came back for this wording. Try a sample question.</p>
                    )}
                    <div className="export">
                      <button type="button" data-testid="export-md" onClick={() => void download("md")} disabled={Boolean(exporting)}>
                        {exporting === "md" ? "Preparing" : "Download Markdown"}
                      </button>
                      <button type="button" className="ghost" data-testid="export-pdf" onClick={() => void download("pdf")} disabled={Boolean(exporting)}>
                        {exporting === "pdf" ? "Preparing" : "Download PDF"}
                      </button>
                    </div>
                    {exportError ? (
                      <p className="inline-error" role="alert">
                        {exportError}
                      </p>
                    ) : null}
                  </>
                )}
              </aside>
            </div>
          </div>
        ) : (
          <section className="timeline" aria-label="How it works">
            <h2>How the chamber works</h2>
            <ol>
              <li>
                <b>Split</b>
                <p>Mukhiya turns the question into the lines a decision would need.</p>
              </li>
              <li>
                <b>Fetch</b>
                <p>Khabari and Pathaka pull pages and papers. Real URLs only.</p>
              </li>
              <li>
                <b>Argue</b>
                <p>Sangshayi flags weak claims. Pramanika rules on each flag in public.</p>
              </li>
              <li>
                <b>Check</b>
                <p>A quote survives only when the code finds it in the fetched page.</p>
              </li>
              <li>
                <b>Decide</b>
                <p>Lekhaka writes the decision, the findings, and what is still open.</p>
              </li>
            </ol>
          </section>
        )}
        </div>
      </main>
      <footer className="foot">
        <span>ShodhSabha. A brief you can decide from.</span>
        <a href="https://github.com/amantebriwal4321/shodhsabha" target="_blank" rel="noreferrer">
          Source on GitHub
        </a>
      </footer>
    </div>
  );
}
