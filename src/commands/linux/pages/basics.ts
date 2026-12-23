/** Manual pages: the small everyday commands, and what the shell itself does. */
import type { Manual } from "../manual";

const grepLike = (name: string, same: string, example: [string, string]): Manual => ({ synopsis: `${name} [OPTION]... PATTERN [FILE]...`, options: [["the same as", same]], examples: [example] });

export const basicPages: Record<string, Manual> = {
  // Files
  pwd: { synopsis: "pwd [-L | -P]", options: [["-L", "the way you came in, links included (what it does by default)"], ["-P", "the real path, with no links"]], examples: [["pwd", "where am I?"], ["here=$(pwd)", "keep it, to come back later in a script"]] },
  rmdir: { synopsis: "rmdir [OPTION]... DIRECTORY...", options: [["-p", "its parents too: rmdir -p a/b removes a/b and then a"], ["-v", "say what is removed"], ["--ignore-fail-on-non-empty", "no error for the ones that hold something"]], examples: [["rmdir old", "only if it is empty: it never loses a file"]] },
  tree: { synopsis: "tree [OPTION]... [DIRECTORY]...", options: [["-L N", "go down only N levels"], ["-a", "names that start with a dot too"], ["-d", "only directories"], ["-I PATTERN", "leave out these names: 'node_modules|dist'"], ["-P PATTERN", "only files with these names: '*.md'"], ["-f", "the path before each name"], ["-F", "mark directories with / and programs with *"], ["-s", "the size of each file"], ["-i", "without the lines"], ["-r", "the other way round"], ["--dirsfirst", "directories before files"], ["--noreport", "without the count at the end"]], examples: [["tree -L 2", "the first two levels"], ["tree -a -I .git", "everything, except what git keeps"]] },
  stat: { synopsis: "stat [-L] [-c FORMAT] FILE...", options: [["-c FORMAT", "only this: %n name, %s size, %a and %A mode, %U and %G owners, %y and %Y date, %F kind, %i number, %h names it has"], ["-L", "what a link leads to"]], examples: [["stat notes.md", "all about a file"], ["stat -c '%a %n' *", "the modes of every file, in numbers"]] },
  file: { synopsis: "file [-b] [-L] FILE...", options: [["-b", "without the name"], ["-L", "what a link leads to"]], examples: [["file *", "what is each one, whatever its name says?"], ["file -b /usr/bin/ls", "a program"]] },
  basename: { synopsis: "basename PATH [SUFFIX]   or   basename [-a] [-s SUFFIX] PATH...", options: [["-a", "several paths"], ["-s SUFFIX", "take this off the end of each one"]], examples: [["basename /etc/nginx/nginx.conf", "nginx.conf"], ["basename report.txt .txt", "report"], ["for f in *.md; do echo $(basename $f .md); done", "names without the extension"]] },
  dirname: { synopsis: "dirname PATH...", examples: [["dirname /etc/nginx/nginx.conf", "/etc/nginx"], ["cd \"$(dirname \"$0\")\"", "at the top of a script: go where the script is"]] },
  zip: { synopsis: "zip [-r] [-y] [-q] [-0..-9] ARCHIVE FILE...", options: [["-r", "what directories hold too: without it they go in empty"], ["-y", "keep links as links"], ["-q", "say nothing"], ["-0 ... -9", "faster, or smaller (sizes here are an estimate)"]], examples: [["zip -r site.zip site", "a whole directory"]] },
  unzip: { synopsis: "unzip [-l] [-o] [-q] ARCHIVE [-d DIRECTORY]", options: [["-l", "only list what is in it"], ["-d DIRECTORY", "put the files there"], ["-o", "overwrite the files you have"], ["-q", "say nothing"]], examples: [["unzip -l site.zip", "look before opening"], ["unzip site.zip -d /tmp/site", "open it somewhere else"]] },
  vi: { synopsis: "vi [FILE]", options: [["i", "write; Esc stops writing"], [":w  :q  :wq", "save, leave, both"], [":q!", "leave without saving"], ["dd  p  u", "cut a line, paste it, undo"], ["/TEXT  n", "look for something, and for the next one"]], examples: [["vi notes.md", "the same editor as vim"]] },

  // Text
  tac: { synopsis: "tac [FILE]...", examples: [["tac access.log | head", "a file from the last line to the first"]] },
  rev: { synopsis: "rev [FILE]...", examples: [["echo hello | rev", "olleh"], ["rev paths.txt | cut -d/ -f1 | rev", "the last field of each line"]] },
  nl: { synopsis: "nl [OPTION]... [FILE]...", options: [["-b a", "number the empty lines too (-b t: only the ones with text)"], ["-w N", "room for N digits (6)"], ["-s TEXT", "what goes after the number (a tab)"], ["-v N", "start at N"], ["-i N", "count N by N"], ["-n ln|rn|rz", "numbers on the left, on the right, or with zeros"]], examples: [["nl -ba script.sh", "every line with its number"], ["nl -w2 -s'. ' list.txt", "1. 2. 3."]] },
  paste: { synopsis: "paste [-s] [-d CHARS] [FILE]...", options: [["-d CHARS", "what goes between the columns (a tab)"], ["-s", "one file after another, each on a line of its own"]], examples: [["paste names.txt ages.txt", "two files side by side"], ["seq 5 | paste -sd+", "1+2+3+4+5"], ["seq 6 | paste - - -", "three to a line"]] },
  egrep: grepLike("egrep", "grep -E, which is what to write today", ["egrep 'error|warning' app.log", "lines with one or the other"]),
  fgrep: grepLike("fgrep", "grep -F, which is what to write today", ["fgrep '1.5' prices.txt", "the dot is only a dot"]),

  // Who
  whoami: { synopsis: "whoami", examples: [["whoami", "your user name"], ["sudo whoami", "root"]] },
  groups: { synopsis: "groups [USER]...", examples: [["groups", "yours"], ["groups www-data", "those of someone else"]] },

  // Shell and scripts
  env: { synopsis: "env [-i] [-u NAME]... [NAME=VALUE]... [COMMAND [ARGUMENT]...]", options: [["-i", "start with no variables at all"], ["-u NAME", "without this one"]], examples: [["env | sort", "every variable programs get"], ["env LANG=C date", "one command with a variable changed"], ["#!/usr/bin/env bash", "first line of a script: the bash that comes first in $PATH"]] },
  printenv: { synopsis: "printenv [NAME]...", examples: [["printenv PATH", "one variable, with no $"], ["printenv API_KEY || echo missing", "it fails when the variable is not there"]] },
  sh: { synopsis: "sh [-x] [-c COMMAND] [SCRIPT [ARGUMENT]...]", options: [["-x", "show each command before it runs"], ["-c COMMAND", "run this text"]], examples: [["sh script.sh", "run a script"], ["sh -c 'cd /tmp && ls'", "in a shell of its own: you stay where you are"]] },
  seq: { synopsis: "seq [-w] [-s TEXT] [-f FORMAT] [FIRST [STEP]] LAST", options: [["-w", "as many digits in all of them: 08 09 10"], ["-s TEXT", "what goes between them (a new line)"], ["-f FORMAT", "how to write each one, as in printf: 'file%g.txt'"]], examples: [["seq 5", "1 to 5"], ["seq 10 -2 0", "down, two by two"], ["for i in $(seq 1 3); do echo try $i; done", "repeat something"]] },
  man: { synopsis: "man NAME   or   man -k WORD", options: [["-k WORD", "look for a word in what commands do, as apropos"], ["-f NAME", "one line about a command, as whatis"]], examples: [["man tar", "Space goes on, / searches, q leaves"], ["man -k archive", "which command was it?"]] },
  help: { synopsis: "help [NAME]...", examples: [["help", "every command, by topic"], ["help cd", "how to use one"]] },
  clear: { synopsis: "clear", examples: [["clear", "an empty screen; Ctrl+L does the same"]] },
  unalias: { synopsis: "unalias -a   or   unalias NAME...", options: [["-a", "all of them"]], examples: [["unalias ll", "ll is no longer a command"]] },
  exit: { synopsis: "exit [STATUS]", examples: [["exit", "leave this shell: a root shell, a container, a script"], ["exit 1", "in a script: stop, and say it went wrong"]] },
  source: { synopsis: "source FILE [ARGUMENT]...   or   . FILE", examples: [["source ~/.bashrc", "read it again: its variables and aliases stay in this shell"], [". ./functions.sh", "bring functions into a script"]] },
  type: { synopsis: "type [-a] [-t] [-P] NAME...", options: [["-a", "everything with that name"], ["-t", "one word: alias, builtin, function or file"], ["-P", "the path of the program, even if something else comes first"]], examples: [["type cd", "part of the shell"], ["type -a echo", "the shell has one, and there is a program too"]] },
  command: { synopsis: "command [-v | -V] NAME [ARGUMENT]...", options: [["-v", "say where it is, and fail if there is none"], ["-V", "say it in words"]], examples: [["command -v jq > /dev/null || echo 'install jq first'", "in a script: is a program there?"], ["command ls", "the program, not a function with its name"]] },
  true: { synopsis: "true", examples: [["while true; do date; sleep 1; done", "for ever, until Ctrl+C"], ["rm old.txt || true", "go on in a script with set -e, whatever happens"]] },
  false: { synopsis: "false", examples: [["false; echo $?", "1: it only fails"]] },
  wait: { synopsis: "wait [-n] [JOB | PID]...", options: [["-n", "only for the next one that ends"]], examples: [["./a.sh & ./b.sh & wait", "two at a time, and go on when both are done"], ["sleep 2 & wait $!; echo $?", "how one of them ended"]] },
  unset: { synopsis: "unset [-v | -f] NAME...", options: [["-v", "a variable"], ["-f", "a function"]], examples: [["unset API_KEY", "it is not empty: it does not exist"], ["unset 'list[2]'", "one element of an array"]] },
  local: { synopsis: "local NAME[=VALUE]...", examples: [["greet() { local name=$1; echo \"hi $name\"; }", "name does not exist outside the function"]] },
  shift: { synopsis: "shift [N]", examples: [["while [ $# -gt 0 ]; do echo $1; shift; done", "use the arguments one by one"]] },
  eval: { synopsis: "eval TEXT...", examples: [["cmd='ls | wc -l'; eval \"$cmd\"", "read a text as if you had typed it; never with what others wrote"]] },
  let: { synopsis: "let EXPRESSION...", examples: [["let n=n+1; echo $n", "a sum; ((n = n + 1)) does the same"]] },
  readonly: { synopsis: "readonly [-p] NAME[=VALUE]...", examples: [["readonly VERSION=1.2", "nobody changes it in this shell"]] },
  break: { synopsis: "break [N]", examples: [["for f in *; do [ -d $f ] && break; done; echo $f", "stop at the first directory"]] },
  continue: { synopsis: "continue [N]", examples: [["for f in *; do [ -d $f ] && continue; wc -l $f; done", "skip directories"]] },
  return: { synopsis: "return [STATUS]", examples: [["is_root() { [ $(id -u) -eq 0 ]; return $?; }", "leave a function, with a status"]] },

  // For fun
  cowthink: { synopsis: "cowthink [-e EYES] [-T TONGUE] [-bdgpstwy] [TEXT]...", options: [["-e EYES", "two characters"], ["-d, -s, -t, -w, -y", "dead, stoned, tired, wired, young"]], examples: [["fortune | cowthink", "a cow that thinks"]] },
  fortune: { synopsis: "fortune", examples: [["fortune | cowsay | lolcat", "the classic"]] },
  lolcat: { synopsis: "lolcat [FILE]...", examples: [["ls -l | lolcat", "in colours, when it goes to the screen"]] },
  sl: { synopsis: "sl", examples: [["sl", "type ls more slowly next time: Ctrl+C does not stop it"]] },
};
