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

test('URL style: Railway bucket hosts default to virtual-hosted, others to path; env overrides', () => {
  const rw = s3.s3BackupConfig({ ...base, BACKUP_S3_ENDPOINT: 'https://t3.storageapi.dev' })!;
  assert.strictEqual(rw.urlStyle, 'virtual');
  assert.deepStrictEqual(s3.s3Target(rw, 'quanty/quanty-20260101-000000.db'), { host: 'quanty-backups.t3.storageapi.dev', path: '/quanty/quanty-20260101-000000.db' });
  assert.deepStrictEqual(s3.s3Target(rw, ''), { host: 'quanty-backups.t3.storageapi.dev', path: '/' });
  const other = s3.s3BackupConfig(base)!;
  assert.strictEqual(other.urlStyle, 'path');
  assert.deepStrictEqual(s3.s3Target(other, 'a/b.db'), { host: 'storage.example', path: '/quanty-backups/a/b.db' });
  assert.strictEqual(s3.s3BackupConfig({ ...base, BACKUP_S3_ENDPOINT: 'https://t3.storageapi.dev', BACKUP_S3_URL_STYLE: 'path' })!.urlStyle, 'path');
  assert.strictEqual(s3.s3BackupConfig({ ...base, BACKUP_S3_URL_STYLE: 'virtual' })!.urlStyle, 'virtual');
});

test('ListObjectsV2 parsing and rotation plan keep the newest per kind and never touch foreign keys', () => {
  const xml = `<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>tok</NextContinuationToken>
    <Contents><Key>quanty/quanty-20260101-030000.db</Key><Size>10</Size><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>
    <Contents><Key>quanty/a&amp;b.txt</Key><Size>1</Size></Contents></ListBucketResult>`;
  const p = s3.parseListObjects(xml);
  assert.strictEqual(p.next, 'tok');
  assert.deepStrictEqual(p.objects.map(o => o.key), ['quanty/quanty-20260101-030000.db', 'quanty/a&b.txt']);
  const objs = [
    ...[1, 2, 3, 4, 5].map(d => ({ key: `quanty/quanty-2026010${d}-030000.db`, size: 1, lastModified: '' })),
    ...[1, 2, 3].map(d => ({ key: `quanty/quanty-manual-2026010${d}-120000.db`, size: 1, lastModified: '' })),
    { key: 'quanty/other.db', size: 1, lastModified: '' },
    { key: 'elsewhere/quanty-20200101-000000.db', size: 1, lastModified: '' },
  ];
  const del = s3.planS3Rotation(objs, 'quanty/', 3, 1);
  assert.deepStrictEqual(del.sort(), ['quanty/quanty-20260101-030000.db', 'quanty/quanty-20260102-030000.db', 'quanty/quanty-manual-20260101-120000.db', 'quanty/quanty-manual-20260102-120000.db'].sort());
  assert.ok(!s3.planS3Rotation(objs, 'quanty/', 1, 1, 'quanty/quanty-20260101-030000.db').includes('quanty/quanty-20260101-030000.db'));
});

test('signS3 covers the query string and the virtual host', () => {
  const cfg = s3.s3BackupConfig({ ...base, BACKUP_S3_ENDPOINT: 'https://t3.storageapi.dev' })!;
  const now = new Date('2026-01-01T00:00:00Z');
  const a = s3.signS3(cfg, 'GET', 'quanty-backups.t3.storageapi.dev', '/', { 'list-type': '2', prefix: 'quanty/' }, new Uint8Array(), now);
  const b = s3.signS3(cfg, 'GET', 'quanty-backups.t3.storageapi.dev', '/', { 'list-type': '2', prefix: 'other/' }, new Uint8Array(), now);
  assert.notStrictEqual(a.authorization, b.authorization);
  assert.match(a.authorization, /SignedHeaders=host;x-amz-content-sha256;x-amz-date/);
  assert.strictEqual(s3.canonicalQuery({ b: '1', a: 'x y/' }), 'a=x%20y%2F&b=1');
});

test('s3Lookup answers in the shape Node asks for: array with { all: true }, (address, family) otherwise; private answers refused', async () => {
  const fake = (async () => [{ address: '8.8.8.8', family: 4 }]) as any;
  const got = (opts: unknown, resolve = fake) => new Promise<any[]>(r => s3.s3Lookup('b.t3.storageapi.dev', opts, (...a) => r(a), resolve));
  assert.deepStrictEqual(await got({ all: true }), [null, [{ address: '8.8.8.8', family: 4 }]]);
  assert.deepStrictEqual(await got({}), [null, '8.8.8.8', 4]);
  const priv = (async () => [{ address: '10.0.0.5', family: 4 }]) as any;
  const blocked = await got({ all: true }, priv);
  assert.strictEqual(blocked[0].code, 'EBLOCKED');
});
