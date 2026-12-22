/** What the HTML front page needs besides the body: the body itself is parsed from the same lines as the .md. */
export interface ReportFront {
  readonly runId: string;
  /** Long date of the night's start (UTC). */
  readonly date: string;
  /** The same date in UTC, shown in small print after `date`. */
  readonly dateSmall?: string;
  /** Month 1-12 of the run's start in IST; picks the seasonal theme. */
  readonly month?: number;
  readonly edition: string;
  readonly status: string;
  readonly model?: string;
  readonly headline: string;
  readonly subhead: string;
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Inline markup of the .md lines: **bold**, `code`, bare http(s) links. Escapes first, so no text can inject HTML. */
function inline(s: string): string {
  return esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/&lt;small&gt;([^<&]*)&lt;\/small&gt;/g, "<small>$1</small>")
    .replace(/\[([^\]]{1,300})\]\((https?:\/\/[^\s)<]{1,1000})\)|(https?:\/\/[^\s<)]{1,1000})/g, (m, text?: string, href?: string, bare?: string) =>
      text && href ? `<a href="${href}">${text}</a>` : bare && !bare.includes("<code>") ? `<a href="${bare}">${bare}</a>` : m);
}

const CSS = `
:root{--ink:#111;--paper:#faf7f0;--accent:#b3261e}
*{box-sizing:border-box}
body{margin:0;background:#ece7dc;color:var(--ink);font:17px/1.55 "Source Serif 4",Georgia,"Times New Roman",serif}
main{max-width:980px;margin:1.5rem auto;padding:1.5rem 2rem;background:var(--paper);border:1px solid #c9c2b0}
.masthead{text-align:center;border-bottom:3px double var(--ink);padding-bottom:.5rem}
.masthead h1{font:900 clamp(2rem,8vw,3.6rem)/1.1 "Playfair Display",Georgia,"Times New Roman",serif;margin:0;letter-spacing:.02em}
.dateline{display:flex;justify-content:space-between;gap:.5rem 1.5rem;flex-wrap:wrap;border-bottom:1px solid var(--ink);padding:.3rem 0;font-size:.9rem;font-variant:small-caps}
h2.headline{font:900 clamp(2rem,7vw,3.4rem)/1.08 "Playfair Display",Georgia,"Times New Roman",serif;margin:1.2rem 0 .4rem;text-transform:uppercase;overflow-wrap:anywhere}
.masthead{position:relative}
.ribbon{display:inline-block;background:var(--accent);color:#fff;font:700 .75rem/1 Georgia,serif;letter-spacing:.14em;text-transform:uppercase;padding:.3rem .8rem;margin:.4rem 0 .2rem}
.doodle{position:absolute;top:.2rem;width:2.4rem;height:2.4rem;color:var(--accent);fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.doodle.l{left:.2rem}.doodle.r{right:.2rem}
@media(max-width:600px){.doodle{width:1.6rem;height:1.6rem}}
@media print{.doodle{display:none}}
small{font-size:.72em;opacity:.75;font-style:normal}
p.subhead{font-style:italic;font-size:1.2rem;line-height:1.4;margin:0 0 1.2rem;border-bottom:1px solid #8a8472;padding-bottom:.9rem}
h2{font:700 1.2rem/1.2 Georgia,serif;text-transform:uppercase;letter-spacing:.06em;border-bottom:1px solid var(--ink);margin:1.8rem 0 .8rem}
h3{font-size:1.1rem;margin:0 0 .3rem}
ul{padding-left:1.2rem;margin:.3rem 0}li{margin:.3rem 0;overflow-wrap:anywhere}
a{color:var(--accent)}
code{background:#eee8d8;padding:0 .25em;font-size:.9em;overflow-wrap:anywhere}
.attention{border:3px solid var(--accent);background:#fff;padding:.2rem 1.2rem 1rem}
.attention h2{color:var(--accent);border-bottom-color:var(--accent)}
.figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(9rem,1fr));gap:1rem;margin:0 0 .8rem;border-top:1px solid var(--ink);border-bottom:1px solid var(--ink);padding:.8rem 0}
.fig{text-align:center}
.fig .n{display:block;font:900 clamp(2.4rem,9vw,3.6rem)/1 "Playfair Display",Georgia,serif}
.fig .l{display:block;font-size:.85rem;text-transform:uppercase;letter-spacing:.08em}
.fig .s{display:block;font-size:.8rem;font-style:italic}
.small{font-size:.9rem}
.columns{column-width:18rem;column-gap:2rem;column-rule:1px solid #8a8472}
.story{break-inside:avoid;margin:0 0 1.2rem;padding-bottom:.8rem;border-bottom:1px solid #c9c2b0}
.stamp{display:inline-block;border:3px solid var(--accent);color:var(--accent);font:900 .85rem/1 Georgia,serif;text-transform:uppercase;letter-spacing:.12em;padding:.25rem .5rem;transform:rotate(-3deg);margin:0 0 .5rem}
.corrections{border:1px dashed var(--ink);padding:.2rem 1.2rem 1rem;background:#f3efe4}
.corrections h2{border-bottom-style:dotted}
.fine{font-size:.75rem;line-height:1.4;margin-top:2rem;border-top:1px solid var(--ink);padding-top:.5rem;color:#333}
.fine h2{font-size:.75rem;margin:0 0 .3rem;border:0}
@media(max-width:600px){main{margin:0;padding:1rem;border:0}}
@media print{body{background:#fff}main{border:0;margin:0;max-width:none}.story{break-inside:avoid}}
`;

