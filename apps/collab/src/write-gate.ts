/**
 * Final write check of a document connection, run with no await before the update is applied.
 *
 * Hocuspocus reads `connection.readOnly` synchronously right before it applies a sync step 2 or an
 * update (its hooks run earlier and are awaited, so time passes after them). The flag is replaced
 * by an accessor: writing it sets the access mode (role, lock), reading it returns that mode or,
 * for a writable connection, whether one of the registered vetoes refuses the write now. A veto
 * may act before answering (revoke the lock grant, tell the client why): whatever it sends
 * reaches the client before the "not applied" answer.
 *
 * Code deciding the access mode reads it with `accessReadOnly`, never through the accessor.
 */

/** Returns true to refuse the write being applied. */
export type WriteVeto = () => boolean;

type Gate = { readOnly: boolean; vetoes: WriteVeto[] };

type Gated = { readOnly: boolean };

const gates = new WeakMap<Gated, Gate>();

function gateOf(connection: Gated): Gate {
  const existing = gates.get(connection);
  if (existing) return existing;
  const descriptor = Object.getOwnPropertyDescriptor(connection, "readOnly");
  if (descriptor?.writable !== true) {
    throw new Error("A connection's readOnly flag must be a plain writable property");
  }
  const gate: Gate = { readOnly: connection.readOnly, vetoes: [] };
  gates.set(connection, gate);
  Object.defineProperty(connection, "readOnly", {
    configurable: true,
    enumerable: true,
    get: () => gate.readOnly || gate.vetoes.some((veto) => veto()),
    set: (value: boolean) => {
      gate.readOnly = value;
    },
  });
  return gate;
}

/** Adds a veto consulted every time the connection's write access is read. */
export function addWriteVeto(connection: Gated, veto: WriteVeto): void {
  gateOf(connection).vetoes.push(veto);
}

/** The connection's access mode (role, lock), without the vetoes. */
export function accessReadOnly(connection: Gated): boolean {
  return gates.get(connection)?.readOnly ?? connection.readOnly;
}
