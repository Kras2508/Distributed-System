import type { Envelope } from '../../../src/shared/types/envelope';
import {
  CodecError,
  Decoder,
  FrameTooLargeError,
  LengthPrefixCodec,
  LengthPrefixDecoder,
  MAX_FRAME_BYTES,
} from '../../../src/transport/codec';

function makeEnvelope(overrides: Partial<Envelope> = {}): Envelope {
  return {
    type: 'RequestVote',
    term: 3,
    lamport: 12,
    senderId: 1,
    requestId: '1-42',
    payload: { candidateId: 1, lastLogTerm: 2, lastLogOffset: 5 },
    ...overrides,
  };
}

function rawFrame(body: Buffer | string): Buffer {
  const payload = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  const buf = Buffer.allocUnsafe(4 + payload.length);
  buf.writeUInt32BE(payload.length, 0);
  payload.copy(buf, 4);
  return buf;
}

describe('UT-M1-01 LengthPrefixCodec & LengthPrefixDecoder', () => {
  it('UT-M1-01 round-trips a single frame including multi-byte UTF-8 characters', () => {
    const codec = new LengthPrefixCodec();
    const decoder = new LengthPrefixDecoder();
    const env = makeEnvelope({
      type: 'Forward',
      requestId: '2-7',
      replyTo: '2-6',
      vclock: [1, 2, 0],
      payload: { name: 'Tiếng Việt có dấu 🐺🌕' },
    });

    const frame = codec.encode(env);
    const declaredBytes = frame.readUInt32BE(0);
    const bodyBytes = frame.subarray(4);

    expect(declaredBytes).toBe(bodyBytes.length);
    expect(declaredBytes).toBeGreaterThan(bodyBytes.toString('utf8').length);
    expect(decoder.push(frame)).toEqual([env]);
  });

  it('UT-M1-01 decodes multiple frames delivered in a single chunk in order', () => {
    const codec = new LengthPrefixCodec();
    const decoder = new Decoder();
    const first = makeEnvelope({ type: 'RequestVote', lamport: 1, requestId: '1-1' });
    const second = makeEnvelope({ type: 'AppendEntries', lamport: 2, requestId: '1-2', payload: { entries: [] } });
    const third = makeEnvelope({ type: 'WhoIsGM', lamport: 3, requestId: '1-3', payload: {} });

    const combined = Buffer.concat([codec.encode(first), codec.encode(second), codec.encode(third)]);
    const decoded = decoder.push(combined);

    expect(decoded).toEqual([first, second, third]);
  });

  it('UT-M1-01 reassembles frames split mid-header and mid-body across push calls', () => {
    const codec = new LengthPrefixCodec();
    const decoder = new LengthPrefixDecoder();
    const first = makeEnvelope({ requestId: '1-10', payload: { text: 'split-frame-alpha' } });
    const second = makeEnvelope({ requestId: '1-11', payload: { text: 'split-frame-beta' } });
    const combined = Buffer.concat([codec.encode(first), codec.encode(second)]);

    // Split first frame header into 2 + 2 bytes, then mid-body into next frame
    const p1 = combined.subarray(0, 2);
    const p2 = combined.subarray(2, 4);
    const firstEnd = 4 + combined.readUInt32BE(0);
    const midFirstBody = 4 + Math.floor((firstEnd - 4) / 2);
    const p3 = combined.subarray(4, midFirstBody);
    const p4 = combined.subarray(midFirstBody, firstEnd + 3);
    const p5 = combined.subarray(firstEnd + 3);

    expect(decoder.push(Buffer.alloc(0))).toEqual([]);
    expect(decoder.push(p1)).toEqual([]);
    expect(decoder.push(p2)).toEqual([]);
    expect(decoder.push(p3)).toEqual([]);
    expect(decoder.push(Buffer.alloc(0))).toEqual([]);
    expect(decoder.push(p4)).toEqual([first]);
    expect(decoder.push(p5)).toEqual([second]);
  });

  it('UT-M1-01 rejects frames larger than 4 MB on encode and push', () => {
    const codec = new LengthPrefixCodec();
    const decoder = new LengthPrefixDecoder();
    const oversized = makeEnvelope({ payload: { blob: 'x'.repeat(MAX_FRAME_BYTES) } });

    expect(() => codec.encode(oversized)).toThrow(FrameTooLargeError);
    expect(() => codec.encode(oversized)).toThrow(CodecError);

    const badHeader = Buffer.allocUnsafe(4);
    badHeader.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
    expect(() => decoder.push(badHeader)).toThrow(FrameTooLargeError);

    // Corrupt state was cleared so subsequent valid frames decode normally
    const valid = makeEnvelope({ requestId: '1-99' });
    expect(decoder.push(codec.encode(valid))).toEqual([valid]);
  });

  it('UT-M1-01 rejects non-serializable input on encode and zero-length frames on push', () => {
    const codec = new LengthPrefixCodec();
    const decoder = new LengthPrefixDecoder();

    expect(() => codec.encode(undefined as unknown as Envelope)).toThrow(CodecError);

    const zeroHeader = Buffer.alloc(4, 0);
    expect(() => decoder.push(zeroHeader)).toThrow(CodecError);

    const valid = makeEnvelope({ requestId: '1-100' });
    expect(decoder.push(codec.encode(valid))).toEqual([valid]);
  });

  it('UT-M1-01 marks only a broken length prefix (0 or > 4 MB) as desync; a bad frame body is not, and keeps its neighbours', () => {
    const codec = new LengthPrefixCodec();
    const good = makeEnvelope({ requestId: '1-200' });
    const caught = (chunk: Buffer): CodecError => {
      try {
        new LengthPrefixDecoder().push(chunk);
      } catch (err) {
        return err as CodecError;
      }
      throw new Error('push did not throw');
    };

    const zero = caught(Buffer.concat([codec.encode(good), Buffer.alloc(4, 0), Buffer.from('rest')]));
    expect(zero.message).toBe('Frame length must be greater than 0');
    expect(zero.desync).toBe(true);
    expect(zero.partialFrames).toEqual([good]);

    const tooLarge = Buffer.alloc(4);
    tooLarge.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
    expect(caught(tooLarge).desync).toBe(true);

    const badBody = caught(Buffer.concat([codec.encode(good), rawFrame('{broken'), codec.encode(good)]));
    expect(badBody.desync).toBe(false);
    expect(badBody.partialFrames).toEqual([good, good]);
  });

  it('UT-M1-01 rejects malformed JSON and invalid Envelope shapes on push', () => {
    const decoder = new LengthPrefixDecoder();
    const codec = new LengthPrefixCodec();

    expect(() => decoder.push(rawFrame('{broken-json'))).toThrow(CodecError);

    const invalidShapes: unknown[] = [
      null,
      [],
      'string-not-object',
      { term: 1, lamport: 1, senderId: 1, requestId: '1-1', payload: {} },
      { type: '', term: 1, lamport: 1, senderId: 1, requestId: '1-1', payload: {} },
      { type: 'UnknownMessageType', term: 1, lamport: 1, senderId: 1, requestId: '1-1', payload: {} },
      { type: 'RequestVote', term: '1', lamport: 1, senderId: 1, requestId: '1-1', payload: {} },
      { type: 'RequestVote', term: 1, lamport: null, senderId: 1, requestId: '1-1', payload: {} },
      { type: 'RequestVote', term: 1, lamport: 1, senderId: '1', requestId: '1-1', payload: {} },
      { type: 'RequestVote', term: 1, lamport: 1, senderId: 1, requestId: 123, payload: {} },
      { type: 'RequestVote', term: 1, lamport: 1, senderId: 1, requestId: '1-1' },
      { type: 'RequestVote', term: 1, lamport: 1, senderId: 1, requestId: '1-1', replyTo: 99, payload: {} },
      { type: 'RequestVote', term: 1, lamport: 1, senderId: 1, requestId: '1-1', replyTo: null, payload: {} },
      { type: 'RequestVote', term: 1, lamport: 1, senderId: 1, requestId: '1-1', vclock: '1,2', payload: {} },
      { type: 'RequestVote', term: 1, lamport: 1, senderId: 1, requestId: '1-1', vclock: [1, '2'], payload: {} },
      { type: 'RequestVote', term: 1, lamport: 1, senderId: 1, requestId: '1-1', vclock: [1, null], payload: {} },
    ];

    for (const shape of invalidShapes) {
      expect(() => decoder.push(rawFrame(JSON.stringify(shape)))).toThrow(CodecError);
    }

    // Verify reset clears partial buffered state
    const partial = codec.encode(makeEnvelope()).subarray(0, 6);
    expect(decoder.push(partial)).toEqual([]);
    decoder.reset();
    const fresh = makeEnvelope({ requestId: '1-200' });
    expect(decoder.push(codec.encode(fresh))).toEqual([fresh]);
  });

  it('UT-M1-01 preserves partialFrames and trailing frames on mid-chunk body error', () => {
    const codec = new LengthPrefixCodec();
    const decoder = new LengthPrefixDecoder();
    const validA = makeEnvelope({ requestId: '1-301', payload: { seq: 'A' } });
    const validC = makeEnvelope({ requestId: '1-303', payload: { seq: 'C' } });
    const validD = makeEnvelope({ requestId: '1-304', payload: { seq: 'D' } });

    const chunk = Buffer.concat([codec.encode(validA), rawFrame('{broken-json'), codec.encode(validC)]);
    let caught: unknown;
    try {
      decoder.push(chunk);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(CodecError);
    expect((caught as CodecError).partialFrames).toEqual([validA, validC]);

    // Trailing validC was returned in partialFrames, leaving buffer empty for validD
    expect(decoder.push(codec.encode(validD))).toEqual([validD]);

    // FrameTooLargeError mid-chunk is a framing desync: preserves partialFrames and clears buffer
    const overHeader = Buffer.allocUnsafe(4);
    overHeader.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
    let tooLargeErr: unknown;
    try {
      decoder.push(Buffer.concat([codec.encode(validA), overHeader, codec.encode(validC)]));
    } catch (err) {
      tooLargeErr = err;
    }
    expect(tooLargeErr).toBeInstanceOf(FrameTooLargeError);
    expect((tooLargeErr as FrameTooLargeError).partialFrames).toEqual([validA]);
    expect(decoder.push(codec.encode(validD))).toEqual([validD]);
  });

  it('UT-M1-01 handles split-chunk bad headers and split-chunk corrupt body with non-empty buffer', () => {
    const codec = new LengthPrefixCodec();
    const decoder = new LengthPrefixDecoder();
    const validA = makeEnvelope({ requestId: '1-401', payload: { seq: 'A' } });
    const validC = makeEnvelope({ requestId: '1-403', payload: { seq: 'C' } });
    const validD = makeEnvelope({ requestId: '1-404', payload: { seq: 'D' } });

    // Test A1: 2+2 byte split on oversized header
    const overHeader = Buffer.allocUnsafe(4);
    overHeader.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
    expect(decoder.push(overHeader.subarray(0, 2))).toEqual([]);
    expect(() => decoder.push(overHeader.subarray(2))).toThrow(FrameTooLargeError);
    expect(decoder.push(codec.encode(validD))).toEqual([validD]);

    // Test A2: 2+2 byte split on zero-length header
    const zeroHeader = Buffer.alloc(4, 0);
    expect(decoder.push(zeroHeader.subarray(0, 2))).toEqual([]);
    expect(() => decoder.push(zeroHeader.subarray(2))).toThrow(CodecError);
    expect(decoder.push(codec.encode(validD))).toEqual([validD]);

    // Test B: split [validA][corruptJsonB][validC] across chunks
    const corruptB = rawFrame('{broken-json');
    const splitPoint = Math.floor(corruptB.length / 2);
    const chunk1 = Buffer.concat([codec.encode(validA), corruptB.subarray(0, splitPoint)]);
    const chunk2 = Buffer.concat([corruptB.subarray(splitPoint), codec.encode(validC)]);

    expect(decoder.push(chunk1)).toEqual([validA]);
    let splitErr: unknown;
    try {
      decoder.push(chunk2);
    } catch (err) {
      splitErr = err;
    }
    expect(splitErr).toBeInstanceOf(CodecError);
    expect((splitErr as CodecError).partialFrames).toEqual([validC]);
    expect(decoder.push(codec.encode(validD))).toEqual([validD]);
  });

  it('UT-M1-01 preserves first body error, multiple trailing frames, and trailing incomplete bytes', () => {
    const codec = new LengthPrefixCodec();
    const decoder = new LengthPrefixDecoder();
    const validA = makeEnvelope({ requestId: '1-501', payload: { seq: 'A' } });
    const validD = makeEnvelope({ requestId: '1-504', payload: { seq: 'D' } });
    const validE = makeEnvelope({ requestId: '1-505', payload: { seq: 'E' } });
    const encodedE = codec.encode(validE);
    const splitE = Math.floor(encodedE.length / 2);

    const chunk = Buffer.concat([
      codec.encode(validA),
      rawFrame('{broken-json'),
      rawFrame(JSON.stringify({ type: 'UnknownType' })),
      codec.encode(validD),
      encodedE.subarray(0, splitE),
    ]);

    let caught: unknown;
    try {
      decoder.push(chunk);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(CodecError);
    expect((caught as CodecError).message).toContain('Malformed JSON frame');
    expect((caught as CodecError).partialFrames).toEqual([validA, validD]);
    expect(decoder.push(encodedE.subarray(splitE))).toEqual([validE]);
  });

  it('UT-M1-01 accepts an envelope of exact MAX_FRAME_BYTES and rejects MAX_FRAME_BYTES + 1', () => {
    const codec = new LengthPrefixCodec();
    const decoder = new LengthPrefixDecoder();
    const base = makeEnvelope({ payload: { blob: '' } });
    const overhead = Buffer.byteLength(JSON.stringify(base), 'utf8');
    const exactPadLength = MAX_FRAME_BYTES - overhead;

    const exactEnv = makeEnvelope({ payload: { blob: 'x'.repeat(exactPadLength) } });
    expect(Buffer.byteLength(JSON.stringify(exactEnv), 'utf8')).toBe(MAX_FRAME_BYTES);

    const encoded = codec.encode(exactEnv);
    expect(encoded.readUInt32BE(0)).toBe(MAX_FRAME_BYTES);
    expect(decoder.push(encoded)).toEqual([exactEnv]);

    const oversizedByOne = makeEnvelope({ payload: { blob: 'x'.repeat(exactPadLength + 1) } });
    expect(Buffer.byteLength(JSON.stringify(oversizedByOne), 'utf8')).toBe(MAX_FRAME_BYTES + 1);
    expect(() => codec.encode(oversizedByOne)).toThrow(FrameTooLargeError);

    const overHeader = Buffer.allocUnsafe(4);
    overHeader.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
    expect(() => decoder.push(overHeader)).toThrow(FrameTooLargeError);
  });
});
