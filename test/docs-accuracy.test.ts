import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { defaultConfig } from "../src/config.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
  version: string;
  files: string[];
};
const packageVersion = pkg.version;
const packageFiles = pkg.files;
const readme = readFileSync(join(repoRoot, "README.md"), "utf8");
const usageDoc = readFileSync(join(repoRoot, "docs/usage.md"), "utf8");
const changelog = readFileSync(join(repoRoot, "CHANGELOG.md"), "utf8");

test("README version pin matches package.json", () => {
  const pin = `pi install npm:pi-weighted-model-router@${packageVersion}`;
  assert.match(
    readme,
    new RegExp(pin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    `README should document the current npm pin: ${pin}`,
  );
});

test("CHANGELOG documents the current package version", () => {
  assert.match(
    changelog,
    new RegExp(`^## \\[${packageVersion.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]`, "m"),
    `CHANGELOG should include a release section for ${packageVersion}`,
  );
});

/** Extract one level-2 section so assertions cannot pass on text from another section. */
function readSection(markdown: string, heading: string): string {
  const section = markdown
    .replace(/\r\n/g, "\n")
    .split(/^## /m)
    .find((part) => part.startsWith(`${heading}\n`));
  assert.ok(section, `README should include a "${heading}" section`);
  return section;
}

/** Extract one level-3 subsection of docs/usage.md so assertions stay inside one command's docs. */
function readSubsection(markdown: string, heading: string): string {
  const subsection = markdown
    .replace(/\r\n/g, "\n")
    .split(/^### /m)
    .find((part) => part.startsWith(`${heading}\n`));
  assert.ok(subsection, `docs/usage.md should include a "${heading}" subsection`);
  return subsection.split(/^## /m)[0];
}

test("usage status section states the UTC ledger day boundary", () => {
  const status = readSubsection(usageDoc, "Status");
  assert.match(
    status,
    /`today` is the UTC calendar date/,
    "docs/usage.md should state that the status day key is the UTC calendar date",
  );
  assert.match(
    status,
    /rolls over at 00:00 UTC, which is 09:00 JST/,
    "docs/usage.md should give the concrete rollover instant for a non-UTC zone",
  );
});

test("README quick start uses the current install and command flow", () => {
  const quickStart = readSection(readme, "Quick start");
  assert.match(quickStart, /pi install npm:pi-weighted-model-router\npi/);
  const configureIndex = quickStart.indexOf("/model-router:configure");
  const statusIndex = quickStart.indexOf("/model-router:status");
  assert.ok(configureIndex >= 0, "Quick start should run /model-router:configure");
  assert.ok(
    statusIndex > configureIndex,
    "Quick start should run /model-router:status after /model-router:configure",
  );
});

test("usage example entries match default config placeholders", () => {
  const entries = defaultConfig().pools.main.entries;
  for (const entry of entries) {
    assert.match(
      usageDoc,
      new RegExp(`"provider": "${entry.provider.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`),
      `docs/usage.md should document the default placeholder provider "${entry.provider}"`,
    );
    if (entry.label) {
      assert.match(
        usageDoc,
        new RegExp(`"label": "${entry.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`),
        `docs/usage.md should document the default placeholder label "${entry.label}"`,
      );
    }
  }
  assert.doesNotMatch(
    usageDoc,
    /another-provider/,
    "docs/usage.md should not reference stale provider id another-provider",
  );
  assert.doesNotMatch(
    usageDoc,
    /Primary GPT-5\.5|Secondary GPT-5\.5/,
    "docs/usage.md should not reference stale primary/secondary example labels",
  );
});

test("legacy command docs do not claim a one-release support window", () => {
  for (const [label, doc] of [
    ["README.md", readme],
    ["docs/usage.md", usageDoc],
    ["CHANGELOG.md", changelog],
  ] as const) {
    assert.doesNotMatch(
      doc,
      /for one release/i,
      `${label} should not describe legacy commands as limited to one release`,
    );
  }

  for (const [label, doc] of [
    ["README.md", readme],
    ["docs/usage.md", usageDoc],
  ] as const) {
    assert.match(
      doc,
      /Legacy `\/model-router`[\s\S]*?`\/model-router next`[\s\S]*?deprecated aliases/i,
      `${label} should identify both legacy commands as deprecated aliases`,
    );
  }
});

test("CHANGELOG keeps preamble above Unreleased", () => {
  const unreleasedIndex = changelog.indexOf("## Unreleased");
  assert.ok(unreleasedIndex >= 0, "CHANGELOG should include an Unreleased section");

  const preamble = changelog.slice(0, unreleasedIndex);
  assert.match(preamble, /Keep a Changelog/);
  assert.match(preamble, /Semantic Versioning/);

  const unreleasedBody = changelog
    .slice(unreleasedIndex)
    .replace(/^## Unreleased\s*/m, "")
    .split(/^## /m)[0]
    .trim();
  assert.equal(
    unreleasedBody,
    "",
    "Unreleased must stay empty until the next release notes land",
  );
});

/** Normalise a path so `docs`, `docs/` and `./docs/` compare equal. */
function normalizePath(path: string): string {
  return path.replace(/^\.\//, "").replace(/\/+$/, "");
}

/** True when a package.json `files` entry ships `path`; a directory entry covers everything under it. */
function shipsPath(path: string): boolean {
  const target = normalizePath(path);
  const matches = (pattern: string) =>
    pattern === target || target.startsWith(`${pattern}/`);
  const included = packageFiles.some(
    (entry) => !entry.startsWith("!") && matches(normalizePath(entry)),
  );
  const excluded = packageFiles.some(
    (entry) => entry.startsWith("!") && matches(normalizePath(entry.slice(1))),
  );
  return included && !excluded;
}

/** Read the `| \`path\` | purpose |` rows of a markdown table. */
function readTablePaths(section: string): string[] {
  return [...section.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map((row) => row[1]);
}

/** Every relative `docs/...` path the README links to, without its anchor. */
function readLinkedDocsPaths(markdown: string): string[] {
  return [...new Set(
    [...markdown.matchAll(/\]\((docs\/[^)\s#]+)/g)].map((link) => link[1]),
  )];
}

test("package contents table matches the packed npm files list", () => {
  const rows = readTablePaths(readSection(readme, "Package contents"));
  assert.ok(
    rows.length > 0,
    'README "Package contents" should list the paths that ship',
  );

  for (const row of rows) {
    assert.ok(
      shipsPath(row),
      `README "Package contents" lists \`${row}\`, but package.json "files" does not ship it`,
    );
  }

  for (const entry of packageFiles) {
    if (entry.startsWith("!")) continue;
    assert.ok(
      rows.some((row) => normalizePath(row) === normalizePath(entry)),
      `package.json "files" ships \`${entry}\`, but README "Package contents" does not document it`,
    );
  }

  const linked = readLinkedDocsPaths(readme);
  assert.ok(linked.length > 0, "README should link at least one docs/ path");
  for (const path of linked) {
    assert.ok(
      shipsPath(path),
      `README links \`${path}\`, but package.json "files" does not ship it, so the link is dead on npmjs.com`,
    );
  }
});
