#!/usr/bin/env node
// Fails when a relative link or an anchor in the Markdown docs points at something that is not
// there (#382). External links are not fetched: a site being down must not block a pull request.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const ROOTS = ['README.md', 'README.pt-BR.md', 'CLAUDE.md', 'docs', '.claude/context', '.claude/skills'];

function markdownFiles(path) {
  const full = join(root, path);
  if (!existsSync(full)) return [];
  if (statSync(full).isFile()) return full.endsWith('.md') ? [full] : [];
  return readdirSync(full).flatMap((name) => (name === 'node_modules' ? [] : markdownFiles(join(path, name))));
}

/** The text of a file without fenced code blocks and inline code, where a "[x](y)" is not a link. */
const prose = (text) => text.replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, '').replace(/`[^`\n]*`/g, '');

/** The anchor GitHub gives a heading: lower case, punctuation dropped, spaces to hyphens, repeats numbered. */
function anchors(text) {
  const seen = new Map();
  const out = new Set();
  for (const match of text.replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, '').matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const title = match[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_~]/g, (c) => (c === '_' ? '_' : ''));
    const slug = title.toLowerCase().replace(/[^\p{L}\p{N}\p{M} _-]/gu, '').replace(/ /g, '-');
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    out.add(count === 0 ? slug : `${slug}-${count}`);
  }
  for (const match of text.matchAll(/<a\s+(?:name|id)="([^"]+)"/g)) out.add(match[1]);
  return out;
}

const anchorCache = new Map();
const anchorsOf = (file) => {
  if (!anchorCache.has(file)) anchorCache.set(file, anchors(readFileSync(file, 'utf8')));
  return anchorCache.get(file);
};

const problems = [];
const files = ROOTS.flatMap(markdownFiles);
for (const file of files) {
  const text = prose(readFileSync(file, 'utf8'));
  const targets = [
    ...[...text.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map((m) => m[1]),
    ...[...text.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?\s*$/gm)].map((m) => m[1]),
  ];
  for (const target of targets) {
    if (/^(https?:|mailto:|tel:)/i.test(target)) continue;
    const [pathPart, hash] = target.split('#');
    let destination = file;
    if (pathPart) {
      destination = pathPart.startsWith('/') ? join(root, decodeURIComponent(pathPart)) : resolve(dirname(file), decodeURIComponent(pathPart));
      if (!existsSync(destination)) {
        problems.push(`${relative(root, file)}: "${target}" points at a file that does not exist`);
        continue;
      }
    }
    if (hash && destination.endsWith('.md') && statSync(destination).isFile() && !anchorsOf(destination).has(decodeURIComponent(hash).toLowerCase())) {
      problems.push(`${relative(root, file)}: "${target}" points at a heading that does not exist`);
    }
  }
}

if (problems.length > 0) {
  console.error(`Broken links in the docs (${problems.length}):\n` + problems.map((p) => `  - ${p}`).join('\n'));
  process.exit(1);
}
console.log(`Docs links: ${files.length} files checked, no broken link.`);
