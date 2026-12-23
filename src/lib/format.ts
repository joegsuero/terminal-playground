/** printf: used by the command and by awk. */
import { byteText, rejoin } from "./bytes";

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v", e: "\x1b", E: "\x1b", "\\": "\\", '"': '"', "'": "'" };

/** \n, \t, \033, \x41, \u00e9... A lone backslash stays. */
export const unescape = (text: string, zeroOctal = false): string =>
  rejoin(text.replace(
    zeroOctal ? /\\(0[0-7]{0,3}|x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|[\s\S])/g : /\\([0-7]{1,3}|x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|[\s\S])/g,
    (whole, code: string) => {
      if (/^[0-7]/.test(code)) return byteText(parseInt(code, 8) & 0xff);
      if (/^x./.test(code)) return byteText(parseInt(code.slice(1), 16));
      if (/^u./.test(code)) return String.fromCharCode(parseInt(code.slice(1), 16));
      return ESCAPES[code] ?? whole;
    }
  ));

const SPEC = /%([-+ 0#]*)(\*|\d+)?(?:\.(\*|\d+)?)?([a-zA-Z%])/g;

const float = (n: number, type: string, precision: number): string => {
  if (!Number.isFinite(n)) return Number.isNaN(n) ? "nan" : n > 0 ? "inf" : "-inf";
  const exponent = (s: string) => s.replace(/e([+-])(\d)$/, "e$10$2");
  if (type === "f") return n.toFixed(Math.min(precision, 100));
  if (type === "e") return exponent(n.toExponential(precision));
  const digits = precision || 1;
  if (n === 0) return "0";
  const power = Number(n.toExponential(digits - 1).split("e")[1]);
  const text = power < -4 || power >= digits ? n.toExponential(digits - 1) : n.toFixed(digits - 1 - power);
  return exponent(text.replace(/(\.\d*?)0+(?=e|$)/, "$1").replace(/\.(?=e|$)/, ""));
};

/**
 * Fill one round of a format. `next` gives each argument in turn, or undefined
 * when there are no more; `bad` is told about arguments that are not numbers.
 */
export const format = (template: string, next: () => string | undefined, bad: (arg: string) => void = () => {}): string => {
  const number = (arg: string | undefined): number => {
    if (arg === undefined || arg === "") return 0;
    if (/^['"]./.test(arg)) return arg.codePointAt(1)!;
    const n = /^[-+]?0[0-7]+$/.test(arg) ? parseInt(arg, 8) : Number(arg);
    if (!Number.isNaN(n)) return n;
    bad(arg);
    return parseFloat(arg) || 0;
  };
  return template.replace(SPEC, (whole, flags: string, widthText?: string, precisionText?: string, type?: string) => {
    if (type === "%") return "%";
    let width = widthText === "*" ? number(next()) : Number(widthText ?? 0);
    const hasPrecision = /\./.test(whole);
    const precision = precisionText === "*" ? number(next()) : Number(precisionText ?? 0);
    let left = flags.includes("-");
    if (width < 0) {
      left = true;
      width = -width;
    }

    let text: string;
    let numeric = true;
    switch (type) {
      case "d":
      case "i":
      case "u": {
        const n = Math.trunc(number(next()));
        text = Math.abs(n).toString().padStart(hasPrecision ? precision : 0, "0");
        text = (n < 0 ? "-" : flags.includes("+") ? "+" : flags.includes(" ") ? " " : "") + text;
        break;
      }
      case "o":
      case "x":
      case "X": {
        text = (Math.trunc(number(next())) >>> 0).toString(type === "o" ? 8 : 16);
        if (type === "X") text = text.toUpperCase();
        if (flags.includes("#")) text = (type === "o" ? "0" : `0${type}`) + text;
        break;
      }
      case "f":
      case "F":
      case "e":
      case "E":
      case "g":
      case "G": {
        const n = number(next());
        text = float(n, type.toLowerCase(), hasPrecision ? precision : 6);
        if (type === "E" || type === "G") text = text.toUpperCase();
        if (n >= 0 && flags.includes("+")) text = "+" + text;
        break;
      }
      case "c":
        text = (next() ?? "").slice(0, 1);
        numeric = false;
        break;
      case "b":
      case "s":
      case "q": {
        text = next() ?? "";
        if (type === "b") text = unescape(text, true);
        if (type === "q" && !/^[\w@%+=:,./-]+$/.test(text)) text = text === "" ? "''" : text.replace(/[^\w@%+=:,./-]/g, "\\$&");
        if (hasPrecision) text = text.slice(0, precision);
        numeric = false;
        break;
      }
      default:
        return whole;
    }
    if (left) return text.padEnd(width);
    if (flags.includes("0") && numeric) {
      const sign = /^[-+ ]/.test(text) ? text[0] : "";
      return sign + text.slice(sign.length).padStart(width - sign.length, "0");
    }
    return text.padStart(width);
  });
};
