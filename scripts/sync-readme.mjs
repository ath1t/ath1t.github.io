#!/usr/bin/env node
/*
 * Auto pull + merge: ath1t/ath1t README -> index.html static fallback.
 *
 * The portfolio already syncs client-side on load (instant layer). This
 * script is the durable layer: run by GitHub Actions every 6 hours (and on
 * workflow_dispatch) it fetches the profile README, parses it with the
 * SAME parser the page ships (extracted from index.html, so the two can
 * never drift), merges the facts into the static fallback in index.html,
 * and writes the file only when something actually changed. The workflow
 * commits only on a real diff.
 *
 * Curated presentation (short labels, glyphs, More-project platforms,
 * noscript link choice) is preserved from the existing fallback by
 * project name; every fact comes from the README.
 *
 * Guards (any failure = exit 1, index.html untouched):
 *   - README fetch ok, <= 256 KB
 *   - featured >= 4, more >= 6, total >= 10, every project has desc+link
 *   - no shrink: total projects / stack / interests / principles must not
 *     drop below the current fallback counts (removing something from the
 *     README on purpose = edit the fallback by hand once, or this fails
 *     loudly instead of silently shrinking the site)
 *   - profile fields present and sane (name, greeting, tagline, areas>=2,
 *     location, quote, say-hi)
 *   - all links https://
 *   - every merge anchor found exactly once
 *   - merged inline script still parses (node --check equivalent)
 *
 * Usage:
 *   node scripts/sync-readme.mjs              # fetch + merge + write if changed
 *   node scripts/sync-readme.mjs --check      # fetch + merge, report, write nothing
 *   node scripts/sync-readme.mjs --readme-file README.md [--index index.html]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const README_URL = 'https://raw.githubusercontent.com/ath1t/ath1t/main/README.md';
const MAX_BYTES = 262144;

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i > -1 ? args[i + 1] : null;
};
const CHECK = args.includes('--check');
const INDEX_PATH = opt('--index') || join(ROOT, 'index.html');
const README_FILE = opt('--readme-file');

function fail(msg) {
  console.error('sync-readme: REFUSING to merge — ' + msg);
  process.exit(1);
}

/* ---------- load index + extract the page's own parser ---------- */
const html = readFileSync(INDEX_PATH, 'utf8');

function extract(startMarker, endMarker, what) {
  const a = html.indexOf(startMarker);
  const b = html.indexOf(endMarker, a);
  if (a < 0 || b < 0) fail('cannot find ' + what + ' in index.html');
  return html.slice(a, b);
}

/* cleanMd/glyphFor/badgeVal/sectionBullets/parseReadme, verbatim from page */
const parserSrc = extract(
  'function cleanMd(s){', 'function renderList(id, items){', 'README parser');
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(parserSrc + '\nthis.parseReadme = parseReadme;', sandbox);
const parseReadme = sandbox.parseReadme;
if (typeof parseReadme !== 'function') fail('parser extraction failed');

/* existing static fallback (for curated fields + no-shrink counts) */
function evalLiteral(startMarker, endMarker, what) {
  const src = extract(startMarker, endMarker, what);
  const box = {};
  vm.createContext(box);
  vm.runInContext(src + '\nthis.value = ' +
    startMarker.match(/var (\w+)/)[1] + ';', box);
  return box.value;
}
const oldProjects = evalLiteral('var PROJECTS = [', '\nvar SKILLS', 'PROJECTS');
const oldSkills = evalLiteral('var SKILLS = [', '\n\n/* ---------- skills', 'SKILLS');
const countList = (id) => {
  const m = html.match(new RegExp('id="' + id + '">([\\s\\S]*?)</ul>'));
  return m ? (m[1].match(/<li/g) || []).length : 0;
};
const oldInterests = countList('interestList');
const oldPrinciples = countList('principleList');

/* ---------- fetch README ---------- */
let md;
if (README_FILE) {
  md = readFileSync(README_FILE, 'utf8');
} else {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  let res;
  try {
    res = await fetch(README_URL, { signal: ctrl.signal });
  } catch (e) {
    fail('README fetch failed: ' + e.message);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) fail('README fetch HTTP ' + res.status);
  md = await res.text();
}
if (Buffer.byteLength(md) > MAX_BYTES) fail('README larger than 256 KB');

