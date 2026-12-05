import { alignExcerpt, clip, collapse, decodeEntities, normalize, overlapRatio, questionTokens, searchTerms } from "./text";
import type { SourceDoc, SourceKind } from "./types";

const UA = "ShodhSabha/0.1 (research council demo; +https://github.com)";

type GatherNotes = { notes: string[] };

async function fetchText(url: string, timeoutMs = 8000): Promise<string> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        headers: {
          "User-Agent": UA,
          Accept: "application/json, application/atom+xml, text/html, */*",
        },
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
      if (response.ok) return response.text();
      lastError = new Error(`${response.status} from ${new URL(url).host}`);
      // 4xx other than rate limits will not get better on a retry.
      if (response.status < 500 && response.status !== 429) break;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw lastError instanceof Error ? lastError : new Error("request failed");
}

/**
 * Pick the one or two contiguous sentences that share the most words with the
 * question. The result is a verbatim slice of the text, so the quote check can
 * find it again in the fetched page.
 */
function splitSentences(clean: string): string[] {
  const masked = clean.replace(/\b(?:e\.g|i\.e|Mr|Mrs|Ms|Dr|vs|St|Fig|No|Jr|Sr|Prof|al)\./gi, (match) => `${match.slice(0, -1)}\u0001`);
  const parts = masked.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) ?? [clean];
  return parts.map((item) => item.replace(/\u0001/g, ".").trim()).filter(Boolean);
}

export function bestExcerpt(question: string, text: string, max = 380): string {
  const clean = collapse(text);
  const pick = (value: string) => {
    const aligned = alignExcerpt(value);
    return clean.includes(aligned) && aligned.length >= 24 ? aligned : value;
  };
  if (clean.length <= max) return pick(clean);
  const sentences = splitSentences(clean);
  let best = { score: -1, text: clip(clean, max) };
  for (let i = 0; i < sentences.length; i++) {
    for (const span of [1, 2]) {
      const windowText = sentences.slice(i, i + span).join(" ");
      if (windowText.length > max || windowText.length < 40) continue;
      const score = overlapRatio(question, windowText) - (i === 0 ? 0 : 0.001 * i);
      if (score > best.score) best = { score, text: windowText };
    }
  }
  return pick(best.text);
}

function tag(block: string, name: string): string {
  const match = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return match ? collapse(decodeEntities(match[1])) : "";
}

export function parseArxiv(xml: string, question = ""): SourceDoc[] {
  const entries = xml.split("<entry>").slice(1);
  const docs: SourceDoc[] = [];
  entries.forEach((entry, index) => {
    const title = tag(entry, "title");
    const summary = tag(entry, "summary");
    const id = tag(entry, "id");
    const published = tag(entry, "published").slice(0, 4);
    if (!title || !id) return;
    docs.push({
      id: `ax${index + 1}`,
      kind: "arxiv",
      title,
      url: id,
      excerpt: bestExcerpt(question, summary, 420),
      text: summary,
      year: published || undefined,
    });
  });
  return docs;
}

export async function searchArxiv(question: string): Promise<SourceDoc[]> {
  const terms = searchTerms(question).split(" ").filter(Boolean).slice(0, 4);
  const query = terms.map((term) => `all:${encodeURIComponent(term)}`).join("+AND+");
  const url =
    `https://export.arxiv.org/api/query?search_query=${query}` +
    `&start=0&max_results=3&sortBy=relevance`;
  let xml = await fetchText(url, 10000);
  if (/rate exceeded/i.test(xml)) {
    await new Promise((resolve) => setTimeout(resolve, 800));
    xml = await fetchText(url, 10000);
  }
  if (/rate exceeded/i.test(xml)) throw new Error("arXiv rate limit");
  return parseArxiv(xml, question);
}

