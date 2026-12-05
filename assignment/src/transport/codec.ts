import type { Envelope, MessageType } from '../shared/types/envelope';

/** Maximum payload size per TCP frame (4 MB, docs/08-protocol.md §8.1). */
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;

const VALID_MESSAGE_TYPES: ReadonlySet<MessageType> = new Set<MessageType>([
  'RequestVote',
  'RequestVoteReply',
  'AppendEntries',
  'AppendEntriesReply',
  'Forward',
  'ForwardReply',
  'WhoIsGM',
  'WhoIsGMReply',
  'StatsPrepare',
  'StatsPrepareReply',
  'StatsDecision',
  'StatsDecisionReply',
]);

/** Base error for framing, JSON parsing, or envelope validation failures. */
export class CodecError extends Error {
  readonly partialFrames: Envelope[];

  constructor(message: string, partialFrames: Envelope[] = []) {
    super(message);
    this.name = 'CodecError';
    this.partialFrames = partialFrames;
  }
}

/** Error thrown when an encoded or incoming frame exceeds MAX_FRAME_BYTES. */
export class FrameTooLargeError extends CodecError {
  readonly byteLength: number;
  readonly maxBytes: number;

  constructor(byteLength: number, maxBytes: number = MAX_FRAME_BYTES, partialFrames: Envelope[] = []) {
    super(`Frame size ${byteLength} bytes exceeds limit of ${maxBytes} bytes`, partialFrames);
    this.name = 'FrameTooLargeError';
    this.byteLength = byteLength;
    this.maxBytes = maxBytes;
  }
}

/** Encodes Envelope objects into length-prefixed UTF-8 JSON frames. */
export class LengthPrefixCodec {
  /** Serializes an Envelope with a 4-byte unsigned big-endian byte length prefix. */
  encode(env: Envelope): Buffer {
    const json = JSON.stringify(env);
    if (typeof json !== 'string' || json.length === 0) {
      throw new CodecError('Failed to serialize envelope to non-empty JSON');
    }

    const body = Buffer.from(json, 'utf8');
    if (body.length > MAX_FRAME_BYTES) {
      throw new FrameTooLargeError(body.length, MAX_FRAME_BYTES);
    }

    const frame = Buffer.allocUnsafe(4 + body.length);
    frame.writeUInt32BE(body.length, 0);
    body.copy(frame, 4);
    return frame;
  }
}

/** Streaming decoder for `[uint32BE length][UTF-8 JSON]` TCP frames. */
export class LengthPrefixDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  /** Appends an incoming byte chunk and returns all complete decoded envelopes in order. */
  push(chunk: Buffer): Envelope[] {
    if (chunk.length === 0 && this.buffer.length === 0) {
      return [];
    }

    const working =
      this.buffer.length === 0
        ? chunk
        : chunk.length === 0
          ? this.buffer
          : Buffer.concat([this.buffer, chunk]);

    const frames: Envelope[] = [];
    let offset = 0;

    while (working.length - offset >= 4) {
      const frameLength = working.readUInt32BE(offset);
      if (frameLength > 0 && frameLength <= MAX_FRAME_BYTES && working.length - offset < 4 + frameLength) {
        break;
      }

      try {
        if (frameLength === 0) {
          throw new CodecError('Frame length must be greater than 0', frames);
        }
        if (frameLength > MAX_FRAME_BYTES) {
          throw new FrameTooLargeError(frameLength, MAX_FRAME_BYTES, frames);
        }

        const frameEnd = offset + 4 + frameLength;
        const rawJson = working.subarray(offset + 4, frameEnd).toString('utf8');
        frames.push(validateEnvelope(parseJson(rawJson)));
        offset = frameEnd;
      } catch (err) {
        this.buffer = Buffer.alloc(0);
        if (frames.length > 0 && err instanceof CodecError && !(err instanceof FrameTooLargeError)) {
          throw new CodecError(err.message, frames);
        }
        throw err;
      }
    }

    this.buffer = offset < working.length ? Buffer.from(working.subarray(offset)) : Buffer.alloc(0);
    return frames;
  }

  /** Clears any buffered partial frame bytes. */
  reset(): void {
    this.buffer = Buffer.alloc(0);
  }
}

export { LengthPrefixDecoder as Decoder };

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new CodecError(`Malformed JSON frame: ${(err as Error).message}`);
  }
}

function validateEnvelope(value: unknown): Envelope {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CodecError('Invalid envelope: expected JSON object');
  }

  const record = value as Record<string, unknown>;
  if (typeof record.type !== 'string' || !VALID_MESSAGE_TYPES.has(record.type as MessageType)) {
    throw new CodecError('Invalid envelope: missing or invalid "type"');
  }
  if (typeof record.term !== 'number' || !Number.isFinite(record.term)) {
    throw new CodecError('Invalid envelope: missing or invalid "term"');
  }
  if (typeof record.lamport !== 'number' || !Number.isFinite(record.lamport)) {
    throw new CodecError('Invalid envelope: missing or invalid "lamport"');
  }
  if (typeof record.senderId !== 'number' || !Number.isFinite(record.senderId)) {
    throw new CodecError('Invalid envelope: missing or invalid "senderId"');
  }
  if (typeof record.requestId !== 'string') {
    throw new CodecError('Invalid envelope: missing or invalid "requestId"');
  }
  if (!Object.prototype.hasOwnProperty.call(record, 'payload')) {
    throw new CodecError('Invalid envelope: missing "payload"');
  }
  if (record.replyTo !== undefined && typeof record.replyTo !== 'string') {
    throw new CodecError('Invalid envelope: invalid "replyTo"');
  }
  if (
    record.vclock !== undefined &&
    (!Array.isArray(record.vclock) || !record.vclock.every((n) => typeof n === 'number' && Number.isFinite(n)))
  ) {
    throw new CodecError('Invalid envelope: invalid "vclock"');
  }

  return record as unknown as Envelope;
}
