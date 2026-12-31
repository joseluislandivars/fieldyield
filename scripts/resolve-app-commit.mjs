import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const repo = "joseluislandivars/fieldyield";
const root = process.cwd();

function gitHead() {
  if (!existsSync(path.join(root, ".git"))) return "";
  try {
    return execSync("git rev-parse HEAD", { encoding: "utf8", cwd: root }).trim();
  } catch {
    return "";
  }
}

function blobSha(bytes) {
  const header = Buffer.from(`blob ${bytes.length}\0`);
  return createHash("sha1").update(header).update(bytes).digest("hex");
}

function localBlob(filePath) {
  const full = path.join(root, filePath);
  if (!existsSync(full)) return "";
  return blobSha(readFileSync(full));
}

async function githubJson(url) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "fieldyield-build",
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub request failed (${response.status}).`);
  }
  return response.json();
}

async function treeMatches(sha) {
  const tree = await githubJson(`https://api.github.com/repos/${repo}/git/trees/${sha}?recursive=1`);
  if (tree.truncated) throw new Error("GitHub tree listing was truncated.");
  const blobs = (tree.tree ?? []).filter((entry) => entry.type === "blob");
  if (blobs.length === 0) return false;
  return blobs.every((entry) => localBlob(entry.path) === entry.sha);
}

async function fromGitHub() {
  const commits = await githubJson(`https://api.github.com/repos/${repo}/commits?sha=main&per_page=20`);
  for (const commit of commits) {
    if (await treeMatches(commit.sha)) return commit.sha;
  }
  return "";
}

async function resolveGitHub() {
  for (let attempt = 0; attempt < 5; attempt++) {
    const sha = await fromGitHub();
    if (sha) return sha;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return "";
}

const sha = gitHead() || await resolveGitHub();
if (!/^[0-9a-f]{40}$/.test(sha)) {
  throw new Error("Could not resolve the commit for this build.");
}
process.stdout.write(`${sha.slice(0, 7)}\n`);
