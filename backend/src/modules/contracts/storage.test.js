import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { magicMime } from './routes.js';

describe('private document content validation', () => {
  it('recognizes PDF/JPEG/PNG signatures, not browser MIME claims', () => {
    assert.equal(magicMime(Buffer.from('%PDF-1.7\n')), 'application/pdf');
    assert.equal(magicMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
    assert.equal(magicMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
    assert.equal(magicMime(Buffer.from('not really a pdf')), null);
  });
});