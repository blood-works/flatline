import { index } from "./library.ts";

type Query = {
  q: string;
  industry?: string;
  pattern?: string;
  level?: string;
  evidence?: string;
  limit?: number;
  offset?: number;
};

const lower = (s: string) => s.replace(/[A-Z]/g, c => c.toLowerCase());
const names = (field: "industry" | "pattern" | "evidence" | "level") =>
  [...new Set(index.map(row => row[field]))].sort();
export const industries = names("industry");
export const patterns = names("pattern");
export const evidence = names("evidence");
export const levels = ["System","Workflow","Machine","Contract","Design"].filter(level=>names("level").includes(level));
const stops = new Set("a an the to of when after before in on is for and or with how my".split(" "));

const documents = index.map(({ id, title, summary, keywords, industry, pattern, evidence, level }) => ({
  id, title: lower(title), summary: lower(summary), keywords: lower(keywords),
  industry: lower(industry), pattern: lower(pattern), evidence: lower(evidence), level: lower(level),
}));

// Keep field weights, tokenisation and original-index tie breaks aligned with
// apps/cli/catalogue.blood. Search covers failure scenarios, not just titles.
export function search({ q, industry = "", pattern = "", evidence = "", level = "", limit = 25, offset = 0 }: Query) {
  const query = lower(q.trim());
  const terms = query.split(/[-_. ]/).filter(s => s.length > 1 && !stops.has(s));
  const fields = {industry: lower(industry), pattern: lower(pattern), evidence: lower(evidence), level: lower(level)};
  const ranked: { rank: number; i: number }[] = [];
  documents.forEach((d, i) => {
    if ((fields.industry && d.industry !== fields.industry) ||
        (fields.level && d.level !== fields.level) ||
        (fields.pattern && d.pattern !== fields.pattern) ||
        (fields.evidence && d.evidence !== fields.evidence)) return;
    let rank = Number(d.id === query) * 1000 + Number(d.title === query) * 500;
    if (terms.length && d.evidence !== "design") rank += 6;
    if (terms.length && d.evidence === "specification") rank += 5;
    if (terms.length > 1 && query.includes(" ") && (" " + d.keywords + " ").includes(" " + query + " ")) rank += 10;
    if (query.includes("_") && d.keywords.includes(query)) rank += 24;
    if (terms.length && d.evidence !== "api contract" && d.evidence !== "pagination") rank += 16;
    for (const term of terms) {
      // A named catalogue family outranks incidental substrings such as "erp" in "interpret".
      if (d.id.startsWith(term + ".")) rank += 10;
      else if (d.title.includes(term)) rank += 8;
      else if (d.id.includes(term)) rank += 4;
      else if (d.summary.includes(term)) rank += 3;
      else if (d.industry.includes(term) || d.pattern.includes(term)) rank += 2;
      else if (d.keywords.includes(term)) rank += 1;
      else return;
    }
    ranked.push({rank, i});
  });
  ranked.sort((a,b) => b.rank - a.rank);
  const results = ranked.slice(offset, offset + limit).map(({ i }) => {
    const { id, title, industry, pattern, summary, evidence, level } = index[i];
    return { id, title, industry, pattern, summary, evidence, level };
  });
  return {total: ranked.length, offset, limit, results};
}
