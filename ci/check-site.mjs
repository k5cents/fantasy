// Static checks on a built _site/, for CI and `make check`. Nothing here runs a
// page: the modules touch `document` and fetch /data/ at load, so they are
// linked, not evaluated. What it catches is what has actually broken a page
// without breaking the build:
//
//   - a module importing a name another module no longer exports (the page
//     dies at load with a SyntaxError that `node --check` does not see, since
//     it checks one file at a time)
//   - an href/src in the built HTML pointing at a file the build didn't write
//   - archive JSON that doesn't parse
//
// /data/ and /api/ are skipped: they are written by the updater on the Pi and
// never exist in _site/. Links built in JS at view time aren't seen either.
//
// Run with --experimental-vm-modules (SourceTextModule is still behind it).

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";
import vm from "node:vm";

const SITE = resolve(process.argv[2] ?? "_site");
const LIVE = /^\/(data|api)\//;
const problems = [];

const walk = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const files = walk(SITE);
const rel = (p) => relative(SITE, p);
const bare = (u) => u.replace(/[?#].*$/, "");

// --- modules ----------------------------------------------------------------

const modules = new Map();
const moduleFor = (path) => {
  if (!modules.has(path)) {
    modules.set(path, new vm.SourceTextModule(readFileSync(path, "utf8"), {
      identifier: rel(path),
    }));
  }
  return modules.get(path);
};

for (const path of files.filter((f) => f.endsWith(".js") && f.includes("/assets/"))) {
  const mod = moduleFor(path);
  if (mod.status !== "unlinked") continue;  // already linked as someone's import
  try {
    await mod.link((spec, ref) => {
      const target = resolve(SITE, dirname(ref.identifier), bare(spec));
      if (!existsSync(target)) throw new Error(`${ref.identifier}: imports missing ${spec}`);
      return moduleFor(target);
    });
  } catch (e) {
    problems.push(`${rel(path)}: ${e.message}`);
  }
}

// --- links in the built HTML ------------------------------------------------

for (const page of files.filter((f) => f.endsWith(".html"))) {
  const html = readFileSync(page, "utf8");
  for (const [, url] of html.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
    if (/^(https?:|mailto:|#|data:)/.test(url) || LIVE.test(url)) continue;
    const path = bare(url);
    if (!path) continue;
    const target = path.startsWith("/") ? join(SITE, path) : resolve(dirname(page), path);
    const ok = existsSync(target) &&
      (!statSync(target).isDirectory() || existsSync(join(target, "index.html")));
    if (!ok) problems.push(`${rel(page)}: broken link ${url}`);
  }
}

// --- JSON -------------------------------------------------------------------

for (const path of files.filter((f) => f.endsWith(".json"))) {
  try { JSON.parse(readFileSync(path, "utf8")); }
  catch (e) { problems.push(`${rel(path)}: ${e.message}`); }
}

if (problems.length) {
  console.error(problems.join("\n"));
  console.error(`\n${problems.length} problem(s) in ${SITE}`);
  process.exit(1);
}
console.log(`ok: ${modules.size} modules linked, ${files.length} files checked`);
