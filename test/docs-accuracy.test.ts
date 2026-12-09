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
const releaseDoc = readFileSync(join(repoRoot, "docs/release.md"), "utf8");
const autoReleaseWorkflow = readFileSync(
  join(repoRoot, ".github/workflows/auto-release.yml"),
  "utf8",
);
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
function readSection(markdown: string, heading: string, label = "README"): string {
  const section = markdown
    .replace(/\r\n/g, "\n")
    .split(/^## /m)
    .find((part) => part.startsWith(`${heading}\n`));
  assert.ok(section, `${label} should include a "${heading}" section`);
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

/** Indent width of a YAML line, used to walk one block without a YAML parser. */
function yamlIndent(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * Names declared under `on.workflow_dispatch.inputs` of a workflow file.
 * Empty when the trigger has no `inputs:` block, which is what auto-release.yml ships today.
 */
function declaredDispatchInputs(workflow: string): string[] {
  const lines = workflow.replace(/\r\n/g, "\n").split("\n");
  const dispatchLine = lines.findIndex((line) => /^\s*workflow_dispatch\s*:/.test(line));
  if (dispatchLine < 0) return [];

  const dispatchIndent = yamlIndent(lines[dispatchLine]);
  const names: string[] = [];
  let inputsIndent = -1;
  let inputIndent = -1;

  for (let i = dispatchLine + 1; i < lines.length; i += 1) {
    const text = lines[i].trim();
    if (text === "" || text.startsWith("#")) continue;
    const indent = yamlIndent(lines[i]);

    if (inputsIndent < 0) {
      if (indent <= dispatchIndent) break; // left the workflow_dispatch block
      if (/^inputs\s*:/.test(text)) inputsIndent = indent;
      continue;
    }

    if (indent <= inputsIndent) break; // left the inputs block
    if (inputIndent < 0) inputIndent = indent;
    const key = /^([A-Za-z][A-Za-z0-9_-]*)\s*:/.exec(text);
    if (indent === inputIndent && key) names.push(key[1]);
  }

  return names;
}

/** `gh workflow run <file> <args>` commands a document shows, fenced or inline. */
function readDispatchCommands(markdown: string): { file: string; args: string }[] {
  const fenced = [...markdown.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((block) => block[1]);
  const inline = [...markdown.matchAll(/`([^`\n]+)`/g)].map((span) => span[1]);
  const commands: { file: string; args: string }[] = [];
  for (const text of [...fenced, ...inline]) {
    for (const line of text.split("\n")) {
      const command = /gh workflow run\s+(\S+)(.*)$/.exec(line);
      if (command) commands.push({ file: command[1], args: command[2] });
    }
  }
  return commands;
}

/** workflow_dispatch input names a document tells the reader to give auto-release.yml. */
function documentedDispatchInputs(markdown: string): string[] {
  // Normalize line endings once: `.*$` cannot cross a `\r`, so a CRLF document would otherwise
  // hide every command from the two line-based scans below.
  const text = markdown.replace(/\r\n/g, "\n");
  const names = new Set<string>();

  for (const command of readDispatchCommands(text)) {
    if (!command.file.endsWith("auto-release.yml")) continue;
    const flags = /(?:^|\s)(?:-f|-F|--field|--raw-field)\s+([A-Za-z][A-Za-z0-9_-]*)\s*=/g;
    for (const flag of command.args.matchAll(flags)) names.add(flag[1]);
  }

  const prose = [
    /`([A-Za-z][A-Za-z0-9_-]*)`\s+(?:checked|input|toggle|checkbox)\b/g,
    /\bwith\s+`([A-Za-z][A-Za-z0-9_-]*)`\s+(?:checked|set|enabled|ticked)\b/g,
    /\binputs\.([A-Za-z][A-Za-z0-9_-]*)/g,
  ];
  for (const line of text.split("\n")) {
    // Prose about another workflow's inputs (publish.yml takes `ref`) is not a claim about auto-release.yml.
    const workflows = [...line.matchAll(/([A-Za-z0-9_.-]+\.ya?ml)/g)].map((match) => match[1]);
    if (workflows.length > 0 && !workflows.some((file) => file.endsWith("auto-release.yml"))) continue;
    for (const pattern of prose) {
      for (const match of line.matchAll(pattern)) names.add(match[1]);
    }
  }

  return [...names];
}

test("release docs name only the dispatch inputs auto-release.yml declares", () => {
  const declared = declaredDispatchInputs(autoReleaseWorkflow);
  const documents = [
    ["README.md", readme],
    ["docs/release.md", releaseDoc],
  ] as const;

  for (const [label, doc] of documents) {
    for (const name of documentedDispatchInputs(doc)) {
      assert.ok(
        declared.includes(name),
        `${label} tells maintainers to pass the workflow_dispatch input \`${name}\`, but .github/workflows/auto-release.yml does not declare it`,
      );
    }
  }

  for (const name of declared) {
    assert.ok(
      documents.some(([, doc]) => documentedDispatchInputs(doc).includes(name)),
      `.github/workflows/auto-release.yml declares the workflow_dispatch input \`${name}\`, but neither release document mentions it`,
    );
  }
});

test("the dispatch-input guard reads every gh workflow run field flag", () => {
  // `gh workflow run` takes -f/--raw-field (string) and -F/--field (typed) input flags; a doc may
  // use any of them, so each form must be read as naming an input.
  for (const flag of ["-f", "-F", "--field", "--raw-field"]) {
    const doc = "`gh workflow run auto-release.yml --ref main " + flag + " undeclared_input=true`";
    assert.deepEqual(
      documentedDispatchInputs(doc),
      ["undeclared_input"],
      `the guard should read \`${flag}\` as naming a workflow_dispatch input`,
    );
  }

  // A CRLF document must be read exactly like an LF one; `.*$` cannot cross a `\r`.
  const crlf = [
    "```bash",
    "gh workflow run auto-release.yml --raw-field undeclared_input=true",
    "```",
  ].join("\r\n");
  assert.deepEqual(
    documentedDispatchInputs(crlf),
    ["undeclared_input"],
    "a CRLF document should still be read",
  );
});

test("release docs describe the dispatch auto-release.yml actually offers", () => {
  const publish = readSection(releaseDoc, "Publish", "docs/release.md");
  assert.match(
    publish,
    /gh workflow run auto-release\.yml --ref main/,
    "docs/release.md should give the dispatch command for auto-release.yml",
  );
  assert.match(publish, /refs\/heads\/main/, "docs/release.md should state the main-branch precondition");
  assert.match(publish, /fetch-depth: 0/, "docs/release.md should state the full-history checkout precondition");
  assert.match(publish, /MAJOR\.MINOR\.PATCH/, "docs/release.md should state the stable semver precondition");
  assert.match(publish, /v<version>` tag exists yet/, "docs/release.md should state the missing-tag precondition");
  assert.match(
    readSection(readme, "Release"),
    /gh workflow run auto-release\.yml --ref main/,
    "README Release should name the same dispatch command",
  );
});