function reconstructAbstract(index: Record<string, number[]> | undefined): string {
  if (!index) return "";
  const pairs: [number, string][] = [];
  for (const [word, positions] of Object.entries(index)) {
    for (const position of positions) pairs.push([position, word]);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs.map((pair) => pair[1]).join(" ");
}

export async function searchOpenAlex(question: string): Promise<SourceDoc[]> {
  const terms = encodeURIComponent(searchTerms(question));
  const key = process.env.OPENALEX_API_KEY
    ? `&api_key=${encodeURIComponent(process.env.OPENALEX_API_KEY)}`
    : "";
  const url =
    `https://api.openalex.org/works?search=${terms}&per-page=5` +
    `&select=id,display_name,publication_year,doi,abstract_inverted_index` +
    `&mailto=shodhsabha-demo@example.com${key}`;
  const payload = JSON.parse(await fetchText(url)) as {
    results?: {
      id?: string;
      display_name?: string;
      publication_year?: number;
      doi?: string | null;
      abstract_inverted_index?: Record<string, number[]>;
    }[];
  };
  const docs: SourceDoc[] = [];
  (payload.results ?? []).forEach((work, index) => {
    const title = collapse(work.display_name ?? "");
    const abstract = reconstructAbstract(work.abstract_inverted_index);
    const url = work.doi || work.id || "";
    if (!title || !url) return;
    docs.push({
      id: `oa${index + 1}`,
      kind: "openalex",
      title,
      url,
      excerpt: bestExcerpt(question, abstract || title, 420),
      text: abstract || title,
      year: work.publication_year ? String(work.publication_year) : undefined,
    });
  });
  return docs;
}

export function wikiQueries(question: string): string[] {
  const terms = searchTerms(question);
  const termList = terms.split(" ").filter(Boolean);
  const nameStop = new Set(["What", "How", "Why", "When", "Where", "Which", "Who", "Whose", "Is", "Are", "Can", "Does", "Did", "Do", "Should", "Would", "Will", "The", "This", "That"]);
  const names = (question.match(/\b[A-Z][a-z]{3,}\b/g) ?? []).filter((name) => !nameStop.has(name));
  const acronyms = question.match(/\b[A-Z]{2,}\b/g) ?? [];
  const context = termList.filter((term) => !acronyms.some((item) => item.toLowerCase() === term));
  const queries = [terms, question];
  for (const acronym of acronyms) {
    // Keep the bare acronym so every common sense is a candidate, then
    // add the other question words so the right sense can rise.
    queries.push(acronym);
    if (context.length) queries.push(`${acronym} ${context.slice(0, 4).join(" ")}`);
  }
  if (names.length) queries.push(names.join(" "));
  return [...new Set(queries.map((query) => collapse(query)).filter((query) => query.length > 2))].slice(0, 4);
}

function wikiRank(question: string, title: string, text: string): number {
  const acronyms = question.match(/\b[A-Z]{2,}\b/g) ?? [];
  const context = questionTokens(question).filter((term) => !acronyms.some((item) => item.toLowerCase() === term));
  let score = overlapRatio(question, `${title} ${text.slice(0, 1800)}`);
  if (acronyms.length && context.length) {
    const hay = normalize(`${title} ${text}`);
    const hits = context.filter((term) => hay.includes(term)).length;
    if (hits > 0) score += 0.25 * (hits / context.length);
  }
  if (/\(disambiguation\)$/i.test(title) || /^[A-Z]{2,5}$/.test(title)) score *= 0.15;
  return score;
}

export async function searchWikipedia(question: string): Promise<SourceDoc[]> {
  const titles: string[] = [];
  const found = await Promise.all(
    wikiQueries(question).map(async (query) => {
      try {
        const searchUrl =
          "https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=3&srsearch=" +
          encodeURIComponent(query);
        const search = JSON.parse(await fetchText(searchUrl)) as {
          query?: { search?: { title: string }[] };
        };
        return (search.query?.search ?? []).map((hit) => hit.title);
      } catch {
        return [];
      }
    }),
  );
  for (const list of found) for (const title of list) if (!titles.includes(title)) titles.push(title);
  if (titles.length === 0) throw new Error("Wikipedia search returned nothing");
  const pages = await Promise.all(
    titles.slice(0, 4).map(async (title) => {
      try {
        const url =
          "https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=6000&redirects=1&format=json&titles=" +
          encodeURIComponent(title);
        const payload = JSON.parse(await fetchText(url)) as {
          query?: { pages?: Record<string, { title?: string; extract?: string }> };
        };
        const page = Object.values(payload.query?.pages ?? {})[0];
        const text = collapse(page?.extract ?? "");
        if (!text) return null;
        const pageTitle = page?.title || title;
        const excerpt = bestExcerpt(question, text, 420);
        return {
          id: "wk",
          kind: "wikipedia" as const,
          title: pageTitle,
          url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(pageTitle.replace(/ /g, "_")),
          excerpt,
          text,
          rank: wikiRank(question, pageTitle, text),
        };
      } catch {
        return null;
      }
    }),
  );
  return pages
    .filter((doc): doc is NonNullable<typeof doc> => doc !== null)
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 4)
    .map(({ rank, ...doc }, index) => ({ ...doc, id: `wk${index + 1}` }));
}

