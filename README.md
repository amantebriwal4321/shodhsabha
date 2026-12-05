# ShodhSabha

A research council. You ask one question, six agents split the work and argue in the open, and a scribe writes a short brief where every quote has been matched against the page it came from.

Live: https://shodhsabha.vercel.app

Built for Homingo Hack Days, Agents track. Problem statement: a research agent that reads sources, compares them and writes a short, cited brief.

## What it does

1. You type a question, or pick one of the three sample decisions.
2. Mukhiya (planner) splits it into what an answer would need.
3. Khabari (web scout) and Pathaka (paper scout) fetch real pages and papers in parallel.
4. Sangshayi (skeptic) challenges claims that do not answer the question.
5. Pramanika (fact-checker) is plain code. Pramanika rules on each flag in public. A quote survives only if it is a substring of the fetched text.
6. Lekhaka (scribe) writes a decision: a stance, findings with evidence strength, the disagreements, a confidence score, and open questions.

Export is Markdown or PDF.

## The six agents

- **Mukhiya, Planner**: Plans the search, assigns scouts; LLM
- **Khabari, Web Scout**: Web pages and encyclopedia; Wikipedia API, DuckDuckGo
- **Pathaka, Paper Scout**: Papers and abstracts; arXiv, OpenAlex, Europe PMC, Crossref
- **Sangshayi, Skeptic**: Flags weak or off topic claims; LLM plus local rules
- **Pramanika, Fact-checker**: Verifies each quote; Code, no model
- **Lekhaka, Scribe**: Writes the answer from verified claims; LLM, with an extractive fallback

Agents talk through typed messages (`task`, `finding`, `challenge`, `verdict`, `brief`) with `messageId`, `contextId`, `taskId`, `from` and `to`. The sabha thread in the UI is that stream.

## Architecture

```mermaid
flowchart TD
  user[Question] --> guard[Validate, rate limit]
  guard --> cache{Warm cache}
  cache -->|hit| replay[Replay the council]
  cache -->|miss| api[POST /api/sabha, SSE]
  api --> plan[Mukhiya plans]
  api --> gather[Scouts fetch in parallel]
  gather --> wiki[Wikipedia]
  gather --> ddg[DuckDuckGo]
  gather --> arxiv[arXiv]
  gather --> oa[OpenAlex]
  gather -. thin packet .-> fb[Europe PMC and Crossref]
  wiki --> skeptic[Sangshayi challenges claims]
  arxiv --> skeptic
  skeptic --> checker[Pramanika rules in code]
  checker --> reply[Sangshayi accepts or yields]
  reply --> scribe[Lekhaka writes the decision]
  llm[Groq, then Gemini if Groq fails] --> skeptic
  llm --> scribe
  scribe --> brief[Stance, findings, disagreements, score]
  brief --> store[Cache for 30 minutes]
  brief --> export[Markdown and PDF]
```

Stack: Next.js 15, React 19, Groq for the skeptic and the scribe, Gemini if Groq fails, pdf-lib for the PDF. The browser reads a server sent event stream, with a heartbeat, so each agent's message shows up as it happens. A repeated question replays from memory in a couple of seconds. The quote check never goes through a model.

## Safety

The brief is built so a model cannot talk its way past the sources.

- **Code verified quotes.** Every excerpt is checked as a substring of the fetched text. Rejected quotes are shown with a red badge and kept out of the answer.
- **No invented numbers.** Numbers in model prose must appear in the fetched packet or the figure is dropped and the score is cut.
- **Source limits.** At most 4 web and 4 paper sources per run, excerpts capped near 400 characters, question capped at 500 characters.
- **Timeouts.** Each source call times out in about 8 seconds, with one short retry. Each model call times out in about 11 seconds. The run keeps a budget under the 60 second function limit. If the clock runs out, the scribe still ships the extractive decision.
- **Fallbacks.** If a model call fails, that seat uses code written text. If the preferred model errors, the next configured provider answers that seat (Groq, then Gemini). If arXiv and OpenAlex are thin, Europe PMC and Crossref are tried. If a sample question comes back with no pages, the recorded run plays instead of a blank brief.
- **Cache and limits.** A finished brief is kept in memory for 30 minutes, so the same question on that instance comes back fast. Each network can ask 12 times a minute, and 4 councils can run at once.
- **Model failover.** The Groq model id is configurable, with a list of known live models as backup, so a retired model does not break the app. A Groq failure falls through to Gemini when that key is set.
- **No hidden side effects.** The agent only reads public pages. It sends no email, posts nothing and spends nothing.

## How quality is measured

Confidence is the share of quotes that matched the fetched text and still answer the question, weighted by status (verified 1, partial 0.45, rejected 0). A quote the skeptic showed does not answer the question is left out of that share, even when the quote check verified it. The score is then reduced when fewer than two quotes are verified, when the sources barely overlap the question's words, or when the model mentioned figures that are not in the packet. It is capped at 90. It is not a probability that the answer is right. It is a measure of how much of the brief you can trace back to a page that bears on the question.

`npm test` covers the quote check, the excerpt selection, the parsers and the brief renderer.

## Run it

```bash
git clone https://github.com/amantebriwal4321/shodhsabha.git
cd shodhsabha
npm install
cp .env.example .env.local   # add GROQ_API_KEY, or leave it empty
npm run dev
```

Open http://localhost:3000.

```bash
npm test
npm run build
```

## Environment

All optional. With no key the app replays three recorded runs and gathers sources live for anything else, then writes an extractive brief.

- **`GROQ_API_KEY`**: Reasoning seats. Free tier works.
- **`GROQ_MODEL`**: Defaults to `openai/gpt-oss-120b`, then `openai/gpt-oss-20b`.
- **`OPENAI_API_KEY`, `GEMINI_API_KEY`**: Other brains, if you prefer them.
- **`LYZR_API_KEY`, `LYZR_AGENT_ID`**: Optional Lyzr brain. The sponsor strip shows Off until both are set, then Used when a live seat answers through Lyzr.
- **`OPENALEX_API_KEY`**: Optional. Raises the OpenAlex budget.

The sponsor strip names each sponsor's seat and stage. Finch's citation skill is pasted into Sangshayi and Lekhaka on a live model call, and `/api/finch/health` answers with no key. BAND, Agent37, and AdaL stay off until their key or CLI is present. See `docs/SPONSORS.md`.

## Layout

- `lib/council.ts` runs recorded, keyless and live sessions, including the challenge and the ruling.
- `lib/decision.ts` builds the stance, findings, evidence strength and disagreements.
- `lib/sources.ts` fetches and ranks sources, with fallbacks.
- `lib/verify.ts` is the fact checker and the confidence score.
- `lib/llm.ts` has the model adapters and provider failover.
- `lib/cache.ts` and `lib/guard.ts` keep repeats fast and cap traffic.
- `components/SabhaApp.tsx` is the UI.
- `data/demos` holds three recorded runs.
