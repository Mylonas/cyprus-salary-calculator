#!/usr/bin/env node
// Fail when page text contradicts the rates the calculator in index.html uses
// (Social Insurance rate and cap, employer total, GESY rates and cap, tax bands),
// in EN/EL/RU. A figure with another year next to it ("€66,612 in 2025") and the
// old value in "from X to Y" are allowed.
//   node scripts/check-rates.mjs [site directory]
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), "..");
const calc = readFileSync(join(root, "index.html"), "utf8");

function constant(name) {
  const m = calc.match(new RegExp(`\\b${name}\\s*=\\s*([0-9.]+)`));
  if (!m) throw new Error(`index.html: constant ${name} not found`);
  return Number(m[1]);
}
const bandSrc = calc.match(/\bBANDS\s*=\s*(\[\[.*?\]\])/);
if (!bandSrc) throw new Error("index.html: BANDS not found");
const bands = JSON.parse(
  bandSrc[1].replace(/Infinity/g, "null").replace(/([[,])\./g, "$10."),
);
const year = Number((calc.match(/(20\d\d) post-reform/) || [])[1]);
if (!year) throw new Error('index.html: "<year> post-reform" not found');

const pc = (x) => Math.round(x * 10000) / 100;
const SI = pc(constant("SI_RATE"));
const SI_CAP = constant("SI_CAP");
const GESY = pc(constant("GESY_RATE"));
const GESY_CAP = constant("GESY_CAP");
const EMP_GESY = pc(constant("EMP_GESY"));
const EMP_TOTAL = pc(
  constant("EMP_SI") + constant("EMP_GESY") + constant("EMP_OTHER") + constant("EMP_COHESION"),
);
const FREE = bands[0][0];
const RATES = bands.slice(1).map(([, r]) => pc(r));
const TOP = bands[bands.length - 2][0];
// Self-employed rates: not used by the calculator.
const SELF_SI = 16.6;
const SELF_GESY = 4;

// One segment per paragraph, list item, table row, meta tag or translation string.
const entities = { nbsp: " ", ndash: "–", mdash: "—", amp: "&", euro: "€", quot: '"' };
function* segments(source) {
  const s = source.replace(/<style[\s\S]*?<\/style>/g, (x) => x.replace(/[^\n]/g, ""));
  for (const m of s.matchAll(/<meta[^>]+content="([^"]*)"/g))
    yield [s.slice(0, m.index).split("\n").length, m[1]];
  const lines = s.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i]
      .replace(/<\/(p|li|h\d|tr|div|summary|title)>|<br\s*\/?>|"\s*\}?,\s*(?=(\w+\s*:\s*\{\s*)?(en|el|ru)\s*:)|"\s*,\s*"(?=(name|text|acceptedAnswer|description)")/g, "\x00")
      .split("\x00");
    for (const part of parts) {
      const text = part
        .replace(/<\/?(strong|b|em|i|a|span)\b[^>]*>/g, "")
        .replace(/<[^>]+>/g, " ")
        .replace(/&(\w+);/g, (x, n) => entities[n] ?? x)
        .replace(/\s+/g, " ")
        .trim();
      if (text) yield [i + 1, text];
    }
  }
}

const num = (p) => Number(p.replace(",", "."));
const money = (m) => Number(m.replace(/[^\d]/g, ""));
const PCT = String.raw`(\d{1,2}(?:[.,]\d{1,2})?)\s?%`;
const EUR = String.raw`€\s?(\d{1,3}(?:[,. \u00a0\u202f]\d{3})+|\d+)`;
const SI_KW = String.raw`(?:Social Insurance|(?<![A-Za-z])SI(?![A-Za-z])|Κοιν(?:\.|ωνικές|ωνικών) Ασφαλ\p{L}+|социальн\p{L}+ страхован\p{L}+|соц\. страхован\p{L}+)`;
const GESY_KW = String.raw`(?:GESY|GHS|ΓεΣΥ|ГеСИ|ГЕСИ)(?![\p{L}])`;
// A few words or an opening bracket between a name and its percentage, never punctuation.
const GAP = String.raw`(?:\s*[(:—]\s*|(?:\s+(?!(?:and|plus|και|и)(?!\p{L}))[\p{L}/]+){0,3}?\s*[(]?\s*)~?`;
const SELF = /self-employed|16[.,]6|αυτοεργοδοτ|самозанят/iu;
const EMPLOYER = /employer|εργοδ|работодател/iu;
const NOT_EMPLOYEE = /employer|self-employed|combined|together|εργοδ|σύνολ|συνδυα|работодател|самозанят|всего|совокуп/iu;
const rx = (src) => new RegExp(src, "giu");

