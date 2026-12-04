import type { AgentId } from "./types";

export type AgentProfile = {
  id: AgentId;
  name: string;
  hindi: string;
  role: string;
  color: string;
};

export const COUNCIL: AgentProfile[] = [
  {
    id: "planner",
    name: "Planner",
    hindi: "Mukhiya",
    role: "Splits the question and assigns lines of inquiry.",
    color: "#C9842A",
  },
  {
    id: "web_scout",
    name: "Web Scout",
    hindi: "Khabari",
    role: "Reads Wikipedia and the open web.",
    color: "#2A9D8F",
  },
  {
    id: "paper_scout",
    name: "Paper Scout",
    hindi: "Pathaka",
    role: "Pulls arXiv and OpenAlex.",
    color: "#E8C47C",
  },
  {
    id: "skeptic",
    name: "Skeptic",
    hindi: "Sangshayi",
    role: "Challenges claims that do not answer the question.",
    color: "#C45C5C",
  },
  {
    id: "fact_checker",
    name: "Fact-checker",
    hindi: "Pramanika",
    role: "Checks that every quote is in the fetched text.",
    color: "#D4A15A",
  },
  {
    id: "scribe",
    name: "Scribe",
    hindi: "Lekhaka",
    role: "Writes the cited brief and the confidence score.",
    color: "#F4EFE6",
  },
];

export function agentById(id: AgentId): AgentProfile {
  const found = COUNCIL.find((agent) => agent.id === id);
  if (!found) {
    return {
      id,
      name: id,
      hindi: "",
      role: "",
      color: "#f3e6d4",
    };
  }
  return found;
}
