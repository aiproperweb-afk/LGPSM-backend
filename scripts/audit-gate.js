// Fails the build on any high or critical flaw in a production dependency, except the ones listed here.
//   node scripts/audit-gate.js            (asks npm)
//   node scripts/audit-gate.js report.json (reads a saved `npm audit --omit=dev --json`)
const { spawnSync } = require('child_process');
const fs = require('fs');

// domutils 3 comes with cheerio 1.2.0 ("Design with AI"), which does not work with the fixed domutils 4.1. The flaws need extremely
// nested or large pages: src/services/stitch/stitch.converter.ts limits the size and refuses such nesting before cheerio reads a page.
// Remove this list once a cheerio release uses domutils 4.1 or newer.
const ACCEPTED = {
  domutils: ['GHSA-42h4-gpjh-8xhf', 'GHSA-qx47-vpjg-465w', 'GHSA-f3vc-4w2g-4762', 'GHSA-5pwf-qwq7-cwxj', 'GHSA-pvqx-4ghw-x6gp', 'GHSA-67qx-9g9r-35qr'],
};

const raw = process.argv[2]
  ? fs.readFileSync(process.argv[2], 'utf8')
  : spawnSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout;
let report;
try { report = JSON.parse(raw); } catch { report = null; }
if (!report || report.error || !report.vulnerabilities) {
  console.error('The audit could not be read, so nothing was checked:', report?.error?.summary || report?.message || 'no report');
  process.exit(1);
}

// `via` holds the flaw itself, or only the name of the package it comes from (that package has its own entry)
const flaws = new Map();
for (const entry of Object.values(report.vulnerabilities)) {
  for (const via of entry.via) if (typeof via === 'object') flaws.set(`${via.name} ${via.url}`, via);
}
const serious = [...flaws.values()].filter((f) => f.severity === 'high' || f.severity === 'critical');
const accepted = (f) => (ACCEPTED[f.name] || []).includes(String(f.url).split('/').pop());
const refused = serious.filter((f) => !accepted(f));
// an entry rated high whose flaw is not in the report is not something to wave through
const known = (name, seen = new Set()) => {
  if (seen.has(name)) return true;
  seen.add(name);
  const entry = report.vulnerabilities[name];
  return !!entry && entry.via.length > 0 && entry.via.every((v) => typeof v === 'object' || known(v, seen));
};
const unexplained = Object.values(report.vulnerabilities).filter((e) => ['high', 'critical'].includes(e.severity) && !known(e.name)).map((e) => e.name);

for (const f of serious.filter(accepted)) console.log(`accepted: ${f.name} (${f.severity}) ${f.title} ${f.url}`);
for (const name of Object.keys(ACCEPTED)) if (!serious.some((f) => f.name === name)) console.log(`No longer needed: remove ${name} from ACCEPTED in scripts/audit-gate.js`);
for (const f of refused) console.error(`REFUSED: ${f.name} (${f.severity}) ${f.title} ${f.url}`);
for (const name of unexplained) console.error(`REFUSED: ${name} is rated high or critical without a named flaw`);
if (refused.length || unexplained.length) process.exit(1);
console.log('Dependency audit passed: no other high or critical flaws.');