export interface Theme {
  readonly ribbon: string;
  readonly accent: string;
  readonly doodle: string;
}

/** One theme per month (index 0 = January). Accents are dark enough for text on the cream paper. */
export const THEMES: readonly Theme[] = [
  { ribbon: "New Year edition", accent: "#1d4e89", doodle: '<path d="M16 4v8M16 20v8M4 16h8M20 16h8M8 8l5 5M19 19l5 5M24 8l-5 5M13 19l-5 5"/>' },
  { ribbon: "Valentine edition", accent: "#b0214f", doodle: '<path d="M16 28C4 18 5 8 11 8c3 0 5 2 5 4 0-2 2-4 5-4 6 0 7 10-5 20z"/>' },
  { ribbon: "Spring edition", accent: "#2e7d32", doodle: '<circle cx="16" cy="16" r="3"/><circle cx="16" cy="8" r="4"/><circle cx="24" cy="16" r="4"/><circle cx="16" cy="24" r="4"/><circle cx="8" cy="16" r="4"/>' },
  { ribbon: "Rain edition", accent: "#2a6f97", doodle: '<path d="M16 4C16 4 7 15 7 21a9 9 0 0018 0C25 15 16 4 16 4z"/>' },
  { ribbon: "Summer edition", accent: "#b45f06", doodle: '<circle cx="16" cy="16" r="6"/><path d="M16 3v4M16 25v4M3 16h4M25 16h4M7 7l3 3M22 22l3 3M25 7l-3 3M10 22l-3 3"/>' },
  { ribbon: "Monsoon edition", accent: "#0f766e", doodle: '<path d="M9 18a5 5 0 010-10 7 7 0 0113 2 4 4 0 010 8z"/><path d="M11 22l-2 5M17 22l-2 5M23 22l-2 5"/>' },
  { ribbon: "Monsoon edition", accent: "#3949ab", doodle: '<path d="M3 16a13 13 0 0126 0z"/><path d="M16 16v10a3 3 0 01-6 0"/>' },
  { ribbon: "Independence Day edition", accent: "#167a0a", doodle: '<circle cx="16" cy="16" r="11"/><circle cx="16" cy="16" r="2"/><path d="M16 5v22M5 16h22M8 8l16 16M24 8L8 24"/>' },
  { ribbon: "Harvest edition", accent: "#9a6b12", doodle: '<path d="M16 28V8M16 8c-4 2-4 6 0 8M16 8c4 2 4 6 0 8M16 16c-4 2-4 6 0 8M16 16c4 2 4 6 0 8"/>' },
  { ribbon: "Halloween edition", accent: "#b94a00", doodle: '<ellipse cx="16" cy="18" rx="11" ry="9"/><path d="M16 9V5M16 9c-4 4-4 14 0 18M16 9c4 4 4 14 0 18"/>' },
  { ribbon: "Diwali edition", accent: "#a8570a", doodle: '<path d="M5 18h22c0 6-5 9-11 9S5 24 5 18z"/><path d="M16 5c3 4 3 7 0 9-3-2-3-5 0-9z"/>' },
  { ribbon: "Christmas edition", accent: "#a4161a", doodle: '<path d="M16 3l8 10h-5l7 9H6l7-9H8z"/><path d="M16 22v6"/>' }
];

function themeOf(month: number | undefined): Theme | undefined {
  return month !== undefined && Number.isInteger(month) && month >= 1 && month <= 12 ? THEMES[month - 1] : undefined;
}

interface Section {
  title: string;
  lines: string[];
}

function sectionsOf(lines: readonly string[]): Section[] {
  const out: Section[] = [];
  for (const line of lines) {
    if (line.startsWith("## ")) out.push({ title: line.slice(3), lines: [] });
    else out[out.length - 1]?.lines.push(line);
  }
  return out;
}

function list(lines: readonly string[]): string {
  const items = lines.filter((l) => l.startsWith("- ")).map((l) => `<li>${inline(l.slice(2))}</li>`);
  const text = lines.filter((l) => l.trim() !== "" && !l.startsWith("- ")).map((l) => `<p>${inline(l)}</p>`);
  return `${items.length ? `<ul>${items.join("")}</ul>` : ""}${text.join("")}`;
}

const stamp = (text: string): string => `<div class="stamp">${esc(text)}</div>`;

function courtStamp(verdict: string): string {
  if (verdict === "hung jury") return "Hung jury";
  if (verdict === "needs human") return "Needs human";
  return "Guilty";
}

function surgeryStamp(status: string): string {
  if (status === "awaiting human merge") return "Awaiting merge";
  if (status === "needs human") return "Needs human";
  if (status === "merged") return "Merged";
  return status;
}

