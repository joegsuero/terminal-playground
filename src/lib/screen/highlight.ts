/** Colours for the text of a file, by its kind. One line at a time. */
import { STYLE } from "./frame";

type Rule = [pattern: RegExp, colour: string];

const { red, green, yellow, blue, magenta, cyan } = STYLE;
const comment = "\x1b[94m";
const STRING: Rule[] = [
  [/"(?:\\.|[^"\\])*"?/y, magenta],
  [/'(?:\\.|[^'\\])*'?/y, magenta],
];
const NUMBER: Rule = [/\b\d[\d._]*\b/y, magenta];
const HASH: Rule = [/(?:(?<=\s)|^)#.*/y, comment];
const WORD: Rule = [/[A-Za-z_][\w-]*/y, ""];
const words = (list: string, colour: string = yellow): Rule => [new RegExp(`\\b(?:${list.split(" ").join("|")})\\b`, "y"), colour];

const LANGUAGES: Record<string, Rule[]> = {
  sh: [HASH, [/'[^']*'?/y, magenta], [/\$(?:\{[^}]*\}?|\w+|[@*#?$!-])/y, cyan], [/"(?:\\.|[^"\\$])*"?/y, magenta], words("if then elif else fi for in while until do done case esac function return exit local export readonly break continue shift set unset source"), words("echo printf read cd test trap alias", cyan), NUMBER, WORD],
  python: [HASH, [/(?:[rbfu]{0,2})(?:"""|''')[^]*/y, magenta], ...STRING, [/@\w[\w.]*/y, blue], words("def class if elif else for while in not and or is return import from as with try except finally raise pass break continue lambda yield global nonlocal assert async await del"), words("None True False self print len range str int dict list set", cyan), NUMBER, WORD],
  js: [[/\/\/.*/y, comment], [/\/\*[^]*?(?:\*\/|$)/y, comment], ...STRING, [/`(?:\\.|[^`\\])*`?/y, magenta], words("const let var function return if else for while do switch case break continue new class extends import export from default async await try catch finally throw typeof instanceof in of this null undefined true false interface type"), NUMBER, WORD],
  json: [[/"(?:\\.|[^"\\])*"(?=\s*:)/y, cyan], ...STRING, words("true false null", yellow), NUMBER],
  yaml: [HASH, [/(?<=^\s*(?:- +)*)[\w./$-][^:#]*?(?=:(?:\s|$))/y, cyan], [/^---.*|^\.\.\.$/y, green], [/(?<=^\s*)- /y, yellow], ...STRING, words("true false null yes no", yellow), [/[&*!][\w-]+/y, green], NUMBER, WORD],
  dockerfile: [[/^\s*#.*/y, comment], [/^\s*(?:FROM|RUN|CMD|LABEL|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|ONBUILD|STOPSIGNAL|HEALTHCHECK|SHELL|MAINTAINER)\b/iy, yellow], [/\b(?:AS|as)\b/y, yellow], ...STRING, [/\$\{?\w+\}?/y, cyan], WORD],
  ini: [[/^\s*[#;].*/y, comment], [/^\s*\[.*\]/y, yellow], [/^[^=:]+(?=\s*[=:])/y, cyan], ...STRING, NUMBER],
  markdown: [[/^#{1,6} .*/y, magenta], [/^\s*(?:[-*+]|\d+\.) /y, yellow], [/`[^`]*`?/y, cyan], [/\*\*[^*]+\*\*/y, STYLE.bold], [/\[[^\]]*\]\([^)]*\)/y, blue], [/^>.*/y, green]],
  html: [[/<!--[^]*?(?:-->|$)/y, comment], [/<\/?[A-Za-z][\w-]*|\/?>/y, cyan], [/[\w-]+(?==)/y, green], ...STRING, WORD],
  css: [[/\/\*[^]*?(?:\*\/|$)/y, comment], [/[\w-]+(?=\s*:)/y, cyan], [/#[0-9a-fA-F]{3,8}\b/y, magenta], NUMBER, [/[.#][\w-]+/y, yellow], WORD],
  diff: [[/^(?:diff|index|---|\+\+\+).*/y, STYLE.bold], [/^@@.*/y, cyan], [/^\+.*/y, green], [/^-.*/y, red]],
  gitcommit: [[/^#.*/y, comment]],
  gitrebase: [[/^#.*/y, comment], [/^(?:pick|reword|edit|squash|fixup|drop|exec|break|[presfdxb])\b/y, yellow], [/\b[0-9a-f]{7,40}\b/y, magenta]],
};

const BY_NAME: [pattern: RegExp, language: string][] = [
  [/(^|\/)Dockerfile[^/]*$|\.dockerfile$/i, "dockerfile"],
  [/(^|\/)(COMMIT_EDITMSG|MERGE_MSG|TAG_EDITMSG)$/, "gitcommit"],
  [/(^|\/)git-rebase-todo$/, "gitrebase"],
  [/\.(sh|bash|bashrc|profile|env)$|(^|\/)\.(bashrc|profile|bash_\w+|env)$/, "sh"],
  [/\.py$/, "python"],
  [/\.(js|ts|jsx|tsx|mjs|cjs|go|java|c|h|cpp|rs|php)$/, "js"],
  [/\.json$/, "json"],
  [/\.ya?ml$/, "yaml"],
  [/\.(ini|conf|cfg|toml|service|gitconfig)$|(^|\/)\.gitconfig$|(^|\/)\.git\/config$/, "ini"],
  [/\.(md|markdown)$/, "markdown"],
  [/\.(html?|xml|svg)$/, "html"],
  [/\.css$/, "css"],
  [/\.(diff|patch)$/, "diff"],
];

export const languageOf = (path: string, firstLine = ""): string | undefined => {
  const found = BY_NAME.find(([p]) => p.test(path))?.[1];
  if (found) return found;
  if (/^#!.*\b(ba|da|z)?sh\b/.test(firstLine)) return "sh";
  return /^#!.*\bpython/.test(firstLine) ? "python" : /^#!.*\bnode/.test(firstLine) ? "js" : undefined;
};

/** The colour of every character of a line; "" for none. */
export const coloursOf = (line: string, language: string | undefined): string[] => {
  const colours = new Array<string>(line.length).fill("");
  const rules = language && LANGUAGES[language];
  if (!rules || line.length > 2000) return colours;
  for (let i = 0; i < line.length; ) {
    let taken = 1;
    for (const [pattern, colour] of rules) {
      pattern.lastIndex = i;
      const found = pattern.exec(line)?.[0];
      if (!found) continue;
      if (colour) colours.fill(colour, i, i + found.length);
      taken = found.length;
      break;
    }
    i += taken;
  }
  return colours;
};
