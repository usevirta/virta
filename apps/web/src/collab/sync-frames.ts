import * as Y from "yjs";

/**
 * Largest sync frame the client sends: below the lowest message limit the collab server can be
 * configured with (`COLLAB_MAX_MESSAGE_BYTES`, at least 64 KiB), so a frame is never refused for
 * its size.
 */
export const MAX_SYNC_FRAME_BYTES = 32 * 1024;

// Hocuspocus message type of sync messages, and y-protocols sync message types with content.
const MESSAGE_SYNC = 0;
const SYNC_STEP_2 = 1;
const SYNC_UPDATE = 2;

// Upper bound of a varint (numbers below 2^35), and of the headers around an update's structs.
const MAX_VARINT_BYTES = 5;
const UPDATE_HEADER_BYTES = 2 * MAX_VARINT_BYTES;
const GROUP_HEADER_BYTES = 3 * MAX_VARINT_BYTES;

function writeVarUint(out: number[], value: number): void {
  let rest = value;
  while (rest > 0x7f) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result;
}

const varUint = (value: number) => {
  const out: number[] = [];
  writeVarUint(out, value);
  return Uint8Array.from(out);
};

class Reader {
  offset = 0;
  constructor(private readonly data: Uint8Array) {}

  varUint(): number {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = this.data[this.offset];
      if (byte === undefined) throw new RangeError("Truncated message");
      this.offset += 1;
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) return value;
      scale *= 0x80;
    }
  }

  bytes(): Uint8Array {
    const length = this.varUint();
    if (this.offset + length > this.data.byteLength) throw new RangeError("Truncated message");
    const bytes = this.data.subarray(this.offset, this.offset + length);
    this.offset += length;
    return bytes;
  }
}

type Struct = Y.Item | Y.GC | Y.Skip;
type DeleteSet = ReturnType<typeof Y.decodeUpdate>["ds"];
type DeleteRange = { clock: number; len: number };

/** One struct, or a part of an item, encoded on its own (update format v1). */
type Part = { client: number; clock: number; length: number; bytes: Uint8Array };

function encodePart(struct: Struct): Part {
  const encoder = new Y.UpdateEncoderV1();
  struct.write(encoder, 0);
  const { client, clock } = struct.id;
  return { client, clock, length: struct.length, bytes: encoder.toUint8Array() };
}

/** Splits an item in two at `at`, the way Yjs splits items, without touching the original. */
function splitItem(item: Y.Item, at: number): [Y.Item, Y.Item] {
  const leftContent = item.content.copy();
  const rightContent = leftContent.splice(at);
  const { client, clock } = item.id;
  const left = new Y.Item(
    item.id,
    null,
    item.origin,
    null,
    item.rightOrigin,
    item.parent,
    item.parentSub,
    leftContent,
  );
  const right = new Y.Item(
    Y.createID(client, clock + at),
    null,
    Y.createID(client, clock + at - 1),
    null,
    item.rightOrigin,
    item.parent,
    item.parentSub,
    rightContent,
  );
  return [left, right];
}

/** Where to halve an item: never between the two halves of a surrogate pair. */
function middle(item: Y.Item): number {
  const at = Math.floor(item.length / 2);
  if (!(item.content instanceof Y.ContentString)) return at;
  const code = item.content.str.charCodeAt(at - 1);
  return code >= 0xd800 && code <= 0xdbff ? at + 1 : at;
}

/**
 * The parts of a struct, each encoded in at most `budget` bytes when possible: an item with more
 * than one element (text, list values, deleted content) is halved until its parts fit. A single
 * element larger than the budget (one embedded value) cannot be split and stays whole.
 */
function partsOf(struct: Struct, budget: number): Part[] {
  const part = encodePart(struct);
  if (part.bytes.byteLength <= budget || !(struct instanceof Y.Item) || struct.length < 2) {
    return [part];
  }
  const at = middle(struct);
  if (at <= 0 || at >= struct.length) return [part];
  return splitItem(struct, at).flatMap((half) => partsOf(half, budget));
}

type Group = { client: number; clock: number; end: number; parts: Uint8Array[] };

function encodeStructs(groups: Group[]): Uint8Array {
  const out: Uint8Array[] = [varUint(groups.length)];
  for (const group of groups) {
    out.push(varUint(group.parts.length), varUint(group.client), varUint(group.clock));
    out.push(...group.parts);
  }
  // No deletions: they follow in their own updates.
  out.push(varUint(0));
  return concat(out);
}

