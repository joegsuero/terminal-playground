/** What a redis server does with a command. The data is in /data/dump.rdb, so it lives as long as /data does. */
import type { ContainerSession } from "@/lib/ContainerSession";
import { newFile } from "@/lib/vfs";

const DUMP = "/data/dump.rdb";
const MAGIC = "REDIS0011";
const DATABASES = 16;

type Pairs = Record<string, string>;
type Entry = ({ type: "string"; value: string } | { type: "list"; value: string[] } | { type: "set"; value: string[] } | { type: "hash"; value: Pairs } | { type: "zset"; value: Record<string, number> }) & {
  /** When it goes away, in milliseconds. */
  until?: number;
};
type ValueOf<T extends Entry["type"]> = Extract<Entry, { type: T }>["value"];
export type Keys = Record<string, Entry>;

/** What the server answers: null is (nil), and a status is a bare word like OK. */
export type Reply = string | number | null | { status: string } | { error: string } | Reply[];

const OK: Reply = { status: "OK" };

/** An answer that is an error. */
class Refused extends Error {}
const refuse = (text: string): never => {
  throw new Refused(text);
};
const NOT_A_NUMBER = "ERR value is not an integer or out of range";
const NOT_A_FLOAT = "ERR value is not a valid float";
const WRONG_TYPE = "WRONGTYPE Operation against a key holding the wrong kind of value";
const SYNTAX = "ERR syntax error";

export const readKeys = (session: ContainerSession): Keys[] => {
  const text = session.vfs.getItem(DUMP)?.content ?? "";
  if (!text.startsWith(MAGIC)) return [{}];
  const kept: Keys[] | Record<string, string> = JSON.parse(text.slice(MAGIC.length));
  // Before there were types, the file was the strings and nothing else.
  return Array.isArray(kept) ? kept : [Object.fromEntries(Object.entries(kept).map(([k, value]) => [k, { type: "string", value }]))];
};
const keep = (session: ContainerSession, all: Keys[]) => {
  session.vfs.mkdir("/data", true);
  session.vfs.put(DUMP, newFile("", MAGIC + JSON.stringify(all), "redis", "-rw-------"));
};

const integer = (text: string) => (/^-?\d{1,18}$/.test(text) ? Number(text) : refuse(NOT_A_NUMBER));
const float = (text: string) => (text === "+inf" || text === "inf" ? Infinity : text === "-inf" ? -Infinity : text.trim() !== "" && !Number.isNaN(Number(text)) ? Number(text) : refuse(NOT_A_FLOAT));

