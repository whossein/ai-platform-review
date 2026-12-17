import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const MAGIC = Buffer.from('AIREVIEW-BACKUP-1\n');
const LIMIT = 256 * 1024 * 1024;
function fail(message) { throw new Error(message); }

function explicitPath(value) {
  if (!value || !path.isAbsolute(value) || value.split(/[\\/]/).includes('..') ||
      path.normalize(value) !== value || value === path.parse(value).root) {
    fail('Use normalized absolute paths without traversal');
  }
  return value;
}

// Check every existing ancestor, including the final component.
async function checkPath(p, allowMissing = false) {
  const root = path.parse(p).root;
  let current = root;
  for (const part of p.slice(root.length).split(path.sep)) {
    current = path.join(current, part);
    let stat;
    try { stat = await fs.lstat(current); }
    catch (err) {
      if (allowMissing && err.code === 'ENOENT' && current === p) return null;
      throw err;
    }
    if (stat.isSymbolicLink()) fail('Symlinks are forbidden');
    if (current === p) return stat;
    if (!stat.isDirectory()) fail('Invalid parent directory');
  }
}

function keyFromEnv() {
  const hex = process.env.AI_REVIEW_BACKUP_KEY;
  if (!hex || !/^[a-fA-F0-9]{64}$/.test(hex)) {
    fail('AI_REVIEW_BACKUP_KEY must contain 64 hexadecimal characters');
  }
  return Buffer.from(hex, 'hex');
}

async function collect(dir) {
  const entries = [];
  let total = 0;
  async function walk(folder, prefix) {
    for (const name of (await fs.readdir(folder)).sort()) {
      if (name.includes('\\') || name === '.' || name === '..') fail('Unsupported filename');
      const relative = prefix ? prefix + '/' + name : name;
      const full = path.join(folder, name);
      const stat = await fs.lstat(full);
      if (stat.isSymbolicLink()) fail('Symlinks are forbidden');
      if (stat.isDirectory()) {
        entries.push({ path: relative, directory: true });
        await walk(full, relative);
      } else if (stat.isFile() && stat.nlink === 1) {
        total += stat.size;
        if (total > LIMIT) fail('Backup exceeds size limit');
        const file = await fs.open(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          const actual = await file.stat();
          if (actual.ino !== stat.ino || actual.dev !== stat.dev || !actual.isFile()) fail('File changed during backup');
          const data = await file.readFile();
          if (data.length !== stat.size) fail('File changed during backup');
          entries.push({ path: relative, data: data.toString('base64') });
        } finally { await file.close(); }
      } else fail('Only regular, singly linked files and directories are supported');
    }
  }
  await walk(dir, '');
  return entries;
}

function validate(entries) {
  if (!Array.isArray(entries)) fail('Invalid archive');
  const seen = new Set();
  let size = 0;
  for (const e of entries) {
    if (!e || typeof e.path !== 'string' || !e.path ||
        e.path.split('/').some(s => !s || s === '.' || s === '..' || /[\\:\x00]/.test(s)) ||
        seen.has(e.path)) fail('Invalid archive path');
    const parent = e.path.split('/').slice(0, -1).join('/');
    if (parent && !seen.has(parent + '/')) fail('Missing archive directory');
    if (e.directory === true) seen.add(e.path + '/');
    else {
      if (typeof e.data !== 'string' || Buffer.from(e.data, 'base64').toString('base64') !== e.data) fail('Invalid file data');
      size += Buffer.byteLength(e.data, 'base64');
    }
    if (seen.has(e.path)) fail('Duplicate archive path');
    seen.add(e.path);
    if (size > LIMIT) fail('Archive exceeds size limit');
  }
}

export async function run(action, sourceArg, destinationArg) {
  if (!['backup', 'restore'].includes(action)) fail('Expected backup or restore');
  const source = explicitPath(sourceArg);
  const destination = explicitPath(destinationArg);
  if (source === destination || destination.startsWith(source + path.sep)) fail('Destination must be outside source');
  const key = keyFromEnv();
  const sourceStat = await checkPath(source);
  if (await checkPath(destination, true)) fail('Destination already exists');
  if (action === 'backup') {
    if (!sourceStat.isDirectory() || path.basename(source) !== '.data') fail('Source must be a .data directory');
    const entries = await collect(source);
    validate(entries);
    const plain = Buffer.from(JSON.stringify(entries));
    if (plain.length > LIMIT * 2) fail('Archive exceeds size limit');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(MAGIC);
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const file = await fs.open(destination, 'wx', 0o600);
    try {
      await file.writeFile(Buffer.concat([MAGIC, iv, cipher.getAuthTag(), encrypted]));
      await file.sync();
    } catch (err) {
      await file.close();
      await fs.unlink(destination);
      throw err;
    }
    await file.close();
  } else {
    if (!sourceStat.isFile() || sourceStat.size > LIMIT * 2 + 128) fail('Invalid backup file');
    if (path.basename(destination) !== '.data') fail('Restore destination must be named .data');
    const bytes = await fs.readFile(source);
    if (!bytes.subarray(0, MAGIC.length).equals(MAGIC) || bytes.length < MAGIC.length + 28) fail('Invalid backup');
    const iv = bytes.subarray(MAGIC.length, MAGIC.length + 12);
    const tag = bytes.subarray(MAGIC.length + 12, MAGIC.length + 28);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(MAGIC);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(bytes.subarray(MAGIC.length + 28)), decipher.final()]);
    const entries = JSON.parse(plain.toString('utf8'));
    validate(entries);
    await fs.mkdir(destination, { mode: 0o700 });
    try {
      for (const entry of entries) {
        const target = path.join(destination, ...entry.path.split('/'));
        if (entry.directory) await fs.mkdir(target, { mode: 0o700 });
        else await fs.writeFile(target, Buffer.from(entry.data, 'base64'), { flag: 'wx', mode: 0o600 });
      }
    } catch (err) {
      await fs.rm(destination, { recursive: true, force: true });
      throw err;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 3) {
    console.error('Usage: node scripts/backup.mjs backup|restore ABSOLUTE_SOURCE ABSOLUTE_DESTINATION');
    process.exitCode = 1;
  } else {
    try { await run(...args); console.log('Completed'); }
    catch (err) { console.error(err.message); process.exitCode = 1; }
  }
}