export async function searchEuropePmc(question: string): Promise<SourceDoc[]> {
  const url =
    "https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&pageSize=4&query=" +
    encodeURIComponent(searchTerms(question));
  const payload = JSON.parse(await fetchText(url, 9000)) as {
    resultList?: {
      result?: { title?: string; abstractText?: string; doi?: string; pubYear?: string; id?: string; source?: string }[];
    };
  };
  const docs: SourceDoc[] = [];
  for (const [index, item] of (payload.resultList?.result ?? []).entries()) {
    const text = collapse(decodeEntities(item.abstractText ?? ""));
    const title = collapse(decodeEntities(item.title ?? ""));
    const link = item.doi
      ? `https://doi.org/${item.doi}`
      : item.id && item.source
        ? `https://europepmc.org/article/${item.source}/${item.id}`
        : "";
    if (!title || !text || !link) continue;
    docs.push({
      id: `ep${index + 1}`,
      kind: "europepmc",
      title,
      url: link,
      excerpt: bestExcerpt(question, text, 420),
      text,
      year: item.pubYear,
    });
  }
  return docs;
}

export async function searchCrossref(question: string): Promise<SourceDoc[]> {
  const url =
    "https://api.crossref.org/works?rows=6&select=title,DOI,abstract,issued&mailto=shodhsabha-demo@example.com&query.bibliographic=" +
    encodeURIComponent(searchTerms(question));
  const payload = JSON.parse(await fetchText(url, 9000)) as {
    message?: {
      items?: { title?: string[]; DOI?: string; abstract?: string; issued?: { "date-parts"?: number[][] } }[];
    };
  };
  const docs: SourceDoc[] = [];
  for (const [index, item] of (payload.message?.items ?? []).entries()) {
    const text = collapse(decodeEntities(item.abstract ?? ""));
    const title = collapse(decodeEntities(item.title?.[0] ?? ""));
    if (!title || !text || !item.DOI) continue;
    const year = item.issued?.["date-parts"]?.[0]?.[0];
    docs.push({
      id: `cr${index + 1}`,
      kind: "crossref",
      title,
      url: `https://doi.org/${item.DOI}`,
      excerpt: bestExcerpt(question, text, 420),
      text,
      year: year ? String(year) : undefined,
    });
  }
  return docs;
}

function decodeDuckLink(href: string): string {
  try {
    const absolute = href.startsWith("//") ? `https:${href}` : href;
    const url = new URL(absolute, "https://duckduckgo.com");
    const uddg = url.searchParams.get("uddg");
    if (uddg) return uddg;
    if (url.hostname.endsWith("duckduckgo.com")) return "";
    return url.toString();
  } catch {
    return "";
  }
}

export function parseDuckDuckGo(html: string): SourceDoc[] {
  const docs: SourceDoc[] = [];
  const linkRe = /<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  const seen = new Set<string>();
  while ((match = linkRe.exec(html))) {
    const href = decodeDuckLink(decodeEntities(match[1]));
    const title = collapse(decodeEntities(match[2]));
    if (!href || !title || title.length < 8) continue;
    if (seen.has(href)) continue;
    if (/duckduckgo\.com|google\./i.test(href)) continue;
    seen.add(href);
    const after = html.slice(match.index, match.index + 900);
    const snippetMatch = after.match(/<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i);
    const snippet = snippetMatch ? collapse(decodeEntities(snippetMatch[1])) : title;
    docs.push({
      id: `web${docs.length + 1}`,
      kind: "web",
      title,
      url: href,
      excerpt: clip(alignExcerpt(snippet), 320),
      text: snippet,
    });
    if (docs.length >= 3) break;
  }
  return docs;
}

