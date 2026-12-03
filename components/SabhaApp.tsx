"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { COUNCIL, agentById } from "@/lib/agents";
import type { A2AMessage, AgentId, Brief, Citation, SponsorNote } from "@/lib/types";

type DemoChip = { id: string; question: string; blurb: string };
type Health = {
  brain: string;
  sponsors: Record<string, boolean>;
  demos: DemoChip[];
};

type SeatState = "idle" | "speaking" | "done";
type Phase = "idle" | "running" | "done" | "failed";

const FALLBACK_DEMOS: DemoChip[] = [
  { id: "hallucination", question: "What does the latest evidence say about LLM hallucination fixes?", blurb: "Papers, then a skeptic" },
  { id: "cloud-kitchen", question: "Is it worth opening a cloud kitchen in Koramangala?", blurb: "A local bet, thin evidence" },
  { id: "upi", question: "How ready is UPI for small street vendors?", blurb: "Public rails, open questions" },
];

const DOING: Record<string, string> = {
  planner: "Splitting the question into lines of inquiry",
  web_scout: "Reading Wikipedia and the open web",
  paper_scout: "Searching arXiv, OpenAlex and journals",
  skeptic: "Challenging claims that do not answer it",
  fact_checker: "Matching every quote to the fetched text",
  scribe: "Writing the cited brief",
};

const IDLE: Record<string, string> = {
  planner: "Sets the plan",
  web_scout: "Brings back web pages",
  paper_scout: "Brings back papers",
  skeptic: "Pushes back",
  fact_checker: "Checks quotes in code",
  scribe: "Writes last",
};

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

const STATUS_COPY: Record<string, string> = {
  verified: "Verified",
  partial: "Partial",
  rejected: "Rejected",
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
        /* a half-written chunk is skipped, not shown */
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
    <span className="mono" style={{ width: size, height: size, background: `color-mix(in srgb, ${agent.color} 22%, transparent)`, borderColor: agent.color, color: agent.color }}>
      {agent.hindi.slice(0, 1) || "·"}
    </span>
  );
}

function friendly(message: string): string {
  if (/timed? ?out|abort|504|gateway/i.test(message)) return "The council ran out of time on that one. Try a shorter or more specific question.";
  if (/characters|ask a question/i.test(message)) return "Ask a question, up to 500 characters.";
  if (/429|rate/i.test(message)) return "Too many questions at once. Give it a minute and try again.";
  return "The council hit a snag and could not finish. Try again, or pick one of the samples.";
}

function Meter({ value }: { value: number }) {
  const band = value >= 70 ? "Well supported" : value >= 45 ? "Partly supported" : "Thin evidence";
  const tone = value >= 70 ? "good" : value >= 45 ? "mid" : "low";
  return (
    <div className={`meter ${tone}`} role="img" aria-label={`Confidence ${value} out of 100, ${band}`}>
      <div className="meter-top">
        <strong data-testid="confidence">{value}</strong>
        <span className="meter-of">/ 100</span>
        <span className="meter-band">{band}</span>
      </div>
      <div className="meter-track">
        <i style={{ width: `${Math.max(3, value)}%` }} />
        <b style={{ left: "45%" }} />
        <b style={{ left: "70%" }} />
      </div>
      <p className="meter-note">Share of quotes that matched the fetched text, less a penalty for a thin packet.</p>
    </div>
  );
}

function Quote({ citation }: { citation: Citation }) {
  const icon = citation.status === "verified" ? "✓" : citation.status === "partial" ? "~" : "×";
  return (
    <li className={`quote ${citation.status}`}>
      <div className="quote-head">
        <span className={`badge ${citation.status}`}>
          <span aria-hidden="true">{icon}</span> {STATUS_COPY[citation.status]}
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
            : "Could not be matched to fetched text. It is kept out of the answer."}
      </p>
    </li>
  );
}

