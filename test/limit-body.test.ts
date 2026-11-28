import { test } from 'node:test';
import assert from 'node:assert';
import { Readable } from 'node:stream';
import { readLimited } from '../src/limit-body.ts';

function fakeReq(chunks: Buffer[], headers: Record<string, string> = {}) {
  const req = Readable.from(chunks) as any;
  req.headers = headers;
  return req;
}

test('a declared Content-Length above the limit is rejected before the body is read', async () => {
  let read = false;
  const req = fakeReq([Buffer.alloc(10)], { 'content-length': '999' });
  req[Symbol.asyncIterator] = async function* () { read = true; yield Buffer.alloc(10); };
  const r = await readLimited(req, 100);
  assert.strictEqual('status' in r && r.status, 413);
  assert.strictEqual(read, false);
});

test('a body without Content-Length is counted as it arrives and stopped past the limit', async () => {
  const r = await readLimited(fakeReq([Buffer.alloc(80), Buffer.alloc(80)]), 100);
  assert.strictEqual('status' in r && r.status, 413);
  const ok = await readLimited(fakeReq([Buffer.from('{"a":1}')]), 100);
  assert.ok('buf' in ok);
  if ('buf' in ok) assert.strictEqual(ok.buf.toString(), '{"a":1}');
});
