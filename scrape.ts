import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import * as cheerio from "cheerio";

const BASE = "https://www.mbam.qc.ca";
const LISTING_PATH = "/fr/salle-bourgie/";
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const NBSP = " ";

type Showtime = { date: string; hour: string; dayOfWeek: number };

type Concert = {
  name: string;
  showtimes: Showtime[];
  grandPublic: string;
  interpretes: string[];
  programme: string[];
  description: string;
  url: string;
};

const args = parseArgs({
  options: {
    "max-pages": { type: "string" },
    out: { type: "string", default: "concerts.csv" },
    delay: { type: "string", default: "300" },
  },
}).values;

const maxPages = args["max-pages"] ? Number(args["max-pages"]) : Infinity;
const outPath = args.out!;
const delayMs = Number(args.delay);

async function fetchHtml(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, "Accept-Language": "fr-CA,fr;q=0.9" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function normalize(s: string): string {
  return s.replaceAll(NBSP, " ").replace(/\s+/g, " ").trim();
}

// Split an inline HTML fragment into logical "lines" by treating <br> and
// closing block tags as line separators, then stripping remaining tags.
function htmlToLines(html: string): string[] {
  const withBreaks = html
    .replace(/<br\s*\/?>(\s*)/gi, "\n")
    .replace(/<\/(div|p|li)>/gi, "\n");
  const text = cheerio.load(`<div>${withBreaks}</div>`)("div").first().text();
  return text
    .split("\n")
    .map(normalize)
    .filter((s) => s.length > 0);
}

const MONTH_INDEX: Record<string, number> = {
  janvier: 0,
  février: 1,
  mars: 2,
  avril: 3,
  mai: 4,
  juin: 5,
  juillet: 6,
  août: 7,
  septembre: 8,
  octobre: 9,
  novembre: 10,
  décembre: 11,
};
const MONTHS_FR = Object.keys(MONTH_INDEX).join("|");
const DATE_RE = new RegExp(`(?:${MONTHS_FR})\\s+\\d{4}`, "i");
// French uses "1er" for the first of the month — allow an optional ordinal.
const ORD = "(?:er|ʳᵉ|e)?";
const RANGE_RE = new RegExp(
  `(\\d{1,2})${ORD}\\s+(${MONTHS_FR})\\s*[\\u2013\\u2014-]\\s*(\\d{1,2})${ORD}\\s+(${MONTHS_FR})\\s+(\\d{4})`,
  "i",
);
const SINGLE_RE = new RegExp(
  `(\\d{1,2})${ORD}\\s+(${MONTHS_FR})\\s+(\\d{4})(?:\\s+à\\s+(\\d{1,2})\\s*h\\s*(\\d{0,2}))?`,
  "i",
);

function fmtDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}/${m}/${day}`;
}

function parseDateLine(s: string): Showtime[] {
  const norm = s.toLowerCase();
  const rm = norm.match(RANGE_RE);
  if (rm) {
    const [, d1, m1, d2, m2, y] = rm;
    const start = new Date(Number(y), MONTH_INDEX[m1], Number(d1));
    const end = new Date(Number(y), MONTH_INDEX[m2], Number(d2));
    const out: Showtime[] = [];
    for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      out.push({ date: fmtDate(d), hour: "", dayOfWeek: d.getDay() });
    }
    return out;
  }
  const sm = norm.match(SINGLE_RE);
  if (sm) {
    const [, day, monthName, year, hour, minute] = sm;
    const d = new Date(Number(year), MONTH_INDEX[monthName], Number(day));
    return [
      {
        date: fmtDate(d),
        hour: hour ? `${hour.padStart(2, "0")}:${(minute || "00").padStart(2, "0")}` : "",
        dayOfWeek: d.getDay(),
      },
    ];
  }
  return [];
}

function parseListing(html: string): { urls: string[]; hasNext: boolean } {
  const $ = cheerio.load(html);
  const urls: string[] = [];
  $("section a.target.block").each((_, el) => {
    const href = $(el).attr("href");
    if (href && href.startsWith("/fr/activites/")) {
      urls.push(BASE + href);
    }
  });
  const hasNext = $('link[rel="next"]').length > 0;
  return { urls: [...new Set(urls)], hasNext };
}

function extractDates($: cheerio.CheerioAPI): string[] {
  const found = new Set<string>();
  // Match any div whose visible text contains a French month name + year (e.g.
  // "vendredi 8 mai 2026 à 19 h 30" or "16 mai – 17 mai 2026").
  $("div.font-weight-medium").each((_, el) => {
    const text = normalize($(el).text());
    if (DATE_RE.test(text) && /\d/.test(text)) {
      found.add(text);
    }
  });
  // Fallback: concerts with multiple show times use a <select> dropdown where
  // each <option> is one performance.
  if (found.size === 0) {
    $("option").each((_, el) => {
      const text = normalize($(el).text());
      if (DATE_RE.test(text) && /\d/.test(text)) {
        found.add(text);
      }
    });
  }
  return [...found];
}

function extractGrandPublic($: cheerio.CheerioAPI): string {
  const p = $("p")
    .filter((_, el) => /Grand\s+[Pp]ublic/.test($(el).text()))
    .first();
  if (p.length === 0) return "";
  for (const line of htmlToLines(p.html() ?? "")) {
    const m = line.match(/^Grand\s+[Pp]ublic\s*:?\s*(.+)$/);
    if (m) return m[1].trim();
  }
  return "";
}

function extractDescription($: cheerio.CheerioAPI): string {
  const container = $("div.js-algolia-primary-text").first();
  if (container.length === 0) return "";
  const paragraphs = htmlToLines(container.html() ?? "");
  return paragraphs.join("\n\n");
}

function extractSection(
  $: cheerio.CheerioAPI,
  headingText: string,
): string[] {
  const heading = $("h4")
    .filter((_, el) => normalize($(el).text()) === headingText)
    .first();
  if (heading.length === 0) return [];
  const container = heading.next("div");
  if (container.length === 0) return [];
  return htmlToLines(container.html() ?? "");
}

function parseDetail(html: string, url: string): Concert {
  const $ = cheerio.load(html);

  const name = normalize($("h1").first().text());
  const showtimes = extractDates($).flatMap(parseDateLine);
  const grandPublic = extractGrandPublic($);
  const interpretes = extractSection($, "INTERPRÈTES");
  const programme = extractSection($, "PROGRAMME");
  const description = extractDescription($);

  return { name, showtimes, grandPublic, interpretes, programme, description, url };
}

function csvEscape(s: string): string {
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toCsvRow(values: string[]): string {
  return values.map(csvEscape).join(",");
}

async function main() {
  const detailUrls: string[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const url = page === 1 ? `${BASE}${LISTING_PATH}` : `${BASE}${LISTING_PATH}?page=${page}`;
    console.log(`Fetching listing page ${page}: ${url}`);
    const html = await fetchHtml(url);
    const { urls, hasNext } = parseListing(html);
    console.log(`  -> ${urls.length} concerts on page ${page}`);
    detailUrls.push(...urls);
    if (!hasNext) {
      console.log(`  (no rel=next, stopping pagination)`);
      break;
    }
    await sleep(delayMs);
  }

  const unique = [...new Set(detailUrls)];
  console.log(`\nTotal unique concert URLs: ${unique.length}\n`);

  const concerts: Concert[] = [];
  for (let i = 0; i < unique.length; i++) {
    const url = unique[i];
    try {
      const html = await fetchHtml(url);
      const c = parseDetail(html, url);
      concerts.push(c);
      console.log(`[${i + 1}/${unique.length}] ${c.name}`);
    } catch (err) {
      console.error(`[${i + 1}/${unique.length}] FAILED ${url}: ${(err as Error).message}`);
    }
    if (i < unique.length - 1) await sleep(delayMs);
  }

  const header = [
    "name",
    "date",
    "hour",
    "day_of_week",
    "grand_public",
    "description",
    "interpretes",
    "programme",
    "url",
  ];
  const dataRows: string[] = [];
  for (const c of concerts) {
    const shows = c.showtimes.length > 0 ? c.showtimes : [{ date: "", hour: "", dayOfWeek: NaN }];
    for (const s of shows) {
      dataRows.push(
        toCsvRow([
          c.name,
          s.date,
          s.hour,
          Number.isNaN(s.dayOfWeek) ? "" : String(s.dayOfWeek),
          c.grandPublic,
          c.description,
          c.interpretes.join("\n"),
          c.programme.join("\n"),
          c.url,
        ]),
      );
    }
  }
  const rows = [toCsvRow(header), ...dataRows];
  await writeFile(outPath, rows.join("\n") + "\n", "utf8");
  console.log(`\nWrote ${concerts.length} concerts to ${outPath}`);
}

await main();
