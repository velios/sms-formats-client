#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { isBankFormatFilePath } from "../src/domain/format";
import type { PullRequestChangedFile } from "../src/domain/pull-request-workspace";
import {
  buildBankInventory,
  type SourceChangeRecord,
} from "../src/features/bank-inventory/core";
import {
  buildPromptPackage,
  PROMPT_PRESETS,
  type PromptPackageFile,
} from "../src/features/prompt-package/core";

const REPOSITORY = "zenmoney/sms-formats";
const CONTENT_DIR = join(import.meta.dir, "..", "src", "content");
const DOCUMENT_NAMES = [
  "cookbook.md",
  "format-rules.md",
  "regex-snippets.toml",
];

interface PullRequest {
  number: number;
  html_url: string;
}

function fail(message: string): never {
  process.stderr.write(`build-prompt: ${message}\n`);
  process.exit(1);
}

function run(command: string[]): string {
  const result = Bun.spawnSync(command);
  if (result.exitCode !== 0) {
    fail(`${command.join(" ")}\n${result.stderr.toString()}`);
  }
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(result.stdout);
}

const { values } = parseArgs({
  options: {
    branch: { type: "string" },
    pr: { type: "string" },
    clone: { type: "string" },
    out: { type: "string" },
    preset: { type: "string", default: "fixChanged" },
  },
});
if (!(values.clone && values.out && (values.branch || values.pr))) {
  fail("usage: --clone <dir> --out <dir> (--branch <head> | --pr <number>)");
}
const clone = resolve(values.clone);
const outDir = resolve(values.out);
const preset = PROMPT_PRESETS.find(({ key }) => key === values.preset);
if (!preset) {
  fail(`unknown preset ${values.preset}`);
}

function findPullRequest(): PullRequest | undefined {
  if (values.pr) {
    return JSON.parse(
      run([
        "flocktory-read",
        "github",
        `repos/${REPOSITORY}/pulls/${values.pr}`,
      ]),
    ) as PullRequest;
  }
  const owner = REPOSITORY.split("/")[0];
  const query = `head=${owner}:${values.branch}&state=open`;
  const pullRequests = JSON.parse(
    run(["flocktory-read", "github", `repos/${REPOSITORY}/pulls?${query}`]),
  ) as PullRequest[];
  return pullRequests[0];
}

function git(...args: string[]): string {
  return run(["git", "-C", clone, ...args]);
}

function listChanges(base: string, head: string): SourceChangeRecord[] {
  const kinds: Record<string, PullRequestChangedFile["kind"]> = {
    A: "add",
    D: "delete",
  };
  const fields = git("diff", "--no-renames", "--name-status", "-z", base, head)
    .split("\0")
    .filter(Boolean);
  const changes: SourceChangeRecord[] = [];
  for (let index = 0; index < fields.length; index += 2) {
    changes.push({
      path: fields[index + 1] ?? "",
      kind: kinds[fields[index] ?? ""] ?? "modify",
    });
  }
  return changes;
}

const pullRequest = findPullRequest();
if (!pullRequest) {
  console.log(`status: no-pr (${values.branch})`);
  process.exit(0);
}

const headRef = `refs/prompt-package/${pullRequest.number}`;
git(
  "fetch",
  "--quiet",
  "origin",
  "+refs/heads/main:refs/remotes/origin/main",
  `+refs/pull/${pullRequest.number}/head:${headRef}`,
);
const head = git("rev-parse", headRef).trim();
const base = git("merge-base", "origin/main", head).trim();
const changes = listChanges(base, head);

const bankPaths = [
  ...new Set(
    changes
      .filter(({ path }) => path.startsWith("src/"))
      .map(({ path }) => path.split("/").slice(0, 2).join("/")),
  ),
];
const bankPath = bankPaths[0];
if (!bankPath || bankPaths.length > 1) {
  fail(`expected one changed bank, got: ${bankPaths.join(", ") || "none"}`);
}

console.log(`pr: #${pullRequest.number} ${pullRequest.html_url}`);
console.log(`head: ${head}`);
const outFile = join(
  outDir,
  `pr-${pullRequest.number}-${head.slice(0, 10)}-${base.slice(0, 10)}-${preset.key}.md`,
);

function listTree(revision: string): string[] {
  return git(
    "ls-tree",
    "-r",
    "-z",
    "--name-only",
    revision,
    "--",
    `${bankPath}/`,
  )
    .split("\0")
    .filter(Boolean);
}

const headPaths = listTree(head);
const basePaths = new Set(listTree(base));
const inventory = buildBankInventory({
  bankPath,
  sendersPath: `${bankPath}/senders.txt`,
  remoteFormatFiles: headPaths.filter((path) =>
    isBankFormatFilePath(path, bankPath),
  ),
  remoteFilePaths: headPaths,
  draftPaths: [],
  localChanges: [],
  sourceChanges: changes,
});

function readLayer(revision: string, paths: string[]): PromptPackageFile[] {
  return paths.map((path) => ({
    path,
    content: git("show", `${revision}:${path}`),
  }));
}

const deleted = [...inventory.recordsByPath.values()].filter(
  ({ fileClass, source }) =>
    fileClass !== "unsupported" && source === "deleted",
);
const documents = await Promise.all(
  DOCUMENT_NAMES.map(async (name) => ({
    name,
    content: await Bun.file(join(CONTENT_DIR, name)).text(),
  })),
);
const { text, summary } = buildPromptPackage({
  bankName: bankPath.replace(/^src\//, "").replace(/_\d+$/, ""),
  bankPath,
  layers: {
    main: readLayer(
      base,
      inventory.mainLayerPaths.filter((path) => basePaths.has(path)),
    ),
    pr: [
      ...readLayer(head, inventory.prLayerPaths),
      ...deleted.map(({ path }) => ({ path, content: null })),
    ],
    draft: [],
  },
  documents,
  task: preset.task,
  skipped: [],
});

if (existsSync(outFile) && readFileSync(outFile, "utf8") === text) {
  console.log(`status: unchanged\nprompt: ${outFile}`);
  process.exit(0);
}
mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, text);

console.log(`status: built\nprompt: ${outFile}`);
console.log(`size: ${summary.bytes} bytes, ~${summary.estimatedTokens} tokens`);
console.log("changes:");
for (const { path, kind } of changes) {
  console.log(`  ${kind}: ${path}`);
}
console.log(text.match(/<intersections>[\s\S]*?\n<\/intersections>/)?.[0]);
