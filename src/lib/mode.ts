/** File modes: "-rw-r--r--" <-> 644, and the arithmetic behind chmod. */

const BITS = "rwxrwxrwx";

/** "drwxr-xr-x" -> 0o755. The sticky and setuid bits are read from t/s/T/S. */
export const modeToNumber = (permissions: string): number => {
  const p = permissions.slice(1);
  let n = 0;
  for (let i = 0; i < 9; i++) if (p[i] !== "-" && !/[TS]/.test(p[i])) n |= 1 << (8 - i);
  if (/[sS]/.test(p[2])) n |= 0o4000;
  if (/[sS]/.test(p[5])) n |= 0o2000;
  if (/[tT]/.test(p[8])) n |= 0o1000;
  return n;
};

/** (0o755, "d") -> "drwxr-xr-x". */
export const modeToString = (mode: number, type: string): string => {
  const p = Array.from(BITS, (c, i) => (mode & (1 << (8 - i)) ? c : "-"));
  const special = (bit: number, at: number, on: string) => {
    if (mode & bit) p[at] = p[at] === "x" ? on : on.toUpperCase();
  };
  special(0o4000, 2, "s");
  special(0o2000, 5, "s");
  special(0o1000, 8, "t");
  return type + p.join("");
};

/** "0755": what `stat` prints. */
export const modeToOctal = (permissions: string) => modeToNumber(permissions).toString(8).padStart(4, "0");

/**
 * Apply a chmod argument ("755", "u+x", "go-w,a+r", "+x") to a permission
 * string. Returns null when the argument is not a valid mode.
 */
export const applyMode = (spec: string, permissions: string): string | null => {
  const type = permissions[0];
  if (/^[0-7]{1,5}$/.test(spec) && parseInt(spec, 8) <= 0o7777) {
    // A directory keeps its setuid and setgid bits, unless all five digits are given.
    const kept = type === "d" && spec.length < 5 ? modeToNumber(permissions) & 0o6000 : 0;
    return modeToString(parseInt(spec, 8) | kept, type);
  }

  let mode = modeToNumber(permissions);
  for (const clause of spec.split(",")) {
    const m = clause.match(/^([ugoa]*)((?:[-+=](?:[ugo]|[rwxXst]*))+)$/);
    if (!m) return null;
    const who = m[1] === "" || m[1].includes("a") ? "ugo" : m[1];
    for (const [, op, perms] of m[2].matchAll(/([-+=])([ugo]|[rwxXst]*)/g)) {
      let bits = 0;
      let clear = 0;
      for (const w of who) {
        const shift = { u: 6, g: 3, o: 0 }[w as "u" | "g" | "o"];
        clear |= 7 << shift;
        if (w === "o") clear |= 0o1000;
        else if (type !== "d") clear |= w === "u" ? 0o4000 : 0o2000;
        // g=u: the same as the owner has.
        if (/^[ugo]$/.test(perms)) bits |= ((mode >> { u: 6, g: 3, o: 0 }[perms as "u" | "g" | "o"]) & 7) << shift;
        for (const c of perms) {
          if (c === "r") bits |= 4 << shift;
          if (c === "w") bits |= 2 << shift;
          // X: execute only for directories and files someone can already run.
          if (c === "x" || (c === "X" && (type === "d" || mode & 0o111))) bits |= 1 << shift;
          if (c === "s" && w === "u") bits |= 0o4000;
          if (c === "s" && w === "g") bits |= 0o2000;
          if (c === "t") bits |= 0o1000;
        }
      }
      if (op === "+") mode |= bits;
      else if (op === "-") mode &= ~bits;
      else mode = (mode & ~clear) | bits;
    }
  }
  return modeToString(mode, type);
};