const errors = new Set();
let checked = 0;

function otherYear(text, start, end) {
  const near = text.slice(Math.max(0, start - 30), end + 30);
  return [...near.matchAll(/(?<![\d.,€])20[1-3]\d(?![\d.,])/g)].some((y) => Number(y[0]) !== year);
}

function checkSegment(file, line, text) {
  const expect = (m, value, allowed, what) => {
    checked++;
    if (allowed.includes(value)) return;
    const end = m.index + m[0].length;
    if (otherYear(text, m.index, end)) return;
    const excerpt = text.slice(Math.max(0, m.index - 40), end + 40);
    errors.add(`${file}:${line}: ${what}: found ${value}, calculator has ${allowed.join(" or ")}\n    ...${excerpt}...`);
  };

  // Social Insurance rate
  for (const re of [rx(SI_KW + GAP + PCT), rx(PCT + String.raw`\s+(?:for |of )?` + SI_KW)]) {
    for (const m of text.matchAll(re)) {
      const loose = NOT_EMPLOYEE.test(text.slice(0, m.index + m[0].length));
      expect(m, num(m[1]), loose ? [SI, pc((2 * SI) / 100), SELF_SI] : [SI], "Social Insurance rate");
    }
  }

  // GESY rates
  for (const re of [rx(GESY_KW + GAP + PCT), rx(PCT + String.raw`\s+(?:for |of |to |на |για το )?` + GESY_KW)]) {
    for (const m of text.matchAll(re)) {
      const before = text.slice(Math.max(0, m.index - 25), m.index + m[0].length);
      // A bare "GESY (x%)" may be either side's row in a table.
      let allowed = [GESY, EMP_GESY];
      if (/employer\s+(GESY|GHS)|(ΓεΣΥ|ГеСИ) (εργοδότη|работодателя)/iu.test(before)) allowed = [EMP_GESY];
      else if (/employee\s+(GESY|GHS)/iu.test(before)) allowed = [GESY];
      if (SELF.test(text) || file.startsWith("self-employed")) allowed = [...allowed, SELF_GESY, pc((GESY + EMP_GESY) / 100)];
      else if (/combined|σύνολ|всего/iu.test(text)) allowed = [...allowed, pc((GESY + EMP_GESY) / 100)];
      expect(m, num(m[1]), allowed, "GESY rate");
    }
  }

  // Employer total
  if (EMPLOYER.test(text) || /on top|πέρα από|сверх/iu.test(text)) {
    for (const m of text.matchAll(rx(PCT))) {
      const v = num(m[1]);
      if (v >= 12 && v < 16.6) expect(m, v, [EMP_TOTAL], "employer contributions total");
    }
  }

  // Caps: an amount of the right size shortly after a "cap" word
  const capWord = /cap(?:ped)?(?!\p{L})|ceiling|insurable|όριο|ανώτατ|потол|страхуем/iu;
  const upTo = /up to|έως|(?<!\p{L})до(?!\p{L})/iu; // enough for GESY, too vague for SI
  const mentionsSI = new RegExp(SI_KW + "|insurable|ασφαλιστέ|страхуем", "iu").test(text);
  const mentionsGESY = new RegExp(GESY_KW, "iu").test(text);
  for (const m of text.matchAll(rx(EUR))) {
    const v = money(m[1]);
    const near = text.slice(Math.max(0, m.index - 60), m.index);
    const around = near + text.slice(m.index, m.index + 60);
    const capped = capWord.test(near) || /^.{0,25}(cap(?!\p{L})|ceiling)/iu.test(text.slice(m.index + m[0].length));
    if (!capped && !(mentionsGESY && upTo.test(near))) continue;
    if (capped && mentionsSI && v >= 58000 && v <= 95000) expect(m, v, [SI_CAP], "Social Insurance cap");
    if (capped && mentionsSI && v >= 4500 && v <= 7500 && /month|μην|мес/iu.test(around))
      expect(m, v, [Math.floor(SI_CAP / 12), Math.round(SI_CAP / 12)], "monthly Social Insurance cap");
    if (mentionsGESY && v > 100000 && v <= 250000 && !/€\s?100[,. ]000/.test(near))
      expect(m, v, [GESY_CAP], "GESY cap");
  }

  // Tax-free threshold
  const FREE_KW = String.raw`(?:tax[- ]free|αφορολόγητ\p{L}*|необлага\p{L}*|не облага\p{L}*|без налога)`;
  for (const re of [rx(FREE_KW + String.raw`[^€.;%]{0,45}?` + EUR), rx(EUR + String.raw`[^€.;,]{0,20}?` + FREE_KW)]) {
    for (const m of text.matchAll(re)) {
      let at = m;
      let v = money(m[1]);
      if (/Greece|Ελλάδ|Греци/u.test(m[0])) continue; // another country's threshold
      // "rose from €19,500 to €22,000": judge the new value
      const to = text.slice(m.index + m[0].length).match(new RegExp(String.raw`^\s*(?:to|σε|στις|до)\s+` + EUR, "iu"));
      if (to && /(from|από|с)\s+€[\d,. \u00a0]+$/iu.test(m[0])) { v = money(to[1]); at = m; }
      if (v >= 10000 && v <= 40000) expect(at, v, [FREE], "tax-free threshold");
    }
  }

  // Band table rows and "N% from €A to €B"
  const byFloor = new Map(bands.map(([ceil, r], i) => [i ? bands[i - 1][0] + 1 : 0, [ceil, pc(r)]]));
  const checkBand = (m, a, b, r) => {
    const band = byFloor.get(a);
    if (!band) return expect(m, a, [...byFloor.keys()], "tax band lower limit");
    expect(m, b, [band[0]], "tax band upper limit");
    expect(m, r, [band[1]], "tax band rate");
  };
  const DASH = String.raw`\s?(?:–|-|—)\s?`;
  for (const m of text.matchAll(rx(EUR + DASH + EUR + String.raw`\s*:?\s*` + PCT)))
    checkBand(m, money(m[1]), money(m[2]), num(m[3]));
  for (const m of text.matchAll(rx(PCT + String.raw`\s+(?:from|από|с)\s+` + EUR + String.raw`\s+(?:to|έως|до)\s+` + EUR)))
    checkBand(m, money(m[2]), money(m[3]), num(m[1]));
  for (const m of text.matchAll(rx(PCT + String.raw`\s+(?:up to|έως|до)\s+` + EUR))) {
    const band = bands.find(([, r]) => pc(r) === num(m[1]));
    if (money(m[2]) >= FREE && money(m[2]) < 100000 && RATES.includes(num(m[1])))
      expect(m, money(m[2]), [band[0]], `upper limit of the ${m[1]}% band`);
  }
  for (const m of text.matchAll(rx(String.raw`35\s?%\s+(?:above|over|άνω των|свыше)\s+` + EUR)))
    expect(m, money(m[1]), [TOP], "top band threshold");

  // The list of band rates
  if (/band|bracket|κλίμακ|κλιμάκ|ступен/iu.test(text)) {
    const want = RATES.join("/");
    for (const m of text.matchAll(/(\d{1,2})\/(\d{1,2})\/(\d{1,2})\/(\d{1,2})\s?%/g))
      expect(m, m.slice(1, 5).join("/"), [want], "band rates");
    for (const m of text.matchAll(rx(String.raw`(\d{1,2})\s?%, (\d{1,2})\s?%, (\d{1,2})\s?%,? (?:and|και|и) (\d{1,2})\s?%`)))
      expect(m, m.slice(1, 5).join("/"), [want], "band rates");
  }
}

const pages = readdirSync(root).filter((f) => f.endsWith(".html"));
for (const file of pages)
  for (const [line, text] of segments(readFileSync(join(root, file), "utf8")))
    checkSegment(file, line, text);

if (errors.size) {
  console.error([...errors].join("\n"));
  console.error(`\ncheck-rates: ${errors.size} contradiction(s) with index.html`);
  process.exit(1);
}
console.log(`check-rates: OK, ${checked} figures in ${pages.length} pages match index.html (${year})`);
