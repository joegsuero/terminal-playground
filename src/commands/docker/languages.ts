/**
 * Go, Rust, Ruby, Java and C: the programs their images bring. There is nothing
 * here to compile or run those languages with, so they say their version, and
 * anything else fails and says why.
 */
import type { ContainerSession } from "@/lib/ContainerSession";
import type { Command } from "@/types/types";
import { err, lines } from "@/commands/linux/util";
import { program } from "./databases";
import { say } from "./serve";

const java = (version: string, quoted: boolean) =>
  `openjdk ${quoted ? `version "${version}"` : version} 2023-10-17\nOpenJDK Runtime Environment (build ${version})\nOpenJDK 64-Bit Server VM (build ${version}, mixed mode, sharing)`;

interface Language {
  /** The variable of the image that holds its version, and the version if there is none. */
  version: [variable: string, other: string];
  language: string;
  /** What it answers to these arguments, or undefined if it would have to work. */
  answer: (args: string[], version: string) => string | undefined;
  /** It says its version as an error, as `java -version` does. */
  toErrors?: (args: string[]) => boolean;
}

/** `ruby -v`, `ruby --version` */
const asks = (args: string[], ...how: string[]) => args.length === 1 && ["--version", ...how].includes(args[0]);

const GO: Language["version"] = ["GOLANG_VERSION", "1.21.6"];
const RUST: Language["version"] = ["RUST_VERSION", "1.75.0"];
const RUBY: Language["version"] = ["RUBY_VERSION", "3.3.0"];
const JAVA: Language["version"] = ["JAVA_VERSION", "21.0.1"];
const GCC: Language["version"] = ["GCC_VERSION", "13.2.0"];

const gcc = (name: string): Language => ({
  version: GCC, language: "C",
  answer: (args, v) => (asks(args) ? `${name} (GCC) ${v}\nCopyright (C) 2023 Free Software Foundation, Inc.\nThis is free software; see the source for copying conditions.  There is NO\nwarranty; not even for MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.\n` : undefined),
});

const PROGRAMS: Record<string, Language> = {
  go: {
    version: GO, language: "Go",
    answer: (args, v) => (args[0] === "version" ? `go version go${v} linux/amd64` : args[0] === "env" && args.length === 2 ? ({ GOPATH: "/go", GOROOT: "/usr/local/go", GOOS: "linux", GOARCH: "amd64", GOVERSION: `go${v}` })[args[1]] : undefined),
  },
  gofmt: { version: GO, language: "Go", answer: () => undefined },
  cargo: { version: RUST, language: "Rust", answer: (args, v) => (asks(args, "-V") ? `cargo ${v}` : undefined) },
  rustc: { version: RUST, language: "Rust", answer: (args, v) => (asks(args, "-V") ? `rustc ${v}` : undefined) },
  ruby: { version: RUBY, language: "Ruby", answer: (args, v) => (asks(args, "-v") ? `ruby ${v} [x86_64-linux]` : undefined) },
  irb: { version: RUBY, language: "Ruby", answer: (args) => (asks(args, "-v") ? "irb 1.11.0 (2023-12-19)" : undefined) },
  gem: { version: RUBY, language: "Ruby", answer: (args) => (asks(args, "-v") ? "3.5.3" : undefined) },
  bundle: { version: RUBY, language: "Ruby", answer: (args) => (asks(args, "-v") ? "Bundler version 2.5.3" : undefined) },
  java: { version: JAVA, language: "Java", answer: (args, v) => (asks(args, "-version") ? java(v, args[0] === "-version") : undefined), toErrors: (args) => args[0] === "-version" },
  javac: { version: JAVA, language: "Java", answer: (args, v) => (asks(args, "-version") ? `javac ${v}` : undefined) },
  jshell: { version: JAVA, language: "Java", answer: (args, v) => (asks(args) ? `jshell ${v}` : undefined) },
  gcc: gcc("gcc"),
  "g++": gcc("g++"),
  perl: { version: ["PERL_VERSION", "5.38.2"], language: "Perl", answer: (args, v) => (asks(args, "-v") ? `\nThis is perl 5, version ${v.split(".")[1]}, subversion ${v.split(".")[2] ?? 0} (v${v}) built for x86_64-linux-gnu` : undefined) },
};

const standIn = (name: string, { version: [variable, other], language, answer, toErrors }: Language): Command =>
  program(name, language, function* (args, session: ContainerSession, io) {
    const text = answer(args, session.envVars[variable] ?? other);
    if (text !== undefined) {
      if (toErrors?.(args)) say(io.err, text);
      else io.write(lines([text]));
      return 0;
    }
    // Opening its prompt without a keyboard ends at once, as it does in the real image.
    if (args.length === 0 && session.columns === undefined) return 0;
    io.write([err(`${name}: ${language} is not simulated here: this program only knows its version (the node and python images do run simple programs)`)]);
    return 1;
  });

export const languagePrograms: Record<string, Command> = Object.fromEntries(Object.entries(PROGRAMS).map(([name, language]) => [name, standIn(name, language)]));