function Bubble({ message }: { message: A2AMessage }) {
  const [open, setOpen] = useState(false);
  const from = agentById(message.from);
  const to = agentById(message.to);
  const long = message.text.length > 340;
  return (
    <article className="bubble" data-testid={`msg-${message.kind}`}>
      <Monogram id={message.from} size={30} />
      <div className="bubble-body">
        <header>
          <b style={{ color: from.color }}>{from.hindi || from.name}</b>
          <span className="arrow">to</span>
          <span>{message.to === "user" ? "you" : to.hindi || to.name}</span>
          <em className="kind">{KIND_LABEL[message.kind] ?? message.kind}</em>
        </header>
        <p className={long && !open ? "clamped" : ""}>{message.text}</p>
        {long ? (
          <button type="button" className="link" onClick={() => setOpen((v) => !v)}>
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
  const [messages, setMessages] = useState<A2AMessage[]>([]);
  const [seats, setSeats] = useState<Record<string, SeatState>>({});
  const [brief, setBrief] = useState<Brief | null>(null);
  const [mode, setMode] = useState("");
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
  const demos = health?.demos?.length ? health.demos : FALLBACK_DEMOS;
  const running = phase === "running";

  useEffect(() => {
    fetch("/api/health")
      .then((response) => response.json())
      .then((payload: Health) => setHealth(payload))
      .catch(() => setHealth(null));
    const saved = window.localStorage.getItem("sabha-theme");
    const initial = saved === "light" || saved === "dark" ? saved : window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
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

  const flip = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    window.localStorage.setItem("sabha-theme", next);
  };

  // Which seat is working right now. The order is fixed by the council.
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
      lastQuestion.current = trimmed;
      setQuestion(trimmed);
      setPhase("running");
      setMessages([]);
      setBrief(null);
      setNotes([]);
      setError("");
      setExportError("");
      setMode("");
      setSeats({});
      const controller = new AbortController();
      abortRef.current = controller;
      const watchdog = window.setTimeout(() => controller.abort(), 85000);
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
          if (event === "meta") setMode(String(data.mode ?? ""));
          else if (event === "status") {
            const agent = String(data.agent ?? "");
            const state = data.state === "speaking" || data.state === "done" ? data.state : "idle";
            setSeats((current) => ({ ...current, [agent]: state }));
          } else if (event === "message") setMessages((current) => [...current, data.message as A2AMessage]);
          else if (event === "brief") {
            gotBrief = true;
            setBrief(data.brief as Brief);
          } else if (event === "sponsor") setNotes((current) => [...current, data.note as SponsorNote]);
          else if (event === "error") {
            serverError = true;
            setError(friendly(String(data.message ?? "")));
          }
        });
        if (!gotBrief && !serverError) setError("The council was cut short before the scribe finished. Try again.");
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
    const c = { verified: 0, partial: 0, rejected: 0 };
    for (const item of brief?.citations ?? []) c[item.status] += 1;
    return c;
  }, [brief]);

  const started = phase !== "idle";
  const usedNotes = notes.filter((note) => note.state === "used");
  const modeLabel = mode === "demo" ? "Recorded run" : mode === "keyless" ? "Keyless gather" : mode === "live" ? "Live council" : "";

  return (
    <div className="page">
      <header className="top">
        <a className="brand" href="/" aria-label="ShodhSabha home">
          <Mark />
          <span className="wordmark">ShodhSabha</span>
          <span className="deva" lang="hi">शोध सभा</span>
        </a>
        <div className="top-right">
          {modeLabel ? <span className="pill live" data-testid="mode-badge">{modeLabel}</span> : <span className="pill" data-testid="mode-badge">{health ? "Ready" : "Waking up"}</span>}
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
              <p className="eyebrow">Six agents. One question. Receipts attached.</p>
              <h1>
                Research you can <em>check</em>, not just read.
              </h1>
              <p className="lede">
                Ask anything. A council of six agents splits the work, argues in the open, and a scribe writes a short brief. Every quote is matched against the page it came from, in plain code, before it is allowed in.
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
            <label htmlFor="q" className="sr">Your question</label>
            <input
              id="q"
              data-testid="question-input"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Is it worth opening a cloud kitchen in Koramangala?"
              maxLength={500}
              autoComplete="off"
              disabled={running}
            />
            <button type="submit" data-testid="start-button" disabled={running || !question.trim()}>
              {running ? "Council in session" : "Convene the sabha"}
            </button>
          </form>
          <div className="samples" role="group" aria-label="Sample questions">
            <span>Try</span>
            {demos.map((demo) => (
              <button key={demo.id} type="button" className="sample" data-testid={`demo-${demo.id}`} disabled={running} onClick={() => void convene(demo.question, demo.id)}>
                {demo.question}
              </button>
            ))}
          </div>
        </section>

        <section className="council" aria-label="The council">
          <ol className="seats">
            {COUNCIL.map((agent, index) => {
              const state = seats[agent.id] === "done" ? "done" : working.has(agent.id) ? "working" : "idle";
              return (
                <li key={agent.id} className={`seat ${state}`} style={{ ["--c" as string]: agent.color }} data-testid={`seat-${agent.id}`}>
                  <span className="seat-no">{index + 1}</span>
                  <span className="seat-dot" aria-hidden="true">{state === "done" ? "✓" : ""}</span>
                  <div>
                    <b>{agent.hindi}</b>
                    <span className="seat-name">{agent.name}</span>
                    <p>{state === "working" ? DOING[agent.id] : state === "done" ? "Done" : started ? "Waiting" : IDLE[agent.id]}</p>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>

        {started ? (
          <div className="result" ref={resultRef}>
            {running ? <p className="progress-note" role="status">Council in session. {elapsed}s. Live runs usually take 15 to 40 seconds.</p> : null}
            {error ? (
              <div className="alert" role="alert">
                <div>
                  <b>That did not go through.</b>
                  <p>{error}</p>
                </div>
                <button type="button" onClick={() => void convene(lastQuestion.current)}>Try again</button>
              </div>
            ) : null}
            <div className="grid">
              <section className="thread-col" aria-label="Council transcript">
                <div className="col-head">
                  <h2>The sabha</h2>
                  <button type="button" className="link only-mobile" onClick={() => setShowThread((v) => !v)}>
                    {showThread ? "Hide" : "Show"}
                  </button>
                </div>
                {showThread ? (
                  <div className="thread">
                    {messages.length === 0 && running ? <p className="muted">Mukhiya is reading the question.</p> : null}
                    {messages.map((message) => (
                      <Bubble key={message.messageId} message={message} />
                    ))}
                  </div>
                ) : null}
              </section>

              <aside className="brief" data-testid="brief-panel" aria-live="polite">
                <div className="col-head">
                  <h2>The brief</h2>
                  {brief ? <span className="chip">{counts.verified} of {brief.citations.length} quotes verified</span> : null}
                </div>
                {!brief ? (
                  <div className="skeleton" aria-hidden={!running}>
                    <p className="muted">{running ? "Lekhaka writes last, once the quotes are checked." : "No brief for this run."}</p>
                    {running ? (
                      <>
                        <i /><i /><i className="short" />
                      </>
                    ) : null}
                  </div>
                ) : (
                  <>
                    <h3 className="q">{brief.question}</h3>
                    <Meter value={brief.confidence} />
                    <p className="answer">{brief.answer}</p>
                    <div className="tallies">
                      <span className="badge verified">✓ {counts.verified} verified</span>
                      <span className="badge partial">~ {counts.partial} partial</span>
                      <span className="badge rejected">× {counts.rejected} rejected</span>
                    </div>
                    <h4>Still open</h4>
                    <ul className="open">
                      {brief.openQuestions.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    <h4>Quote check</h4>
                    {brief.citations.length ? (
                      <ul className="quotes">
                        {brief.citations.map((citation) => (
                          <Quote key={citation.id} citation={citation} />
                        ))}
                      </ul>
                    ) : (
                      <p className="muted">No sources came back for this wording. Try a more specific question.</p>
                    )}
                    <div className="export">
                      <button type="button" data-testid="export-md" onClick={() => void download("md")} disabled={Boolean(exporting)}>
                        {exporting === "md" ? "Preparing" : "Download Markdown"}
                      </button>
                      <button type="button" className="ghost" data-testid="export-pdf" onClick={() => void download("pdf")} disabled={Boolean(exporting)}>
                        {exporting === "pdf" ? "Preparing" : "Download PDF"}
                      </button>
                    </div>
                    {exportError ? <p className="inline-error" role="alert">{exportError}</p> : null}
                    {usedNotes.map((note) => (
                      <p key={`${note.sponsor}-${note.detail}`} className="fine">
                        {note.sponsor}: {note.detail}
                      </p>
                    ))}
                  </>
                )}
              </aside>
            </div>
          </div>
        ) : (
          <section className="how" aria-label="How it works">
            <div>
              <b>1. Split</b>
              <p>Mukhiya turns your question into lines of inquiry.</p>
            </div>
            <div>
              <b>2. Fetch</b>
              <p>Khabari and Pathaka pull web pages and papers. Real URLs only.</p>
            </div>
            <div>
              <b>3. Doubt</b>
              <p>Sangshayi challenges anything that does not answer the question.</p>
            </div>
            <div>
              <b>4. Check</b>
              <p>Pramanika matches each quote to the fetched text. Code, not a model.</p>
            </div>
            <div>
              <b>5. Write</b>
              <p>Lekhaka writes the brief with a confidence score you can audit.</p>
            </div>
          </section>
        )}
      </main>
      <footer className="foot">
        <span>ShodhSabha. Research you can check, not just read.</span>
        <a href="https://github.com/amantebriwal4321/shodhsabha" target="_blank" rel="noreferrer">Source on GitHub</a>
      </footer>
    </div>
  );
}