/** h?llo, h*llo, h[ae]llo. */
const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+^${}()|]/g, "\\$&").replace(/\*/g, "[\\s\\S]*").replace(/\?/g, "[\\s\\S]")}$`);

/** The part of a list between two positions, which may count from its end. */
const between = <T>(list: T[], from: number, to: number) => list.slice(from < 0 ? Math.max(0, list.length + from) : from, (to < 0 ? list.length + to : to) + 1);

/** One command being answered. */
interface Asked {
  db: Keys;
  args: string[];
  session: ContainerSession;
}

const read = <T extends Entry["type"]>(db: Keys, key: string, type: T): ValueOf<T> | undefined => {
  if (!Object.hasOwn(db, key)) return undefined;
  return db[key].type === type ? (db[key].value as ValueOf<T>) : refuse(WRONG_TYPE);
};
/** The same, for a command that makes the key when it is not there. */
const grow = <T extends Entry["type"]>(db: Keys, key: string, type: T): ValueOf<T> => {
  const found = read(db, key, type);
  if (found !== undefined) return found;
  db[key] = { type, value: type === "string" ? "" : type === "list" || type === "set" ? [] : {} } as Entry;
  return db[key].value as ValueOf<T>;
};
/** A list, a set... that is left empty stops being there. */
const tidy = (db: Keys, key: string) => {
  if (Object.hasOwn(db, key) && db[key].type !== "string" && Object.keys(db[key].value).length === 0) delete db[key];
};
const setString = (db: Keys, key: string, value: string) => {
  db[key] = { type: "string", value };
};
const drop = (db: Keys, keys: string[]) => keys.filter((k) => Object.hasOwn(db, k) && delete db[k]).length;

const change = ({ db, args: [key] }: Asked, by: number): Reply => {
  const value = integer(read(db, key, "string") ?? "0") + by;
  // The time it has left stays as it was.
  db[key] = { ...db[key], type: "string", value: String(value) } as Entry;
  return value;
};

const setCommand = ({ db, args: [key, value, ...options] }: Asked): Reply => {
  const words = options.map((o) => o.toUpperCase());
  let until: number | undefined;
  let [only, get] = ["", false];
  for (let i = 0; i < words.length; i++) {
    if (words[i] === "EX" || words[i] === "PX") {
      const time = integer(options[++i] ?? refuse(SYNTAX));
      if (time <= 0) refuse("ERR invalid expire time in 'set' command");
      until = Date.now() + time * (words[i - 1] === "EX" ? 1000 : 1);
    } else if (words[i] === "KEEPTTL") until = db[key]?.until;
    else if (words[i] === "GET") get = true;
    else if (/^[NX]X$/.test(words[i]) && !only) only = words[i];
    else refuse(SYNTAX);
  }
  const before = get ? read(db, key, "string") ?? null : null;
  const exists = Object.hasOwn(db, key);
  if ((only === "NX" && exists) || (only === "XX" && !exists)) return before;
  db[key] = { type: "string", value, ...(until && { until }) };
  return get ? before : OK;
};

const push = (left: boolean, must = false) => ({ db, args: [key, ...items] }: Asked): Reply => {
  if (must && !read(db, key, "list")) return 0;
  const list = grow(db, key, "list");
  if (left) list.unshift(...items.reverse());
  else list.push(...items);
  return list.length;
};
const pop = (left: boolean) => ({ db, args: [key, count] }: Asked): Reply => {
  const list = read(db, key, "list");
  if (!list) return null;
  const n = count === undefined ? 1 : integer(count);
  const gone = left ? list.splice(0, n) : list.splice(Math.max(0, list.length - n), n).reverse();
  return count === undefined ? gone[0] ?? null : gone;
};

const expire = (unit: number, at = false) => ({ db, args: [key, time] }: Asked): Reply => {
  const until = integer(time) * unit + (at ? 0 : Date.now());
  if (!Object.hasOwn(db, key)) return 0;
  db[key].until = until;
  return 1;
};
const left = (unit: number) => ({ db, args: [key] }: Asked): Reply => (!Object.hasOwn(db, key) ? -2 : db[key].until === undefined ? -1 : Math.round((db[key].until! - Date.now()) / unit));

const combine = (how: (a: string[], b: string[]) => string[]) => ({ db, args }: Asked): Reply => args.map((k) => read(db, k, "set") ?? []).reduce(how);

const number = (n: number) => (n === Infinity ? "inf" : n === -Infinity ? "-inf" : String(n));
const ranked = (z: Record<string, number>) => Object.entries(z).sort(([a, x], [b, y]) => x - y || (a < b ? -1 : 1));
const withScores = (list: [string, number][], scores: boolean): Reply => list.flatMap(([m, s]) => (scores ? [m, number(s)] : [m]));

const zrange = (reverse: boolean) => ({ db, args: [key, from, to, ...options] }: Asked): Reply => {
  const words = options.map((o) => o.toUpperCase());
  if (words.some((w) => w !== "WITHSCORES" && w !== "REV")) refuse(SYNTAX);
  const list = ranked(read(db, key, "zset") ?? {});
  return withScores(between(reverse || words.includes("REV") ? list.reverse() : list, integer(from), integer(to)), words.includes("WITHSCORES"));
};
/** "(5" does not count the 5. */
const limit = (text: string) => ({ open: text.startsWith("("), n: float(text.replace(/^\(/, "")) });
const inScores = (z: Record<string, number>, from: string, to: string) => {
  const [low, high] = [limit(from), limit(to)];
  return ranked(z).filter(([, s]) => (low.open ? s > low.n : s >= low.n) && (high.open ? s < high.n : s <= high.n));
};
const rank = (reverse: boolean) => ({ db, args: [key, member] }: Asked): Reply => {
  const list = ranked(read(db, key, "zset") ?? {});
  const at = (reverse ? list.reverse() : list).findIndex(([m]) => m === member);
  return at < 0 ? null : at;
};

const about = (session: ContainerSession, all: Keys[], section = ""): string => {
  const parts: Record<string, string[]> = {
    Server: [`redis_version:${session.envVars.REDIS_VERSION ?? "7.2.3"}`, "redis_mode:standalone", "os:Linux 6.5.0 x86_64", "arch_bits:64", `process_id:${session.pid}`, "tcp_port:6379", `uptime_in_seconds:${Math.floor((Date.now() - session.startedAt) / 1000)}`],
    Clients: ["connected_clients:1", "blocked_clients:0"],
    Memory: ["used_memory:867056", "used_memory_human:846.73K", "maxmemory:0", "maxmemory_human:0B", "maxmemory_policy:noeviction"],
    Persistence: ["loading:0", "rdb_changes_since_last_save:0", "rdb_last_bgsave_status:ok", "aof_enabled:0"],
    Replication: ["role:master", "connected_slaves:0"],
    Keyspace: all.flatMap((k, i) => (Object.keys(k).length ? [`db${i}:keys=${Object.keys(k).length},expires=${Object.values(k).filter((e) => e.until).length},avg_ttl=0`] : [])),
  };
  const wanted = Object.entries(parts).filter(([name]) => !section || name.toLowerCase() === section.toLowerCase());
  return wanted.map(([name, list]) => `# ${name}\n${list.join("\n")}\n`).join("\n");
};