function courtStories(lines: readonly string[]): string {
  const stories = lines.filter((l) => l.startsWith("- ")).map((l) => {
    const m = /^- \*\*(.+?)\*\* — (.+?): ([\s\S]*)$/.exec(l);
    if (!m) return `<p>${inline(l.slice(2))}</p>`;
    return `<article class="story">${stamp(courtStamp(m[2] as string))}<h3>${esc(m[1] as string)}</h3><p>Verdict: ${esc(m[2] as string)}. ${inline(m[3] as string)}</p></article>`;
  });
  return `<div class="columns">${stories.join("")}</div>`;
}

function surgeryStories(lines: readonly string[]): string {
  const blocks: { title: string; lines: string[] }[] = [];
  const loose: string[] = [];
  for (const l of lines) {
    if (l.startsWith("### ")) blocks.push({ title: l.slice(4), lines: [] });
    else if (blocks.length) blocks[blocks.length - 1]?.lines.push(l);
    else loose.push(l);
  }
  const stories = blocks.map((b) => {
    const status = /^- Status: (.+?)(?: — |$)/.exec(b.lines.find((l) => l.startsWith("- Status:")) ?? "")?.[1] ?? "";
    return `<article class="story">${status ? stamp(surgeryStamp(status)) : ""}<h3>${inline(b.title)}</h3>${list(b.lines)}</article>`;
  });
  return `${loose.some((l) => l.trim()) ? list(loose) : ""}<div class="columns">${stories.join("")}</div>`;
}

const FIGURES = ["Hours", "Rounds", "Test runs", "Duplicate batches"];

function numbers(lines: readonly string[]): string {
  const figs: string[] = [];
  const rest: string[] = [];
  for (const l of lines) {
    const m = /^- ([^:]+): (.*)$/.exec(l);
    if (m && FIGURES.includes(m[1] as string)) {
      const [value, ...tail] = (m[2] as string).split(" (");
      const sub = tail.length ? `(${tail.join(" (")}` : "";
      figs.push(`<div class="fig"><span class="n">${esc(value as string)}</span><span class="l">${esc(m[1] as string)}</span>${sub ? `<span class="s">${esc(sub)}</span>` : ""}</div>`);
    } else rest.push(l);
  }
  return `<div class="figures">${figs.join("")}</div><div class="small">${list(rest)}</div>`;
}

/** Renders the report. `lines` are the markdown lines after the headline; every fact comes from them, none is added here. */
export function renderHtml(front: ReportFront, lines: readonly string[]): string {
  const secs = sectionsOf(lines);
  const find = (re: RegExp) => secs.find((s) => re.test(s.title));
  const parts: string[] = [];
  const theme = themeOf(front.month);
  const themeCss = theme ? `:root{--accent:${theme.accent}}main{border-color:var(--accent)}` : "";
  const doodle = (side: string): string => (theme ? `<svg class="doodle ${side}" viewBox="0 0 32 32" aria-hidden="true">${theme.doodle}</svg>` : "");
  const attention = find(/^NEEDS YOUR ATTENTION/);
  const nums = find(/^The night in numbers/);
  const court = find(/^Court report/);
  const surgery = find(/^Surgery/);
  const wrong = find(/^WHAT WENT WRONG/);
  const check = find(/^How to check/);
  if (attention) parts.push(`<section class="attention"><h2>${esc(attention.title)}</h2>${list(attention.lines)}</section>`);
  if (nums) parts.push(`<section><h2>${esc(nums.title)}</h2>${numbers(nums.lines)}</section>`);
  if (court) parts.push(`<section><h2>${esc(court.title)}</h2>${courtStories(court.lines)}</section>`);
  if (surgery) parts.push(`<section><h2>${esc(surgery.title)}</h2>${surgeryStories(surgery.lines)}</section>`);
  if (wrong) parts.push(`<section class="corrections"><h2>Corrections: ${esc(wrong.title)}</h2>${list(wrong.lines)}</section>`);
  if (check) parts.push(`<footer class="fine"><h2>${esc(check.title)}</h2>${list(check.lines)}</footer>`);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>The Night Court Times · ${esc(front.runId)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@900&amp;family=Source+Serif+4&amp;display=swap">
<style>${CSS}${themeCss}</style></head>
<body><main>
<header class="masthead">${doodle("l")}${doodle("r")}<h1>The Night Court Times</h1>${theme ? `<div class="ribbon">${esc(theme.ribbon)}</div>` : ""}</header>
<div class="dateline"><span>${esc(front.date)}${front.dateSmall ? ` <small>${esc(front.dateSmall)}</small>` : ""}</span><span>${esc(front.edition)}</span><span>Run ${esc(front.runId)}</span><span>status: ${esc(front.status)}${front.model ? ` · model ${esc(front.model)}` : ""}</span></div>
<h2 class="headline">${esc(front.headline)}</h2>
<p class="subhead">${esc(front.subhead)}</p>
${parts.join("\n")}
</main></body></html>
`;
}