export async function searchWeb(question: string): Promise<SourceDoc[]> {
  const query = encodeURIComponent(searchTerms(question) || question);
  const url = `https://lite.duckduckgo.com/lite/?q=${query}`;
  const html = await fetchText(url, 8000);
  const docs = parseDuckDuckGo(html);
  if (docs.length > 0) return docs;
  const retry = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; ShodhSabha/0.1)",
      Accept: "text/html",
    },
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  if (!retry.ok) return [];
  return parseDuckDuckGo(await retry.text());
}

async function settle<T>(label: string, task: Promise<T[]>, bag: GatherNotes): Promise<T[]> {
  try {
    return await task;
  } catch (error) {
    // The detail stays in the server log. People see one plain line.
    console.warn(`[sources] ${label} failed:`, error instanceof Error ? error.message : error);
    bag.notes.push(`${label} did not respond in time.`);
    return [];
  }
}

export async function gatherSources(question: string): Promise<{
  web: SourceDoc[];
  papers: SourceDoc[];
  notes: string[];
}> {
  const bag: GatherNotes = { notes: [] };
  const [wiki, web, arxiv, openalex] = await Promise.all([
    settle("Wikipedia", searchWikipedia(question), bag),
    settle("DuckDuckGo", searchWeb(question), bag),
    settle("arXiv", searchArxiv(question), bag),
    settle("OpenAlex", searchOpenAlex(question), bag),
  ]);
  let paperRaw = dedupe([...arxiv, ...openalex]);
  // Fallback readers, only if the first two came back thin.
  if (onTopic(question, paperRaw, 0.34).length < 2) {
    const [pmc, crossref] = await Promise.all([
      settle("Europe PMC", searchEuropePmc(question), bag),
      settle("Crossref", searchCrossref(question), bag),
    ]);
    paperRaw = dedupe([...paperRaw, ...pmc, ...crossref]);
  }
  const webRaw = dedupe([...wiki, ...web]);
  const webDocs = onTopic(question, webRaw, 0.34).slice(0, 4);
  const papers = onTopic(question, paperRaw, 0.34).slice(0, 4);
  // Only mention source trouble when it actually left a gap.
  const notes: string[] = [];
  if (webDocs.length === 0) notes.push(webRaw.length ? "Web Scout dropped pages that did not share the question's words." : "Web Scout found no pages for this wording.");
  else if (webDocs.length < 2 && bag.notes.length) notes.push("A search source did not respond, so the web packet is thin.");
  if (papers.length === 0) notes.push(paperRaw.length ? "Paper Scout dropped hits that did not share the question's words." : "Paper Scout found no papers for this wording.");
  else if (papers.length < 2 && bag.notes.length) notes.push("A paper index did not respond, so the paper packet is thin.");
  return { web: retag(webDocs, "w"), papers: retag(papers, "p"), notes };
}

function mentionsAnchor(question: string, text: string): boolean {
  const anchors = question.match(/\b[A-Z]{3,}\b/g) ?? [];
  if (anchors.length === 0) return true;
  const hay = text.toLowerCase();
  return anchors.some((anchor) => hay.includes(anchor.toLowerCase()));
}

function onTopic(question: string, docs: SourceDoc[], minimum: number): SourceDoc[] {
  return docs.filter((doc) => {
    const blob = `${doc.title} ${doc.excerpt}`;
    return overlapRatio(question, blob) >= minimum && mentionsAnchor(question, blob);
  });
}

function dedupe(docs: SourceDoc[]): SourceDoc[] {
  const seen = new Set<string>();
  return docs.filter((doc) => {
    const key = collapse(doc.title).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function retag(docs: SourceDoc[], prefix: string): SourceDoc[] {
  return docs.map((doc, index) => ({ ...doc, id: `${prefix}${index + 1}` }));
}

export function kindLabel(kind: SourceKind): string {
  if (kind === "arxiv") return "arXiv";
  if (kind === "openalex") return "OpenAlex";
  if (kind === "wikipedia") return "Wikipedia";
  if (kind === "europepmc") return "Europe PMC";
  if (kind === "crossref") return "Crossref";
  return "web";
}