type Answer = (asked: Asked) => Reply;
/** Each command: the fewest arguments it takes, the most, and what it does. */
const COMMANDS: Record<string, [min: number, max: number, answer: Answer]> = {
  PING: [0, 1, ({ args }) => args[0] ?? { status: "PONG" }],
  ECHO: [1, 1, ({ args }) => args[0]],
  TIME: [0, 0, () => [String(Math.floor(Date.now() / 1000)), String((Date.now() % 1000) * 1000)]],
  SAVE: [0, 0, () => OK],
  BGSAVE: [0, 1, () => ({ status: "Background saving started" })],
  LASTSAVE: [0, 0, () => Math.floor(Date.now() / 1000)],
  PUBLISH: [2, 2, () => 0],

  SET: [2, Infinity, setCommand],
  GET: [1, 1, ({ db, args }) => read(db, args[0], "string") ?? null],
  GETSET: [2, 2, ({ db, args: [k, v] }) => {
    const before = read(db, k, "string") ?? null;
    setString(db, k, v);
    return before;
  }],
  GETDEL: [1, 1, ({ db, args }) => {
    const before = read(db, args[0], "string") ?? null;
    drop(db, args);
    return before;
  }],
  SETEX: [3, 3, ({ args: [k, time, v], ...rest }) => setCommand({ ...rest, args: [k, v, "EX", time] })],
  SETNX: [2, 2, ({ db, args: [k, v] }) => {
    if (Object.hasOwn(db, k)) return 0;
    setString(db, k, v);
    return 1;
  }],
  MSET: [2, Infinity, ({ db, args }) => {
    if (args.length % 2) refuse("ERR wrong number of arguments for 'mset' command");
    for (let i = 0; i < args.length; i += 2) setString(db, args[i], args[i + 1]);
    return OK;
  }],
  MGET: [1, Infinity, ({ db, args }) => args.map((k) => (Object.hasOwn(db, k) && db[k].type === "string" ? (db[k].value as string) : null))],
  INCR: [1, 1, (a) => change(a, 1)],
  DECR: [1, 1, (a) => change(a, -1)],
  INCRBY: [2, 2, (a) => change(a, integer(a.args[1]))],
  DECRBY: [2, 2, (a) => change(a, -integer(a.args[1]))],
  INCRBYFLOAT: [2, 2, ({ db, args: [k, by] }) => {
    const value = number(parseFloat((float(read(db, k, "string") ?? "0") + float(by)).toFixed(12)));
    db[k] = { ...db[k], type: "string", value } as Entry;
    return value;
  }],
  APPEND: [2, 2, ({ db, args: [k, v] }) => {
    const value = grow(db, k, "string") + v;
    db[k].value = value;
    return value.length;
  }],
  STRLEN: [1, 1, ({ db, args }) => (read(db, args[0], "string") ?? "").length],
  GETRANGE: [3, 3, ({ db, args: [k, a, b] }) => between([...(read(db, k, "string") ?? "")], integer(a), integer(b)).join("")],

  DEL: [1, Infinity, ({ db, args }) => drop(db, args)],
  UNLINK: [1, Infinity, ({ db, args }) => drop(db, args)],
  EXISTS: [1, Infinity, ({ db, args }) => args.filter((k) => Object.hasOwn(db, k)).length],
  TYPE: [1, 1, ({ db, args }) => ({ status: Object.hasOwn(db, args[0]) ? db[args[0]].type : "none" })],
  KEYS: [1, 1, ({ db, args }) => Object.keys(db).filter((k) => glob(args[0]).test(k))],
  SCAN: [1, Infinity, ({ db, args: [cursor, ...options] }) => {
    integer(cursor);
    const at = options.findIndex((o) => o.toUpperCase() === "MATCH");
    return ["0", Object.keys(db).filter((k) => at < 0 || glob(options[at + 1] ?? "*").test(k))];
  }],
  RANDOMKEY: [0, 0, ({ db }) => Object.keys(db)[Math.floor(Math.random() * Object.keys(db).length)] ?? null],
  RENAME: [2, 2, ({ db, args: [from, to] }) => {
    const entry = Object.hasOwn(db, from) ? db[from] : refuse("ERR no such key");
    delete db[from];
    db[to] = entry;
    return OK;
  }],
  EXPIRE: [2, 3, expire(1000)],
  PEXPIRE: [2, 3, expire(1)],
  EXPIREAT: [2, 3, expire(1000, true)],
  TTL: [1, 1, left(1000)],
  PTTL: [1, 1, left(1)],
  PERSIST: [1, 1, ({ db, args: [k] }) => {
    if (!Object.hasOwn(db, k) || db[k].until === undefined) return 0;
    delete db[k].until;
    return 1;
  }],
  DBSIZE: [0, 0, ({ db }) => Object.keys(db).length],
  FLUSHDB: [0, 1, ({ db }) => {
    drop(db, Object.keys(db));
    return OK;
  }],

  LPUSH: [2, Infinity, push(true)],
  RPUSH: [2, Infinity, push(false)],
  LPUSHX: [2, Infinity, push(true, true)],
  RPUSHX: [2, Infinity, push(false, true)],
  LPOP: [1, 2, pop(true)],
  RPOP: [1, 2, pop(false)],
  LLEN: [1, 1, ({ db, args }) => (read(db, args[0], "list") ?? []).length],
  LRANGE: [3, 3, ({ db, args: [k, a, b] }) => between(read(db, k, "list") ?? [], integer(a), integer(b))],
  LINDEX: [2, 2, ({ db, args: [k, i] }) => (read(db, k, "list") ?? []).at(integer(i)) ?? null],
  LSET: [3, 3, ({ db, args: [k, i, v] }) => {
    const list = read(db, k, "list") ?? refuse("ERR no such key");
    const at = integer(i) < 0 ? list.length + integer(i) : integer(i);
    if (at < 0 || at >= list.length) refuse("ERR index out of range");
    list[at] = v;
    return OK;
  }],
  LTRIM: [3, 3, ({ db, args: [k, a, b] }) => {
    const list = read(db, k, "list");
    if (list) db[k].value = between(list, integer(a), integer(b));
    return OK;
  }],
  LREM: [3, 3, ({ db, args: [k, n, v] }) => {
    const list = read(db, k, "list") ?? [];
    const count = integer(n);
    const order = count < 0 ? list.map((_, i) => list.length - 1 - i) : list.map((_, i) => i);
    const gone = order.filter((i) => list[i] === v).slice(0, Math.abs(count) || undefined);
    if (gone.length > 0) db[k].value = list.filter((_, i) => !gone.includes(i));
    return gone.length;
  }],

  SADD: [2, Infinity, ({ db, args: [k, ...items] }) => {
    const set = grow(db, k, "set");
    return items.filter((m) => !set.includes(m) && set.push(m)).length;
  }],
  SREM: [2, Infinity, ({ db, args: [k, ...items] }) => {
    const set = read(db, k, "set") ?? [];
    return items.filter((m) => set.includes(m) && set.splice(set.indexOf(m), 1)).length;
  }],
  SMEMBERS: [1, 1, ({ db, args }) => read(db, args[0], "set") ?? []],
  SISMEMBER: [2, 2, ({ db, args: [k, m] }) => Number((read(db, k, "set") ?? []).includes(m))],
  SCARD: [1, 1, ({ db, args }) => (read(db, args[0], "set") ?? []).length],
  SINTER: [1, Infinity, combine((a, b) => a.filter((m) => b.includes(m)))],
  SUNION: [1, Infinity, combine((a, b) => [...new Set([...a, ...b])])],
  SDIFF: [1, Infinity, combine((a, b) => a.filter((m) => !b.includes(m)))],

  HSET: [3, Infinity, ({ db, args: [k, ...pairs] }) => {
    if (pairs.length % 2) refuse("ERR wrong number of arguments for 'hset' command");
    const hash = grow(db, k, "hash");
    let made = 0;
    for (let i = 0; i < pairs.length; i += 2) {
      if (!Object.hasOwn(hash, pairs[i])) made++;
      hash[pairs[i]] = pairs[i + 1];
    }
    return made;
  }],
  HGET: [2, 2, ({ db, args: [k, f] }) => (read(db, k, "hash") ?? {})[f] ?? null],
  HMGET: [2, Infinity, ({ db, args: [k, ...fields] }) => fields.map((f) => (read(db, k, "hash") ?? {})[f] ?? null)],
  HGETALL: [1, 1, ({ db, args }) => Object.entries(read(db, args[0], "hash") ?? {}).flat()],
  HKEYS: [1, 1, ({ db, args }) => Object.keys(read(db, args[0], "hash") ?? {})],
  HVALS: [1, 1, ({ db, args }) => Object.values(read(db, args[0], "hash") ?? {})],
  HLEN: [1, 1, ({ db, args }) => Object.keys(read(db, args[0], "hash") ?? {}).length],
  HEXISTS: [2, 2, ({ db, args: [k, f] }) => Number(Object.hasOwn(read(db, k, "hash") ?? {}, f))],
  HDEL: [2, Infinity, ({ db, args: [k, ...fields] }) => {
    const hash = read(db, k, "hash") ?? {};
    return fields.filter((f) => Object.hasOwn(hash, f) && delete hash[f]).length;
  }],
  HINCRBY: [3, 3, ({ db, args: [k, f, by] }) => {
    const hash = grow(db, k, "hash");
    const value = (/^-?\d+$/.test(hash[f] ?? "0") ? Number(hash[f] ?? 0) : refuse("ERR hash value is not an integer")) + integer(by);
    hash[f] = String(value);
    return value;
  }],

  ZADD: [3, Infinity, ({ db, args: [k, ...pairs] }) => {
    if (pairs.length % 2) refuse(SYNTAX);
    const scores = pairs.filter((_, i) => i % 2 === 0).map(float);
    const zset = grow(db, k, "zset");
    return scores.filter((score, i) => {
      const member = pairs[i * 2 + 1];
      const fresh = !Object.hasOwn(zset, member);
      zset[member] = score;
      return fresh;
    }).length;
  }],
  ZINCRBY: [3, 3, ({ db, args: [k, by, m] }) => {
    const zset = grow(db, k, "zset");
    zset[m] = (zset[m] ?? 0) + float(by);
    return number(zset[m]);
  }],
  ZRANGE: [3, Infinity, zrange(false)],
  ZREVRANGE: [3, 4, zrange(true)],
  ZRANGEBYSCORE: [3, 4, ({ db, args: [k, a, b, scores] }) => withScores(inScores(read(db, k, "zset") ?? {}, a, b), !!scores)],
  ZCOUNT: [3, 3, ({ db, args: [k, a, b] }) => inScores(read(db, k, "zset") ?? {}, a, b).length],
  ZSCORE: [2, 2, ({ db, args: [k, m] }) => {
    const score = (read(db, k, "zset") ?? {})[m];
    return score === undefined ? null : number(score);
  }],
  ZRANK: [2, 2, rank(false)],
  ZREVRANK: [2, 2, rank(true)],
  ZCARD: [1, 1, ({ db, args }) => Object.keys(read(db, args[0], "zset") ?? {}).length],
  ZREM: [2, Infinity, ({ db, args: [k, ...members] }) => {
    const zset = read(db, k, "zset") ?? {};
    return members.filter((m) => Object.hasOwn(zset, m) && delete zset[m]).length;
  }],
};

