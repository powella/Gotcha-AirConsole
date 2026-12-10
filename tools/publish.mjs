// Build the exact IIS deploy set for andrewmaricel.com/apps/gotcha.
//
// The live host serves fixed filenames, so a browser that cached last week's
// screen.js keeps running it until the URL changes. A publish copies only the
// files the game serves and appends ?v=<stamp>-<hash> to every script,
// stylesheet, module import and the index.html redirect.
//
//   npm run publish
//   node tools/publish.mjs --out build/gotcha
//
// The token starts with the hand-maintained BUILD stamp in screen/screen.js so
// a URL can be matched against the build line on the TV; the short content
// hash means an edited file always gets a new URL even if the stamp was not
// bumped that time.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCREEN_SCRIPT = 'screen/screen.js';

// Exactly what the game loads. tools/, checks/, fonts/ (the font is inlined in
// the stylesheets) and server.js stay out of the upload.
const DEPLOY_SET = [
  'index.html',
  'screen.html',
  'controller.html',
  'screen/screen.js',
  'screen/style.css',
  'controller/controller.js',
  'controller/preview.js',
  'controller/style.css',
  'shared/board.js',
  'shared/bots.js',
  'shared/cards.js',
  'shared/config.js',
  'shared/engine.js',
  'shared/rules.js',
  'shared/seats.js',
  'shared/stats.js',
];

const USAGE = `Usage: node tools/publish.mjs [--out <folder>]

Copies the deploy set into <folder> (default: dist/) with cache-busted URLs,
then checks that no unversioned script or stylesheet reference is left behind.

  --out, -o   output folder inside the project
  --help, -h  show this message
`;

function fail(message) {
  console.error('publish: ' + message);
  process.exit(1);
}

function parseArgs(argv) {
  const options = { outDir: 'dist' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' || arg === '-o') {
      const value = argv[++i];
      if (!value) fail(arg + ' needs a folder');
      options.outDir = value;
    } else if (arg === '--help' || arg === '-h') {
      process.stdout.write(USAGE);
      process.exit(0);
    } else {
      fail('unknown argument "' + arg + '" (try --help)');
    }
  }
  return options;
}

function readStamp(source) {
  const match = /const BUILD = ['"]([^'"]+)['"]/.exec(source);
  if (!match || !match[1].trim()) {
    fail(SCREEN_SCRIPT + ' has no BUILD stamp. Add e.g. const BUILD = \'2026-11-29 series\';');
  }
  return match[1].trim();
}

function stampToken(stamp, files) {
  const slug = stamp.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'build';
  const digest = crypto.createHash('sha256');
  for (const file of files) {
    digest.update(file.rel);
    digest.update('\0');
    digest.update(file.data);
  }
  return slug + '-' + digest.digest('hex').slice(0, 8);
}

