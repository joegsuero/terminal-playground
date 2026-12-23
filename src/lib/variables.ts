/** Shell variables: text, arrays (which may have gaps) and associative arrays. */
export type Value = string | string[] | Map<string, string>;

export const isArray = (v: Value | undefined): v is string[] | Map<string, string> => v !== undefined && typeof v !== "string";

/** The indices that hold something. */
export const keysOf = (v: Value | undefined): string[] => (v === undefined ? [] : typeof v === "string" ? ["0"] : Array.isArray(v) ? Object.keys(v) : [...v.keys()]);
export const itemsOf = (v: Value | undefined): string[] => (v === undefined ? [] : typeof v === "string" ? [v] : Array.isArray(v) ? Object.values(v) : [...v.values()]);

/** One item. A negative index counts from the end. */
export const itemAt = (v: Value | undefined, key: string): string | undefined => {
  if (v instanceof Map) return v.get(key);
  const list = typeof v === "string" ? [v] : v ?? [];
  const n = Number(key);
  return list[n < 0 ? list.length + n : n];
};

/** What $name stands for: the first item of an array. */
export const textOfVar = (v: Value | undefined): string | undefined => (isArray(v) ? itemAt(v, "0") : v);

/** A copy with one item changed, or removed when `text` is undefined. */
export const withItem = (v: Value | undefined, key: string, text: string | undefined): Value => {
  if (v instanceof Map) {
    const copy = new Map(v);
    if (text === undefined) copy.delete(key);
    else copy.set(key, text);
    return copy;
  }
  const copy = typeof v === "string" ? [v] : v ? v.slice() : [];
  const n = Number(key) < 0 ? copy.length + Number(key) : Number(key);
  if (text === undefined) {
    delete copy[n];
    // The last item is the last one there is.
    while (copy.length > 0 && !(copy.length - 1 in copy)) copy.length--;
  }
  else copy[n] = text;
  return copy;
};