/** Commands that exist, and this playground does not have. */
const MISSING = new Set("SUBSCRIBE PSUBSCRIBE UNSUBSCRIBE MONITOR EVAL EVALSHA SCRIPT FUNCTION FCALL XADD XREAD XRANGE XLEN XGROUP XREADGROUP XACK BLPOP BRPOP BLMOVE LMOVE RPOPLPUSH LINSERT LPOS SETRANGE SETBIT GETBIT BITCOUNT PFADD PFCOUNT GEOADD GEOSEARCH SPOP SRANDMEMBER SMOVE SSCAN HSCAN ZSCAN HSETNX HSTRLEN ZPOPMIN ZPOPMAX ZREMRANGEBYSCORE ZREMRANGEBYRANK ZUNIONSTORE ZINTERSTORE SORT DUMP RESTORE COPY MOVE OBJECT MEMORY DEBUG CLIENT CLUSTER REPLICAOF SLAVEOF ACL LATENCY SLOWLOG WAIT WATCH UNWATCH BGREWRITEAOF COMMAND SHUTDOWN".split(" "));
export class NotSimulated extends Error {}

/** What the server was started with. */
export interface Settings {
  password: string;
  appendonly: string;
  maxmemory: string;
  save: string;
}

/** A client, while it is connected. */
export class Connection {
  database = 0;
  private welcome: boolean;
  /** What came after MULTI. */
  private queue: string[][] | null = null;