function versionLocalAssets(html, token) {
  return html.replace(
    /(\s(?:href|src)=)(["'])(\.{1,2}\/[^"'?#]+\.(?:css|js))\2/g,
    (_all, lead, quote, url) => lead + quote + url + '?v=' + token + quote,
  );
}

// index.html is a meta redirect, so its target carries the token too: the
// screen page (and everything it loads) is then a fresh URL after a publish.
function versionMetaRefresh(html, token) {
  return html.replace(
    /(<meta\b[^>]*http-equiv=["']refresh["'][^>]*content=["'][^"']*?\burl=)(\.{1,2}\/[^"'?#\s]+)/i,
    (_all, lead, url) => lead + url + '?v=' + token,
  );
}

// The screen and phone scripts import shared modules by relative path. Without
// the token those imports resolve to the exact URL the browser cached last
// week, which would mix a fresh screen.js with a stale engine.
function versionModuleImports(source, token) {
  const versioned = source
    .replace(
      /(\bfrom\s*)(["'])(\.{1,2}\/[^"'?#]+\.js)\2/g,
      (_all, lead, quote, url) => lead + quote + url + '?v=' + token + quote,
    )
    .replace(
      /(\bimport\s*\(\s*)(["'])(\.{1,2}\/[^"'?#]+\.js)\2/g,
      (_all, lead, quote, url) => lead + quote + url + '?v=' + token + quote,
    );
  return versioned.replace(
    /(\bimport\s*)(["'])(\.{1,2}\/[^"'?#]+\.js)\2/g,
    (_all, lead, quote, url) => lead + quote + url + '?v=' + token + quote,
  );
}

function publishedContent(rel, data, token) {
  const text = data.toString('utf8');
  if (rel.endsWith('.html')) {
    return Buffer.from(versionMetaRefresh(versionLocalAssets(text, token), token));
  }
  if (rel.endsWith('.js')) {
    return Buffer.from(versionModuleImports(text, token));
  }
  return data;
}

// Nothing in the output may still point at an unversioned script or stylesheet:
// a miss here would silently reintroduce the stale-file bug this script exists
// to stop.
function checkOutput(outDir, token) {
  const problems = [];
  const htmlRef = /\s(?:href|src)=["'](\.{1,2}\/[^"']+)["']/g;
  const moduleRef = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)(["'])(\.{1,2}\/[^"']+\.js)\1/g;

  return (async () => {
    for (const rel of DEPLOY_SET) {
      let text;
      try {
        text = await fs.readFile(path.join(outDir, rel), 'utf8');
      } catch {
        problems.push(rel + ': missing from the publish folder');
        continue;
      }
      if (rel.endsWith('.html')) {
        for (const match of text.matchAll(htmlRef)) {
          const url = match[1];
          if (/\.(?:css|js)$/.test(url)) problems.push(rel + ': ' + url + ' has no ?v=');
        }
        if (rel === 'index.html' && !text.includes('screen.html?v=' + token)) {
          problems.push('index.html: the meta redirect does not point at the versioned screen');
        }
      }
      if (rel.endsWith('.js')) {
        for (const match of text.matchAll(moduleRef)) {
          if (!match[2].includes('?v=')) problems.push(rel + ': import ' + match[2] + ' has no ?v=');
        }
      }
    }
    return problems;
  })();
}

// Walk the published pages the way a browser would and make sure every local
// file they reach was actually copied. A module added to shared/ but forgotten
// in DEPLOY_SET then fails here instead of as a 404 on the TV.
async function checkReferences(outDir) {
  const problems = [];
  const seen = new Set();
  const queue = ['index.html', 'screen.html', 'controller.html'].map((rel) => path.join(outDir, rel));

  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);

    let text;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch {
      problems.push(path.relative(outDir, file) + ': referenced but not published');
      continue;
    }

    const refs = [];
    if (file.endsWith('.html')) {
      for (const match of text.matchAll(/(?:href|src)="([^"]+)"/g)) refs.push(match[1]);
      for (const match of text.matchAll(/content="0;\s*url=([^"]+)"/g)) refs.push(match[1]);
    } else if (file.endsWith('.js')) {
      for (const match of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)) refs.push(match[1]);
    }

    for (const ref of refs) {
      if (/^(?:data:|https?:|#)/.test(ref)) continue;
      const base = 'https://publish.invalid/' + path.relative(outDir, file).split(path.sep).join('/');
      const target = path.join(outDir, decodeURIComponent(new URL(ref, base).pathname));
      if (!target.startsWith(outDir + path.sep)) continue;
      if (!/\.(?:html|css|js)$/.test(target)) continue;
      queue.push(target);
    }
  }

  return problems;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(ROOT, options.outDir);
  if (outDir === ROOT || !outDir.startsWith(ROOT + path.sep)) {
    fail('--out must be a folder inside the project (not the project itself)');
  }

  const files = [];
  for (const rel of DEPLOY_SET) {
    try {
      files.push({ rel, data: await fs.readFile(path.join(ROOT, rel)) });
    } catch {
      fail('missing file: ' + rel);
    }
  }

  const stamp = readStamp(files.find((file) => file.rel === SCREEN_SCRIPT).data.toString('utf8'));
  const token = stampToken(stamp, files);

  await fs.rm(outDir, { recursive: true, force: true });
  for (const rel of DEPLOY_SET) {
    const source = files.find((file) => file.rel === rel);
    const target = path.join(outDir, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, publishedContent(rel, source.data, token));
  }

  const problems = [
    ...(await checkOutput(outDir, token)),
    ...(await checkReferences(outDir)),
  ];
  if (problems.length) fail('the published folder has problems:\n  ' + problems.join('\n  '));

  let bytes = 0;
  for (const rel of DEPLOY_SET) {
    bytes += (await fs.stat(path.join(outDir, rel))).size;
  }

  const shown = path.relative(ROOT, outDir) || '.';
  console.log('publish: build stamp  ' + stamp);
  console.log('publish: cache token  ' + token);
  console.log('publish: ' + DEPLOY_SET.length + ' files, ' + Math.round(bytes / 1024) + ' KB -> ' + shown + '/');
  console.log('publish: every local file the pages reference is present');
  for (const rel of DEPLOY_SET) {
    const size = (await fs.stat(path.join(outDir, rel))).size;
    console.log('  ' + rel.padEnd(26) + String(Math.round(size / 1024)) + ' KB');
  }
  console.log('');
  console.log('Upload everything inside ' + shown + '/ to /apps/gotcha/ and nothing else.');
  console.log('The URLs change with the stamp, so phones and TVs pick the new files up.');
}

await main();
