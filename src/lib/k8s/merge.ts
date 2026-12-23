/** Putting changes into an object: what apply, patch and edit send. */
import { ApiError } from "./errors";
import type { Loose } from "./types";
import { copy, same } from "./util";

/** Lists whose items are told apart by one of their fields. The rest are replaced whole. */
const KEYS: Record<string, string> = {
  containers: "name", initContainers: "name", ephemeralContainers: "name", volumes: "name", env: "name", imagePullSecrets: "name", secrets: "name",
  volumeMounts: "mountPath", hostAliases: "ip", topologySpreadConstraints: "topologyKey", conditions: "type", ownerReferences: "uid", taints: "key",
};
const keyOf = (field: string, items: Loose[]): string | undefined => {
  // Ports of a container and ports of a service.
  if (field === "ports") return items.some((i) => "containerPort" in i) ? "containerPort" : items.some((i) => "port" in i) ? "port" : undefined;
  return KEYS[field];
};
const isMap = (v: unknown): v is Record<string, Loose> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The three-way merge of `kubectl apply`: what the manifest says now goes in,
 * what it said the last time and no longer says goes out, and what others put
 * in the object stays.
 */
export const threeWay = (before: Loose, wanted: Loose, live: Loose, field = ""): Loose => {
  if (isMap(wanted)) {
    const result: Record<string, Loose> = isMap(live) ? { ...live } : {};
    if (isMap(before)) for (const k of Object.keys(before)) if (!(k in wanted)) delete result[k];
    for (const [k, v] of Object.entries(wanted)) {
      if (v === null) delete result[k];
      else result[k] = threeWay(isMap(before) ? before[k] : undefined, v, result[k], k);
    }
    return result;
  }
  if (Array.isArray(wanted) && Array.isArray(live)) {
    const key = keyOf(field, [...wanted, ...live].filter(isMap));
    if (field === "finalizers") return [...new Set([...live.filter((v) => !(before ?? []).includes(v)), ...wanted])];
    if (key && wanted.every(isMap)) {
      const find = (list: Loose, id: unknown) => (Array.isArray(list) ? list.find((i) => i?.[key] === id) : undefined);
      const mine = wanted.filter((i) => i.$patch !== "delete").map((i) => threeWay(find(before, i[key]), i, find(live, i[key]), ""));
      const gone = (id: unknown) => find(before, id) || find(wanted, id);
      return [...mine, ...live.filter((i) => !gone(i?.[key]))];
    }
  }
  return copy(wanted);
};

/** `kubectl patch`: like the above, with nothing said before. Lists keep the order they had. */
export const strategic = (live: Loose, patch: Loose): Loose => {
  const merged = threeWay(undefined, patch, live);
  const order = (now: Loose, was: Loose, field: string): Loose => {
    if (isMap(now)) return Object.fromEntries(Object.entries(now).map(([k, v]) => [k, order(v, isMap(was) ? was[k] : undefined, k)]));
    if (!Array.isArray(now) || !Array.isArray(was)) return now;
    const key = keyOf(field, now.filter(isMap));
    if (!key) return now;
    const place = (i: Loose) => {
      const at = was.findIndex((w) => w?.[key] === i?.[key]);
      return at < 0 ? Infinity : at;
    };
    return [...now].sort((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b))).map((i) => order(i, was.find((w) => w?.[key] === i?.[key]), ""));
  };
  return order(merged, live, "");
};

/** JSON merge patch (RFC 7386): null removes, lists are replaced. */
export const mergePatch = (live: Loose, patch: Loose): Loose => {
  if (!isMap(patch)) return copy(patch);
  const result = isMap(live) ? { ...live } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete result[k];
    else result[k] = mergePatch(result[k], v);
  }
  return result;
};

/** JSON patch (RFC 6902): a list of operations on paths. */
export const jsonPatch = (live: Loose, operations: { op: string; path: string; value?: Loose; from?: string }[]): Loose => {
  const doc = copy(live);
  const words = (path: string) => path.split("/").slice(1).map((w) => w.replace(/~1/g, "/").replace(/~0/g, "~"));
  const missing = (path: string) => new ApiError("Invalid", `The request is invalid: the server rejected our request due to an error in our request: doc is missing path: ${path}: missing value`);
  const at = (path: string) => {
    const keys = words(path);
    const last = keys.pop()!;
    let parent = doc;
    for (const k of keys) {
      if (parent === undefined || parent === null || typeof parent !== "object" || !(k in parent)) throw missing(path);
      parent = parent[k];
    }
    return { parent, last };
  };
  const remove = (path: string) => {
    const { parent, last } = at(path);
    if (!(last in parent)) throw missing(path);
    const [value] = Array.isArray(parent) ? parent.splice(Number(last), 1) : [parent[last]];
    if (!Array.isArray(parent)) delete parent[last];
    return value;
  };
  const add = (path: string, value: Loose) => {
    const { parent, last } = at(path);
    if (Array.isArray(parent)) parent.splice(last === "-" ? parent.length : Number(last), 0, value);
    else parent[last] = value;
  };
  for (const { op, path, value, from } of operations) {
    if (op === "add") add(path, value);
    else if (op === "remove") remove(path);
    else if (op === "replace") {
      const { parent, last } = at(path);
      if (!(last in parent)) throw missing(path);
      parent[last] = value;
    } else if (op === "move") add(path, remove(from!));
    else if (op === "copy") {
      const { parent, last } = at(from!);
      add(path, copy(parent[last]));
    } else if (op === "test") {
      const { parent, last } = at(path);
      if (!same(parent[last], value)) throw new ApiError("Invalid", `The request is invalid: the server rejected our request due to an error in our request: testing value ${path} failed`);
    } else throw new ApiError("BadRequest", `Unexpected kind: unknown operation "${op}"`);
  }
  return doc;
};