  constructor(
    private readonly session: ContainerSession,
    private readonly settings: Settings
  ) {
    this.welcome = settings.password === "";
  }

  get queuing(): boolean {
    return this.queue !== null;
  }

  /** Answer a command. Throws NotSimulated for one this playground lacks. */
  ask([given, ...args]: string[]): Reply {
    const name = given.toUpperCase();
    try {
      if (name === "AUTH") return this.login(args);
      if (name === "QUIT") return OK;
      if (!this.welcome) return refuse("NOAUTH Authentication required.");
      if (this.queue && !["EXEC", "DISCARD", "MULTI"].includes(name)) {
        this.check(name, given, args);
        this.queue.push([given, ...args]);
        return { status: "QUEUED" };
      }
      return this.answer(name, given, args);
    } catch (e) {
      if (e instanceof Refused) return { error: e.message };
      throw e;
    }
  }

  private login(args: string[]): Reply {
    if (args.length < 1 || args.length > 2) return refuse("ERR wrong number of arguments for 'auth' command");
    if (!this.settings.password) return refuse("ERR AUTH <password> called without any password configured for the default user. Are you sure your configuration is correct?");
    if (args[args.length - 1] !== this.settings.password || (args.length === 2 && args[0] !== "default")) return refuse("WRONGPASS invalid username-password pair or user is disabled.");
    this.welcome = true;
    return OK;
  }

