/**
 * The messages PostgreSQL and its clients exchange (protocol 3.0), as far as
 * psql needs them: simple queries, COPY, and asking what a query returns.
 */
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const join = (parts: Uint8Array[]): Uint8Array => {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
};

const message = (type: string, ...body: (string | number[])[]): Uint8Array => {
  const bytes = join(body.map((b) => (typeof b === "string" ? encoder.encode(b) : new Uint8Array(b))));
  const head = new Uint8Array(5);
  head[0] = type.charCodeAt(0);
  new DataView(head.buffer).setInt32(1, bytes.length + 4);
  return join([head, bytes]);
};

/** Never left waiting for data: outside a COPY the server takes no notice of this. */
const NO_DATA = message("f", "no COPY in progress\0");

/** Run SQL. `data` is what a COPY ... FROM STDIN reads. */
export const query = (sql: string, data?: string): Uint8Array =>
  join([message("Q", sql, "\0"), ...(data === undefined ? [NO_DATA] : [message("d", data), message("c")])]);

/** Ask for the columns of a query without running it. */
export const describe = (sql: string): Uint8Array => join([message("P", "\0", sql, "\0", [0, 0]), message("D", "S\0"), message("S")]);

export interface Field {
  name: string;
  /** The oid of its type, and what a type like numeric(8,2) adds to it. */
  type: number;
  modifier: number;
}

/** An error or a notice, with the fields as the protocol names them. */
export interface Report {
  severity: string;
  code: string;
  message: string;
  detail?: string;
  hint?: string;
  /** From 1, in characters of the query. */
  position?: number;
  internalPosition?: number;
  internalQuery?: string;
  where?: string;
  schema?: string;
  table?: string;
  column?: string;
  dataType?: string;
  constraint?: string;
  file?: string;
  line?: string;
  routine?: string;
}

/** Idle, in a transaction, or in one that failed. */
export type Status = "I" | "T" | "E";

/** What one statement answered. */
export interface Result {
  /** Notices that came before it. */
  notices: Report[];
  fields?: Field[];
  rows: (string | null)[][];
  /** "INSERT 0 1". Missing after an error, or for an empty query. */
  tag?: string;
  error?: Report;
  /** The text of a COPY ... TO STDOUT. */
  copied?: string;
}

export interface Answer {
  results: Result[];
  status: Status;
  /** Settings the server says have changed, like TimeZone. */
  parameters: Record<string, string>;
  /** NOTIFY from this or another session. */
  notifications: { channel: string; payload: string; pid: number }[];
}

const REPORT_FIELDS: Record<string, keyof Report> = {
  V: "severity", C: "code", M: "message", D: "detail", H: "hint", P: "position", p: "internalPosition", q: "internalQuery", W: "where",
  s: "schema", t: "table", c: "column", d: "dataType", n: "constraint", F: "file", L: "line", R: "routine",
};

/** Reads the fields of one message. */
class Reader {
  private view: DataView;
  constructor(private bytes: Uint8Array, private at = 0) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  int16() {
    return this.view.getInt16((this.at += 2) - 2);
  }
  int32() {
    return this.view.getInt32((this.at += 4) - 4);
  }
  text(length: number) {
    return decoder.decode(this.bytes.subarray(this.at, (this.at += length)));
  }
  rest() {
    return decoder.decode(this.bytes.subarray(this.at));
  }
  cstring() {
    const text = this.text(this.bytes.indexOf(0, this.at) - this.at);
    this.at++;
    return text;
  }
}

const readReport = (r: Reader): Report => {
  const report: Record<string, string | number> = {};
  for (let field = r.text(1); field !== "\0"; field = r.text(1)) {
    const value = r.cstring();
    const name = REPORT_FIELDS[field];
    if (name) report[name] = name === "position" || name === "internalPosition" ? Number(value) : value;
  }
  return report as unknown as Report;
};

/** Everything the server said until it was ready again. */
export const decode = (bytes: Uint8Array): Answer => {
  const answer: Answer = { results: [], status: "I", parameters: {}, notifications: [] };
  let open: Result | undefined;
  const notices: Report[] = [];
  const current = () => (open ??= { notices: notices.splice(0), rows: [] });
  const finish = (last: Partial<Result>) => {
    answer.results.push(Object.assign(current(), last));
    open = undefined;
  };
  let copied: string[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at < bytes.length; ) {
    const type = String.fromCharCode(bytes[at]);
    const end = at + 1 + view.getInt32(at + 1);
    const r = new Reader(bytes.subarray(at + 5, end));
    at = end;
    if (type === "T") {
      const count = r.int16();
      current().fields = Array.from({ length: count }, () => {
        const name = r.cstring();
        r.text(6);
        const oid = r.int32() >>> 0;
        r.int16();
        const modifier = r.int32();
        r.int16();
        return { name, type: oid, modifier };
      });
    } else if (type === "D") {
      const count = r.int16();
      current().rows.push(
        Array.from({ length: count }, () => {
          const length = r.int32();
          return length === -1 ? null : r.text(length);
        })
      );
    } else if (type === "C") {
      finish({ tag: r.cstring(), ...(copied.length > 0 && { copied: copied.join("") }) });
      copied = [];
    } else if (type === "I") finish({});
    else if (type === "E") {
      const error = readReport(r);
      finish({ error });
    } else if (type === "N") notices.push(readReport(r));
    else if (type === "H") {
      current();
      copied = [""];
    } else if (type === "d") copied.push(r.rest());
    else if (type === "S") answer.parameters[r.cstring()] = r.cstring();
    else if (type === "A") {
      const pid = r.int32();
      answer.notifications.push({ pid, channel: r.cstring(), payload: r.cstring() });
    } else if (type === "Z") answer.status = r.text(1) as Status;
  }
  // The columns of a query that was only described.
  if (open) answer.results.push(open);
  if (notices.length > 0) answer.results.push({ notices, rows: [] });
  return answer;
};
