import { test } from 'node:test';
import assert from 'node:assert';

const s3 = await import('../src/s3.ts');

const base = {
  BACKUP_S3_ENDPOINT: 'https://storage.example',
  BACKUP_S3_BUCKET: 'quanty-backups',
  BACKUP_S3_ACCESS_KEY_ID: 'AKIAtestEXAMPLE',
  BACKUP_S3_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  BACKUP_S3_REGION: 'auto',
  BACKUP_S3_PREFIX: 'quanty',
};

test('S3 copy is unconfigured until endpoint, bucket and both keys are set, and a private endpoint is refused', () => {
  assert.strictEqual(s3.s3BackupConfig({}), null);
  assert.strictEqual(s3.s3BackupConfig({ BACKUP_S3_BUCKET: 'quanty-backups' }), null);
  assert.strictEqual(s3.s3BackupConfig({ ...base, BACKUP_S3_ENDPOINT: 'http://storage.example' }), null);
  assert.strictEqual(s3.s3BackupConfig({ ...base, BACKUP_S3_ENDPOINT: 'https://127.0.0.1' }), null);
  assert.strictEqual(s3.s3BackupConfig({ ...base, BACKUP_S3_ENDPOINT: 'https://169.254.169.254' }), null);
  assert.strictEqual(s3.s3BackupConfig({ ...base, BACKUP_S3_ENDPOINT: 'https://100.64.0.1' }), null);
  const cfg = s3.s3BackupConfig(base);
  assert.ok(cfg);
  assert.strictEqual(cfg?.endpoint, 'https://storage.example');
  assert.strictEqual(cfg?.prefix, 'quanty/');
  assert.strictEqual(cfg?.region, 'auto');
  assert.strictEqual(cfg?.host, 'storage.example');
});

test('SigV4 PUT is deterministic and covers the payload', () => {
  const cfg = s3.s3BackupConfig(base);
  assert.ok(cfg);
  const body = new Uint8Array(Buffer.from('quanty'));
  const now = new Date('2013-05-24T00:00:00.000Z');
  const a = s3.signS3Put(cfg!, '/quanty-backups/quanty/quanty-20130524-000000.db', body, now);
  const b = s3.signS3Put(cfg!, '/quanty-backups/quanty/quanty-20130524-000000.db', body, now);
  assert.strictEqual(a.authorization, b.authorization);
  assert.match(a.authorization, /^AWS4-HMAC-SHA256 Credential=AKIAtestEXAMPLE\/20130524\/auto\/s3\/aws4_request,/);
  assert.match(a.authorization, /SignedHeaders=content-length;content-type;host;x-amz-content-sha256;x-amz-date/);
  assert.strictEqual(a.stamp, '20130524T000000Z');
  assert.notStrictEqual(a.payloadHash, s3.signS3Put(cfg!, '/quanty-backups/quanty/quanty-20130524-000000.db', new Uint8Array([1]), now).payloadHash);
  assert.doesNotMatch(a.authorization, /wJalrXUtnFEMI/);
});