  private check(name: string, given: string, args: string[]) {
    if (["SELECT", "INFO", "CONFIG", "FLUSHALL"].includes(name)) return;
    if (MISSING.has(name)) throw new NotSimulated(name);
    if (!Object.hasOwn(COMMANDS, name)) refuse(`ERR unknown command '${given}', with args beginning with: ${args.map((a) => `'${a}' `).join("")}`);
    const [min, max] = COMMANDS[name];
    if (args.length < min || args.length > max) refuse(`ERR wrong number of arguments for '${name.toLowerCase()}' command`);
  }

  private answer(name: string, given: string, args: string[]): Reply {
    const wrong = () => refuse(`ERR wrong number of arguments for '${name.toLowerCase()}' command`);
    if (name === "MULTI") {
      if (this.queue) refuse("ERR MULTI calls can not be nested");
      this.queue = [];
      return OK;
    }
    if (name === "EXEC" || name === "DISCARD") {
      const queue = this.queue ?? refuse(`ERR ${name} without MULTI`);
      this.queue = null;
      return name === "EXEC" ? queue.map((c) => this.ask(c)) : OK;
    }
    this.check(name, given, args);
    const all = readKeys(this.session);
    if (name === "SELECT") {
      if (args.length !== 1) wrong();
      const n = /^\d+$/.test(args[0]) ? Number(args[0]) : refuse("ERR invalid DB index");
      if (n >= DATABASES) refuse("ERR DB index is out of range");
      this.database = n;
      return OK;
    }
    if (name === "INFO") return about(this.session, all.map(alive), args[0]);
    if (name === "CONFIG") return this.config(args);
    if (name === "FLUSHALL") {
      keep(this.session, [{}]);
      return OK;
    }
    while (all.length <= this.database) all.push({});
    const db = (all[this.database] = alive(all[this.database]));
    const before = JSON.stringify(all);
    const answer = COMMANDS[name][2]({ db, args, session: this.session });
    if (args[0] !== undefined) tidy(db, args[0]);
    if (JSON.stringify(all) !== before) keep(this.session, all);
    return answer;
  }