/* ---------- parse + guards ---------- */
const data = parseReadme(md);
const pr = data.profile;
const good = data.featured.filter(
  (p) => p.name && p.desc.length >= 25 && p.links.length >= 1);
const goodMore = data.more.filter(
  (p) => p.name && p.desc && p.links.length >= 1);

if (good.length < 4) fail('featured projects ' + good.length + ' < 4');
if (goodMore.length < 6) fail('more projects ' + goodMore.length + ' < 6');
const total = good.length + goodMore.length;
if (total < 10) fail('total projects ' + total + ' < 10');
if (total < oldProjects.length)
  fail('projects would shrink ' + oldProjects.length + ' -> ' + total);
if (data.stack.length < 5) fail('core stack ' + data.stack.length + ' < 5');
if (data.stack.length < oldSkills.length)
  fail('stack would shrink ' + oldSkills.length + ' -> ' + data.stack.length);
if (pr.interests.length < 3) fail('interests ' + pr.interests.length + ' < 3');
if (pr.interests.length < oldInterests)
  fail('interests would shrink ' + oldInterests + ' -> ' + pr.interests.length);
if (pr.principles.length < 3) fail('principles ' + pr.principles.length + ' < 3');
if (pr.principles.length < oldPrinciples)
  fail('principles would shrink ' + oldPrinciples + ' -> ' + pr.principles.length);
if (!pr.name || pr.name.length > 40) fail('profile name missing/too long');
if (!pr.greeting || pr.greeting.length > 40) fail('greeting missing/too long');
if (!pr.tagline || pr.tagline.length < 20) fail('tagline missing/too short');
if (pr.areas.length < 2) fail('areas < 2');
if (!pr.location || pr.location.length > 60) fail('location missing/too long');
if (!pr.quote || !pr.sayHi) fail('quote/say-hi missing');

const projects = data.featured.concat(data.more);
for (const p of projects)
  for (const [, url] of p.links)
    if (!url.startsWith('https://')) fail('non-https link: ' + url);

/* curated presentation merge (same rule as client sync) */
for (const p of projects) {
  const s = oldProjects.find(
    (x) => x.name.split(' — ')[0] === p.name.split(' — ')[0]);
  if (s) {
    p.label = s.label;
    p.glyph = s.glyph;
    if (p.more && !p.platform) p.platform = s.platform;
  }
  delete p.more;
}

/* ---------- serializers (match existing fallback formatting) ---------- */
const sq = (s) => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function projectsSrc() {
  const rows = projects.map((p) => {
    let head = ' {name:' + sq(p.name);
    if (p.label) head += ',label:' + sq(p.label);
    head += ',glyph:' + sq(p.glyph) + ',status:' + sq(p.status) +
      ',platform:' + sq(p.platform) + ',\n  desc:' + sq(p.desc) + ',\n';
    if (p.caution) head += '  caution:' + sq(p.caution) + ',\n';
    head += '  links:[' +
      p.links.map((l) => '[' + sq(l[0]) + ',' + sq(l[1]) + ']').join(',') + ']}';
    return head;
  });
  return 'var PROJECTS = [\n' + rows.join(',\n') + '\n];';
}

function aboutSrc() {
  return "var ABOUT = [\n  {t:\"Hey, I'm Thio 👋 I'm a content creator and programming hobbyist with experience in social media strategy, web content, and workflow automation. I managed social media for TFE (tech for everyone), where I've grown following and engagement clicks by 200%. I also build responsive web interfaces and automated Python pipelines deployed on Vercel, Cloudflare and other Cloud Platforms.\"}\n];";
}

const liList = (items, chips) => '\n' + items.map((t, i) =>
  '        <li' + (chips ? ' style="--i:' + i + '"' : '') + '>' +
  esc(t) + '</li>').join('\n') + '\n      ';

