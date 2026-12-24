import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('pipeline.json includes Distribute stage with approvalRequired', async () => {
  const pipeline = JSON.parse(await readFile(path.join(root, 'pipeline.json'), 'utf8'));
  const stage = pipeline.stages.find(s => s.id === 'Distribute' || s.id === 'distribute-episode');
  assert.ok(stage, 'Distribute stage must exist in pipeline.json');
  assert.equal(stage.approvalRequired, true, 'Distribute stage must require human approval');
});

test('requirements.json declares social publisher provider without secrets', async () => {
  const reqs = JSON.parse(await readFile(path.join(root, 'requirements.json'), 'utf8'));
  const provider = reqs.providers.find(p => (p.name || p.id || '').toLowerCase().includes('social') || (p.name || '').includes('Social Publisher'));
  assert.ok(provider, 'Social Publisher must be declared under providers');
  assert.equal(provider.optional, true, 'Publisher should be optional for local renders');
  const envVars = provider.environmentVariables || (provider.environmentVariable ? [provider.environmentVariable] : []) || provider.env || [];
  assert.ok(envVars.includes('BUFFER_API_KEY'));
});

test('publish.mjs validates inputs and executes cleanly in --dry-run mode', () => {
  const stdout = execFileSync('node', [
    'runtime/publish.mjs',
    '--dry-run',
    'inputs/distribution.json',
    'goldens/davids-cookies.mp4'
  ], { cwd: root, encoding: 'utf8' });

  assert.match(stdout, /\[DRY-RUN\] Validated distribution package/);
  assert.match(stdout, /YOUTUBE: Ready for dispatch/);
  assert.match(stdout, /INSTAGRAM: Ready for dispatch/);
  assert.match(stdout, /TWITTER: Ready for dispatch/);
  assert.match(stdout, /TIKTOK: Ready for dispatch/);
});

test('publish.mjs rejects missing media file', () => {
  assert.throws(() => {
    execFileSync('node', [
      'runtime/publish.mjs',
      'inputs/distribution.json',
      'outputs/non-existent.mp4'
    ], { cwd: root, encoding: 'utf8' });
  }, /Media file not found/);
});

test('publish.mjs enforces platform character constraints', async () => {
  const tempConfigPath = path.join(root, 'inputs/test-invalid-dist.json');
  const base = JSON.parse(await readFile(path.join(root, 'inputs/distribution.json'), 'utf8'));
  base.platforms.twitter.text = 'A'.repeat(300); // Exceeds 280

  await writeFile(tempConfigPath, JSON.stringify(base, null, 2));

  try {
    assert.throws(() => {
      execFileSync('node', [
        'runtime/publish.mjs',
        '--dry-run',
        'inputs/test-invalid-dist.json',
        'goldens/davids-cookies.mp4'
      ], { cwd: root, encoding: 'utf8' });
    }, /Twitter\/X text exceeds 280 characters/);
  } finally {
    if (existsSync(tempConfigPath)) {
      await unlink(tempConfigPath);
    }
  }
});

test('publish.mjs records ready-to-post and never claims a post, even with BUFFER_API_KEY set', async () => {
  const receiptPath = path.join(root, 'goldens/davids-cookies.mp4.distribution.json');
  if (existsSync(receiptPath)) {
    await unlink(receiptPath);
  }

  try {
    const stdout = execFileSync('node', [
      'runtime/publish.mjs',
      'inputs/distribution.json',
      'goldens/davids-cookies.mp4'
    ], { 
      cwd: root, 
      encoding: 'utf8',
      env: { ...process.env, BUFFER_API_KEY: 'test-key-not-real' }
    });

    assert.match(stdout, /NOT POSTED/);
    assert.ok(existsSync(receiptPath), 'Distribution receipt must be created');
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    assert.equal(receipt.status, 'ready-to-post');
    assert.equal(receipt.posted, false);
    assert.equal(receipt.mediaSha256, '82061eb1f0a610bc2eaeff1a637173e71d27c4062c271fda9dd8f398c47e5f13');
  } finally {
    if (existsSync(receiptPath)) {
      await unlink(receiptPath);
    }
  }
});