  private config([action = "", pattern = "", value]: string[]): Reply {
    const { password, ...plain } = this.settings;
    const list: Record<string, string> = { ...plain, requirepass: password, port: "6379", dir: "/data", dbfilename: "dump.rdb", databases: String(DATABASES), "maxmemory-policy": "noeviction", bind: "* -::*" };
    if (action.toUpperCase() === "GET" && pattern) return Object.entries(list).filter(([k]) => glob(pattern.toLowerCase()).test(k)).flat();
    if (action.toUpperCase() === "SET" && value !== undefined) {
      if (!Object.hasOwn(list, pattern)) return refuse(`ERR Unknown option or number of arguments for CONFIG SET - '${pattern}'`);
      if (pattern === "requirepass") this.settings.password = value;
      else if (pattern in this.settings) this.settings[pattern as keyof Settings] = value;
      else return refuse(`ERR CONFIG SET failed (possibly related to argument '${pattern}') - can't set immutable config`);
      return OK;
    }
    return refuse(`ERR unknown subcommand or wrong number of arguments for '${action}'. Try CONFIG HELP.`);
  }
}

/** Without the keys whose time is over. */
const alive = (db: Keys): Keys => Object.fromEntries(Object.entries(db).filter(([, e]) => e.until === undefined || e.until > Date.now()));

export const countKeys = (session: ContainerSession) => readKeys(session).reduce((n, db) => n + Object.keys(alive(db)).length, 0);