function encodeDeletions(clients: [number, DeleteRange[]][]): Uint8Array {
  const out: number[] = [];
  writeVarUint(out, 0);
  writeVarUint(out, clients.length);
  for (const [client, items] of clients) {
    writeVarUint(out, client);
    writeVarUint(out, items.length);
    for (const { clock, len } of items) {
      writeVarUint(out, clock);
      writeVarUint(out, len);
    }
  }
  return Uint8Array.from(out);
}

/** Updates carrying the delete set of an update, each within `maxBytes`. */
function deletionUpdates(ds: DeleteSet, maxBytes: number): Uint8Array[] {
  // A range is two varints, and so is the header of a client's ranges.
  const RANGE_BYTES = 2 * MAX_VARINT_BYTES;
  const updates: Uint8Array[] = [];
  let clients: [number, DeleteRange[]][] = [];
  let size = UPDATE_HEADER_BYTES;
  for (const [client, ranges] of ds.clients) {
    for (const range of ranges) {
      let last = clients.at(-1);
      if (clients.length > 0 && size + RANGE_BYTES * (last?.[0] === client ? 1 : 2) > maxBytes) {
        updates.push(encodeDeletions(clients));
        clients = [];
        size = UPDATE_HEADER_BYTES;
        last = undefined;
      }
      if (last?.[0] === client) {
        last[1].push(range);
        size += RANGE_BYTES;
      } else {
        clients.push([client, [range]]);
        size += 2 * RANGE_BYTES;
      }
    }
  }
  if (clients.length > 0) updates.push(encodeDeletions(clients));
  return updates;
}

/**
 * Splits a Yjs update (format v1) into updates of at most `maxBytes` that, applied in order, have
 * the same effect: structs in order, then the deletions. An update within the limit is returned
 * as is. Only a single element larger than the limit (one embedded value) gives a larger update.
 */
export function splitUpdate(update: Uint8Array, maxBytes: number): Uint8Array[] {
  if (update.byteLength <= maxBytes) return [update];
  const { structs, ds } = Y.decodeUpdate(update);
  const updates: Uint8Array[] = [];
  let groups: Group[] = [];
  let size = UPDATE_HEADER_BYTES;
  const flush = () => {
    if (groups.length > 0) updates.push(encodeStructs(groups));
    groups = [];
    size = UPDATE_HEADER_BYTES;
  };
  for (const struct of structs) {
    for (const part of partsOf(struct, maxBytes - UPDATE_HEADER_BYTES - GROUP_HEADER_BYTES)) {
      const follows = (group: Group | undefined) =>
        group?.client === part.client && group.end === part.clock;
      const added = part.bytes.byteLength + (follows(groups.at(-1)) ? 0 : GROUP_HEADER_BYTES);
      if (size + added > maxBytes) flush();
      const last = groups.at(-1);
      if (follows(last) && last) {
        last.parts.push(part.bytes);
        last.end += part.length;
        size += part.bytes.byteLength;
      } else {
        groups.push({
          client: part.client,
          clock: part.clock,
          end: part.clock + part.length,
          parts: [part.bytes],
        });
        size += part.bytes.byteLength + GROUP_HEADER_BYTES;
      }
    }
  }
  flush();
  return [...updates, ...deletionUpdates(ds, maxBytes)];
}

/**
 * The frames to send instead of a Hocuspocus sync message (sync step 2 or update) larger than
 * `maxBytes`: the same message type for each part of its update (`splitUpdate`). Null for any
 * other message and for one within the limit, which is sent as is.
 */
export function splitSyncMessage(
  message: Uint8Array,
  maxBytes: number,
): { address: string; frames: Uint8Array[] } | null {
  if (message.byteLength <= maxBytes) return null;
  try {
    const reader = new Reader(message);
    const addressBytes = reader.bytes();
    if (reader.varUint() !== MESSAGE_SYNC) return null;
    const syncType = reader.varUint();
    if (syncType !== SYNC_STEP_2 && syncType !== SYNC_UPDATE) return null;
    const update = reader.bytes();
    const header = concat([
      varUint(addressBytes.byteLength),
      addressBytes,
      varUint(MESSAGE_SYNC),
      varUint(syncType),
    ]);
    const budget = maxBytes - header.byteLength - MAX_VARINT_BYTES;
    const frames = splitUpdate(update, budget).map((part) =>
      concat([header, varUint(part.byteLength), part]),
    );
    return { address: new TextDecoder().decode(addressBytes), frames };
  } catch {
    return null;
  }
}