/* noscript project links: keep curated href/text per project name */
const oldNoscript = {};
for (const m of html.matchAll(
    /<li><a href="(https:\/\/[^"]+)" target="_blank" rel="noopener noreferrer">([^<]+)<\/a><\/li>/g))
  oldNoscript[m[2]] = m[1];
function noscriptProjects() {
  return '\n' + projects.map((p) => {
    const short = p.label || p.name.split(' — ')[0];
    /* a live/play/dashboard link from the README beats a curated href,
       so a moved live site cannot leave a stale noscript link behind */
    const live = p.links.find((l) => /live|play|dashboard/i.test(l[0]));
    const href = (live && live[1]) || oldNoscript[p.name] ||
      oldNoscript[short] || (p.links[0] && p.links[0][1]);
    const text = oldNoscript[p.name] ? p.name : short;
    return '      <li><a href="' + esc(href) +
      '" target="_blank" rel="noopener noreferrer">' + esc(text) + '</a></li>';
  }).join('\n') + '\n    ';
}
const noscriptList = (items) => '\n' + items.map(
  (t) => '      <li>' + esc(t) + '</li>').join('\n') + '\n    ';

/* ---------- merge (each anchor exactly once, else refuse) ---------- */
let out = html;
const heroTagline = pr.tagline.replace(/^I(?:'m| am) an?\s+/i, '').replace(/^./, (c) => c.toUpperCase());
function replaceOnce(re, replacement, what) {
  const matches = out.match(new RegExp(re.source, 'g'));
  if (!matches || matches.length !== 1)
    fail('anchor "' + what + '" found ' + (matches ? matches.length : 0) +
      ' times (need exactly 1)');
  out = out.replace(re, (...m) =>
    replacement.replace(/\$(\d)/g, (tok, n) =>
      m[Number(n)] !== undefined ? m[Number(n)] : tok));
}

replaceOnce(/var PROJECTS = \[[\s\S]*?\n\];/, projectsSrc(), 'PROJECTS');
replaceOnce(/var SKILLS = \[[^\]]*\];/,
  'var SKILLS = [' + data.stack.map(sq).join(',') + '];', 'SKILLS');
replaceOnce(/var ABOUT = \[[\s\S]*?\n\];/, aboutSrc(), 'ABOUT');

replaceOnce(/(<ul class="skill-chips" id="skillChips">)[\s\S]*?(<\/ul>)/,
  '$1' + liList(data.stack, true) + '$2', 'skillChips');
replaceOnce(/(<ul class="about-list" id="interestList">)[\s\S]*?(<\/ul>)/,
  '$1' + liList(pr.interests) + '$2', 'interestList');
replaceOnce(/(<ul class="about-list" id="principleList">)[\s\S]*?(<\/ul>)/,
  '$1' + liList(pr.principles) + '$2', 'principleList');

replaceOnce(/(<span id="giantName">)[^<]*(<\/span>)/,
  '$1' + esc(pr.name) + '$2', 'giantName');
replaceOnce(/(<p class="stage-thought" id="thoughtBubble">)[^<]*(<\/p>)/,
  '$1' + esc(pr.greeting) + '$2', 'thoughtBubble');
replaceOnce(/(<p class="stage-intro" id="stageIntro">)[\s\S]*?(<\/p>)/,
  "$1<b>Hey, I'm " + esc(pr.name) + '.</b> ' + esc(heroTagline) + '$2',
  'stageIntro');
replaceOnce(/(<span id="currently1">)[^<]*(<\/span>)/,
  '$1Programming hobbyist$2', 'currently1');
replaceOnce(/(<span id="currently2">)[^<]*(<\/span>)/,
  '$1&amp; tech enthusiast$2', 'currently2');
replaceOnce(/(<button id="mapBtn2" type="button" aria-label=")Open map of [^"]*(" aria-haspopup="dialog">)[^<]*(<\/button>)/,
  '$1Open map of ' + esc(pr.location) + '$2' + esc(pr.location) + '$3',
  'mapBtn2');
replaceOnce(/(<span id="footNameLoc">)[^<]*(<\/span>)/,
  '$1' + esc(pr.name) + ' · ' + esc(pr.location) + '$2', 'footNameLoc');

replaceOnce(/(<title>)[^<]*(<\/title>)/,
  '$1' + esc(pr.name) +
  ' (ath1t) — programming hobbyist &amp; tech enthusiast$2', 'title');
replaceOnce(/(<meta name="description" content=")[^"]*(">)/,
  '$1' + esc(pr.name) + ' (ath1t) — ' + esc(pr.tagline) +
  ' Based in ' + esc(pr.location) + '.$2', 'meta description');
const areasLine = esc(pr.areas.join(' · '));
replaceOnce(/(<meta property="og:description" content=")[^"]*(">)/,
  '$1' + areasLine + '$2', 'og:description');
replaceOnce(/(<meta name="twitter:description" content=")[^"]*(">)/,
  '$1' + areasLine + '$2', 'twitter:description');

/* noscript block */
replaceOnce(/(<section class="noscript-home">\n    <p>)[^<]*(<\/p>\n    <h1>)[^<]*(<\/h1>)/,
  '$1' + esc(pr.greeting) + '$2' + esc(pr.name) + '$3', 'noscript head');
replaceOnce(/(<\/h1>\n    <p>)[\s\S]*?(<\/p>\n    <p>)[\s\S]*?(<\/p>\n    <p>)[\s\S]*?(<\/p>\n    <p class="noscript-status">)[\s\S]*?(<\/p>\n    <h2>Projects<\/h2>)/,
  "$1<b>Hey, I'm " + esc(pr.name) + '.</b> ' + "I'm a content creator and programming hobbyist with experience in social media strategy, web content, and workflow automation. I managed social media for TFE (tech for everyone), where I've grown following and engagement clicks by 200%. I also build responsive web interfaces and automated Python pipelines deployed on Vercel, Cloudflare and other Cloud Platforms." +
  '$2' + areasLine + '$3' + esc(pr.quote) +
  '$4● Open to roles &amp; collaborations · ' + esc(pr.location) +
  ' · GMT+6:30 · EN · MM$5', 'noscript intro');
replaceOnce(/(<h2>Projects<\/h2>\n    <ul>)[\s\S]*?(<\/ul>)/,
  '$1' + noscriptProjects() + '$2', 'noscript projects');
replaceOnce(/(<h2>Core stack<\/h2>\n    <p>)[^<]*(<\/p>)/,
  '$1' + esc(data.stack.join(' · ')) + '$2', 'noscript stack');
replaceOnce(/(<h2>Current interests<\/h2>\n    <ul>)[\s\S]*?(<\/ul>)/,
  '$1' + noscriptList(pr.interests) + '$2', 'noscript interests');
replaceOnce(/(<h2>Working principles<\/h2>\n    <ul>)[\s\S]*?(<\/ul>\n    <p>)[\s\S]*?(<\/p>)/,
  '$1' + noscriptList(pr.principles) + '$2' + esc(pr.sayHi) + '$3',
  'noscript principles');

/* ---------- validate merged script parses ---------- */
const scripts = [...out.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map((m) => m[1]);
if (!scripts.length) fail('no inline script found after merge');
for (const src of scripts) {
  try { new vm.Script(src); }
  catch (e) { fail('merged inline script does not parse: ' + e.message); }
}
/* ---------- write only if changed ---------- */
if (out === html) {
  console.log('sync-readme: already in sync (' + total + ' projects, ' +
    data.stack.length + ' stack, ' + pr.interests.length + ' interests, ' +
    pr.principles.length + ' principles) — no change.');
  process.exit(0);
}
if (CHECK) {
  console.log('sync-readme: --check, merge WOULD change index.html (' +
    html.length + ' -> ' + out.length + ' bytes). Nothing written.');
  process.exit(0);
}
writeFileSync(INDEX_PATH, out);
console.log('sync-readme: merged README into index.html (' + total +
  ' projects, ' + data.stack.length + ' stack) — ' +
  html.length + ' -> ' + out.length + ' bytes.');
