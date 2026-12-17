import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { run } from './backup.mjs';

test('encrypted offline round trip and refusal checks', async () => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'review-backup-'));
  const previous = process.env.AI_REVIEW_BACKUP_KEY;
  process.env.AI_REVIEW_BACKUP_KEY = randomBytes(32).toString('hex');
  const data = path.join(root, '.data');
  const archive = path.join(root, 'archive.enc');
  const restoreParent = path.join(root, 'restored');
  const restored = path.join(restoreParent, '.data');
  try {
    await fs.mkdir(path.join(data, 'nested'), { recursive: true });
    await fs.mkdir(restoreParent);
    await fs.writeFile(path.join(data, 'nested', 'secret.json'), '{"secret":"synthetic"}');
    await run('backup', data, archive);
    assert.equal((await fs.readFile(archive)).includes(Buffer.from('synthetic')), false);
    await assert.rejects(run('backup', data, archive), /already exists/);
    await assert.rejects(run('backup', data, data + '/../archive'), /normalized/);
    await run('restore', archive, restored);
    assert.equal(await fs.readFile(path.join(restored, 'nested', 'secret.json'), 'utf8'), '{"secret":"synthetic"}');
    await assert.rejects(run('restore', archive, restored), /already exists/);
    await fs.symlink(data, path.join(root, 'link'));
    await assert.rejects(run('backup', path.join(root, 'link', '.data'), path.join(root, 'other')), /Symlinks/);
    await fs.symlink(archive, path.join(data, 'link'));
    await assert.rejects(run('backup', data, path.join(root, 'other')), /Symlinks/);
    await fs.unlink(path.join(data, 'link'));
    const damaged = await fs.readFile(archive);
    damaged[damaged.length - 1] ^= 1;
    await fs.writeFile(archive, damaged);
    await assert.rejects(run('restore', archive, path.join(root, '.data-new')));
    await fs.rm(restored, { recursive: true });
    await assert.rejects(run('restore', archive, restored));
    await assert.rejects(fs.stat(restored), { code: 'ENOENT' });
    delete process.env.AI_REVIEW_BACKUP_KEY;
    await assert.rejects(run('backup', data, path.join(root, 'other')), /AI_REVIEW_BACKUP_KEY/);
  } finally {
    if (previous === undefined) delete process.env.AI_REVIEW_BACKUP_KEY;
    else process.env.AI_REVIEW_BACKUP_KEY = previous;
    await fs.rm(root, { recursive: true, force: true });
  }
});
