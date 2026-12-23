/** Decimal numbers of any length, cut the way bc cuts them, and the functions of its library. */

/** `digits` with `scale` of them after the point. */
export interface Decimal {
  digits: bigint;
  scale: number;
}

const ten = (n: number) => 10n ** BigInt(n);
const size = (n: bigint) => (n < 0n ? -n : n);

export const dec = (digits: bigint | number, scale = 0): Decimal => ({ digits: BigInt(digits), scale });
/** The same number with other digits after the point: cut, never rounded. */
export const rescale = (a: Decimal, scale: number): Decimal => ({ digits: scale >= a.scale ? a.digits * ten(scale - a.scale) : a.digits / ten(a.scale - scale), scale });

const align = (a: Decimal, b: Decimal): [bigint, bigint, number] => {
  const scale = Math.max(a.scale, b.scale);
  return [rescale(a, scale).digits, rescale(b, scale).digits, scale];
};
export const add = (a: Decimal, b: Decimal): Decimal => {
  const [x, y, scale] = align(a, b);
  return { digits: x + y, scale };
};
export const negate = (a: Decimal): Decimal => ({ ...a, digits: -a.digits });
export const compare = (a: Decimal, b: Decimal): number => {
  const [x, y] = align(a, b);
  return x < y ? -1 : Number(x > y);
};
export const isZero = (a: Decimal) => a.digits === 0n;
export const multiply = (a: Decimal, b: Decimal, scale: number): Decimal =>
  rescale({ digits: a.digits * b.digits, scale: a.scale + b.scale }, Math.min(a.scale + b.scale, Math.max(scale, a.scale, b.scale)));
export const divide = (a: Decimal, b: Decimal, scale: number): Decimal => ({ digits: (a.digits * ten(scale + b.scale)) / (b.digits * ten(a.scale)), scale });
export const remainder = (a: Decimal, b: Decimal, scale: number): Decimal => {
  const quotient = divide(a, b, scale);
  return rescale(add(a, negate({ digits: quotient.digits * b.digits, scale: quotient.scale + b.scale })), Math.max(scale + b.scale, a.scale));
};
export const power = (a: Decimal, exponent: number, scale: number): Decimal => {
  if (exponent === 0) return dec(1);
  const n = Math.abs(exponent);
  const exact = { digits: a.digits ** BigInt(n), scale: a.scale * n };
  return exponent < 0 ? divide(dec(1), exact, scale) : rescale(exact, Math.min(a.scale * n, Math.max(scale, a.scale)));
};

const rootOf = (n: bigint): bigint => {
  if (n < 2n) return n;
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  for (;;) {
    const next = (x + n / x) / 2n;
    if (next >= x) return x;
    x = next;
  }
};
export const squareRoot = (a: Decimal, wanted: number): Decimal => {
  const scale = Math.max(wanted, a.scale);
  return { digits: rootOf(a.digits * ten(2 * scale - a.scale)), scale };
};

export const toNumber = (a: Decimal): number => Number(a.digits) / 10 ** a.scale;

// ---- Functions -----------------------------------------------------------------------
// They work with whole numbers of 10^-`places`, more places than are asked for.

const GUARD = 12;
/** x + x²·… : add terms until they vanish. */
const series = (first: bigint, next: (term: bigint, n: number) => bigint): bigint => {
  let [sum, term] = [first, first];
  for (let n = 1; term !== 0n; n++) {
    term = next(term, n);
    sum += term;
  }
  return sum;
};

const arctan = (x: bigint, one: bigint): bigint => {
  let halved = 0;
  // Halve the angle until the series is quick.
  while (size(x) * 10n > one) {
    x = (x * one) / (one + rootOf(one * one + x * x));
    halved++;
  }
  const square = (x * x) / one;
  let power = x;
  let sum = x;
  for (let n = 3n; power !== 0n; n += 2n) {
    power = (-power * square) / one;
    sum += power / n;
  }
  return sum << BigInt(halved);
};
const pi = (one: bigint) => 4n * arctan(one, one);

const exponential = (x: bigint, one: bigint): bigint => {
  let halved = 0;
  while (size(x) > one / 8n) {
    x /= 2n;
    halved++;
  }
  let result = one + series(x, (term, n) => (term * x) / one / BigInt(n + 1));
  for (; halved > 0; halved--) result = (result * result) / one;
  return result;
};

const logarithm = (x: bigint, one: bigint): bigint => {
  let factor = 2n;
  while (x > 2n * one || x < one / 2n) {
    x = rootOf(x * one);
    factor *= 2n;
  }
  const y = ((x - one) * one) / (x + one);
  const square = (y * y) / one;
  let power = y;
  let sum = y;
  for (let n = 3n; power !== 0n; n += 2n) {
    power = (power * square) / one;
    sum += power / n;
  }
  return sum * factor;
};

const sine = (x: bigint, one: bigint): bigint => {
  const turn = 2n * pi(one);
  x %= turn;
  const square = (x * x) / one;
  return series(x, (term, n) => (-term * square) / one / BigInt(2 * n * (2 * n + 1)));
};

const bessel = (order: number, x: bigint, one: bigint): bigint => {
  const n = Math.abs(order);
  const half = x / 2n;
  let first = one;
  for (let i = 1; i <= n; i++) first = (first * half) / one / BigInt(i);
  const square = (half * half) / one;
  const value = series(first, (term, k) => (-term * square) / one / BigInt(k * (k + n)));
  return order < 0 && n % 2 === 1 ? -value : value;
};

export type MathName = "s" | "c" | "a" | "l" | "e" | "j";
/** s, c, a, l, e and j of bc -l. */
export const mathOf = (name: MathName, args: Decimal[], scale: number): Decimal => {
  const x = args[args.length - 1];
  // A big power has digits before the point too, and they all have to be right.
  const large = name === "e" ? Math.max(0, Math.ceil(toNumber(x) / Math.LN10)) : Math.max(0, String(size(x.digits)).length - x.scale);
  const places = Math.max(scale, x.scale) + GUARD + large;
  const one = ten(places);
  const value = rescale(x, places).digits;
  const result = {
    s: () => sine(value, one),
    c: () => sine(value + pi(one) / 2n, one),
    a: () => arctan(value, one),
    l: () => logarithm(value, one),
    e: () => exponential(value, one),
    j: () => bessel(Number(rescale(args[0], 0).digits), value, one),
  }[name]();
  // What is one in the last guard digits is an exact result that came out a hair short.
  const slack = 10n ** BigInt(large + 3) * (result < 0n ? -1n : 1n);
  return rescale({ digits: result + slack, scale: places }, scale);
};
