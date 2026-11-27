/**
 * main.ts — makefun-x-reposts-02 entry program.
 *
 * Job: copy this repository's POSTS.json, byte for byte, into the output
 * directory the harness points at (MAKEFUN_OUTPUT_DIR, falling back to
 * /output). The house reads /output/POSTS.json, looks up every X post it
 * names, and scores the entry from those posts' public counts. Nothing
 * else this program could write would count, so it does exactly this one
 * copy — but it validates the file's shape first, so a malformed entry
 * fails loudly here instead of silently scoring zero later.
 *
 * Decision record — how to move the bytes:
 *
 * 1. fs.copyFile (kernel-side copy, one call):
 *    + Shortest path from source to destination; the bytes never pass
 *      through user space, so the copy is byte-exact by construction.
 *    - It copies whatever is on disk without looking at it: a POSTS.json
 *      that is truncated, not JSON, or the wrong shape would be handed
 *      to the scorer as-is and only fail at the gate, with no message
 *      from us. The copy primitive is right; using it alone is not.
 *
 * 2. Read + JSON.parse + validate, then write the original bytes:
 *    + The file is checked against the contract the gate enforces
 *      (a JSON object whose "posts" is an array of 1–15 strings)
 *      before anything is written; a bad file exits non-zero with a
 *      clear stderr message. Writing back the exact buffer that was
 *      read — never a re-serialised object — keeps the copy
 *      byte-for-byte identical (key order, spacing and all).
 *    - One extra read of a file that is at most a few hundred bytes;
 *      irrelevant at this size.
 *
 * 3. Streaming copy (createReadStream -> pipeline -> createWriteStream):
 *    + Constant memory for arbitrarily large files.
 *    - POSTS.json is capped by the gate at 16 KiB and ours is 69 bytes;
 *      streaming buys nothing and adds moving parts (backpressure,
 *      partial-write cleanup) that can only hurt determinism.
 *
 * Chosen: approach 2 — read once, validate the parsed shape, write the
 * untouched buffer. It fits the grader's world: the pinned Node 22
 * image runs this file on a read-only root filesystem, /output is a
 * mount point (so the output directory may be created if absent but
 * must never be removed or recreated), there is no network, and the
 * run must be deterministic — same input bytes, same output bytes,
 * same exit code, every time.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const POSTS_FILE = "POSTS.json";
const MAX_POSTS = 15;

function fail(message: string): never {
  process.stderr.write(`main.ts: error: ${message}\n`);
  process.exit(1);
}

/** Directories to look for POSTS.json in, most specific first. */
function candidateDirs(): string[] {
  const dirs: string[] = [];
  // The directory this script itself lives in (the bot/repo root).
  try {
    dirs.push(dirname(fileURLToPath(import.meta.url)));
  } catch {
    // import.meta unavailable — the remaining candidates still apply.
  }
  // The harness may name the bot directory explicitly.
  const botDir = process.env.MAKEFUN_BOT_DIR;
  if (botDir) dirs.push(resolve(botDir));
  // Wherever the program was launched from.
  dirs.push(process.cwd());
  // The script path as invoked, as a last resort.
  const invoked = process.argv[1];
  if (invoked) dirs.push(dirname(resolve(invoked)));
  return [...new Set(dirs)];
}

function findPostsFile(): string {
  for (const dir of candidateDirs()) {
    const candidate = join(dir, POSTS_FILE);
    if (existsSync(candidate)) return candidate;
  }
  return fail(
    `POSTS.json not found (looked in: ${candidateDirs().join(", ")})`,
  );
}

/** Enforce the gate's shape: an object with "posts", 1–15 strings. */
function validatePosts(data: Buffer): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data.toString("utf8"));
  } catch (err) {
    fail(`POSTS.json is not valid JSON: ${(err as Error).message}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    fail('POSTS.json must be a JSON object like {"posts": [...]}');
  }
  const posts = (parsed as { posts?: unknown }).posts;
  if (!Array.isArray(posts)) {
    fail('POSTS.json must carry a "posts" array');
  }
  if (posts.length < 1 || posts.length > MAX_POSTS) {
    fail(`POSTS.json must name 1 to ${MAX_POSTS} posts, got ${posts.length}`);
  }
  for (const post of posts) {
    if (typeof post !== "string" || post.length === 0) {
      fail("every entry in POSTS.json's \"posts\" must be a non-empty string");
    }
  }
}

function main(): void {
  const source = findPostsFile();
  const data = readFileSync(source);
  validatePosts(data);

  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  // /output is a mount point: create it if missing, never remove it.
  mkdirSync(outDir, { recursive: true });
  const target = join(outDir, POSTS_FILE);
  writeFileSync(target, data);

  // Read the copy back and compare: a short write onto a mounted output
  // directory must not pass silently — the scorer trusts these bytes.
  const written = readFileSync(target);
  if (!written.equals(data)) {
    fail(
      `copy verification failed: ${target} differs from ${source} ` +
        `(${written.length} bytes written, ${data.length} expected)`,
    );
  }
}

main();
