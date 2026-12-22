/** What `man`, `--help` and `help NAME` say about each command. */
import { bytesPages } from "./pages/bytes";
import { textPages } from "./pages/text";
import { dataPages } from "./pages/data";
import { processPages } from "./pages/processes";
import { systemPages } from "./pages/system";
import { networkPages } from "./pages/network";

export interface Manual {
  synopsis: string;
  /** Flags the playground supports, with what they do. */
  options?: [flag: string, meaning: string][];
  examples: [command: string, meaning: string][];
}

export const manual: Record<string, Manual> = {
  ls: {
    synopsis: "ls [OPTION]... [FILE]...",
    options: [["-l", "long format: permissions, owner, size and date"], ["-a", "include names that start with a dot"], ["-h", "with -l, sizes like 1K or 2M"], ["-t", "newest first"], ["-S", "largest first"], ["-r", "reverse the order"], ["-R", "list subdirectories too"], ["-d", "show the directory itself, not what is inside"], ["-1", "one name per line"], ["-F", "mark directories with /, programs with * and links with @"], ["-i", "the number of each file"], ["-L", "show what links lead to"]],
    examples: [["ls -la", "everything, in detail"], ["ls -lt | head -5", "the newest files"]],
  },
  cd: { synopsis: "cd [DIRECTORY]", examples: [["cd /etc", "go to /etc"], ["cd ..", "go up one level"], ["cd -", "go back to where you were"], ["cd", "go home"]] },
  cat: {
    synopsis: "cat [OPTION]... [FILE]...",
    options: [["-n", "number every line"], ["-b", "number the lines that are not empty"], ["-s", "squeeze empty lines"], ["-A", "show tabs as ^I and line ends as $"]],
    examples: [["cat notes.md", "print a file"], ["cat a.txt b.txt > all.txt", "join two files"], ["cat > new.txt", "write a file: type, then Ctrl+D"]],
  },
  cp: { synopsis: "cp [OPTION]... SOURCE... DESTINATION", options: [["-r", "copy directories and what they hold"], ["-a", "the same, keeping dates, modes and links"], ["-L", "copy what links lead to"], ["-P", "copy the links themselves"], ["-v", "say what is copied"], ["-n", "do not overwrite"]], examples: [["cp a.txt b.txt", "copy a file"], ["cp -r projects backup", "copy a directory"]] },
  mv: { synopsis: "mv [OPTION]... SOURCE... DESTINATION", options: [["-v", "say what is moved"], ["-n", "do not overwrite"]], examples: [["mv old.txt new.txt", "rename"], ["mv *.txt Documents/", "move several files"]] },
  rm: { synopsis: "rm [OPTION]... FILE...", options: [["-r", "remove directories and what they hold"], ["-f", "do not complain about missing files"], ["-i", "ask before each removal"], ["-v", "say what is removed"]], examples: [["rm notes.txt", "remove a file"], ["rm -r old/", "remove a directory"]] },
  mkdir: { synopsis: "mkdir [OPTION]... DIRECTORY...", options: [["-p", "create the missing parents too, without errors if it exists"], ["-v", "say what is created"], ["-m MODE", "permissions, as in chmod"]], examples: [["mkdir -p src/lib", "create both levels"]] },
  touch: { synopsis: "touch FILE...", options: [["-c", "do not create files that are missing"]], examples: [["touch a.txt", "create an empty file, or update its date"]] },
  chmod: { synopsis: "chmod [-R] MODE FILE...", options: [["-R", "change what is inside too"]], examples: [["chmod +x script.sh", "allow running it"], ["chmod 644 notes.txt", "owner reads and writes, the rest read"], ["chmod u=rwx,go= secret", "only the owner"]] },
  chown: { synopsis: "chown [-R] [OWNER][:GROUP] FILE...", options: [["-R", "change what is inside too"]], examples: [["sudo chown root:root app.conf", "only root gives files away"], ["sudo chown -R user: site", "take a directory back"]] },
  chgrp: { synopsis: "chgrp [-R] GROUP FILE...", examples: [["chgrp sudo report.txt", "one of your own groups needs no sudo"]] },
  umask: { synopsis: "umask [-S] [MODE]", options: [["-S", "show it in letters"]], examples: [["umask 077", "new files are only for you"]] },
  sudo: { synopsis: "sudo [-u USER] [-i] [COMMAND]", options: [["-u USER", "as another user"], ["-i", "open a root shell; exit leaves it"], ["-l", "what you are allowed to do"]], examples: [["sudo cat /etc/shadow", "one command as root"], ["echo hi | sudo tee /etc/motd", "write a root file: `sudo echo > f` would open f as you"]] },
  su: { synopsis: "su [-] [USER]", examples: [["sudo su - www-data", "a shell as another user"]] },
  id: { synopsis: "id [-u] [-g] [-G] [-n] [USER]", examples: [["id", "who you are"], ["id -un", "just the name"]] },
  useradd: { synopsis: "useradd [-m] [-G GROUPS] NAME", options: [["-m", "create the home directory"], ["-G a,b", "extra groups"]], examples: [["sudo useradd -m ana", "a new user"], ["sudo usermod -aG sudo ana", "let them use sudo"]] },
  grep: {
    synopsis: "grep [OPTION]... PATTERN [FILE]...",
    options: [["-i", "ignore upper and lower case"], ["-v", "the lines that do not match"], ["-n", "show line numbers"], ["-c", "count the lines"], ["-r", "search directories"], ["-l", "only the names of the files"], ["-o", "only the part that matches"], ["-w", "whole words"], ["-E", "extended expressions: a|b, x+, (group)"], ["-F", "plain text, not a pattern"], ["-A N, -B N, -C N", "lines after, before, around"], ["-q", "print nothing; use the exit status"]],
    examples: [["grep -in error log.txt", "find a word, with line numbers"], ["grep -r TODO src", "search a project"], ["ps aux | grep bash", "filter another command"]],
  },
  find: {
    synopsis: "find [PATH]... [TEST]... [ACTION]",
    options: [["-name PATTERN", "by name (quote the pattern)"], ["-iname PATTERN", "ignoring case"], ["-type f|d|l", "files, directories or links"], ["-size +10k", "larger than 10 KiB"], ["-mtime -7", "changed in the last week"], ["-empty", "nothing inside"], ["-maxdepth N", "how many levels to go down"], ["! TEST, TEST -o TEST", "not, or"], ["-exec CMD {} \\;", "run a command for each match"], ["-delete", "remove each match"]],
    examples: [['find . -name "*.txt"', "text files under this directory"], ["find . -type f -exec wc -l {} +", "count their lines"]],
  },
  head: { synopsis: "head [OPTION]... [FILE]...", options: [["-n N", "how many lines (10)"], ["-n -N", "all but the last N"], ["-c N", "bytes instead of lines"]], examples: [["head -3 log.txt", "the first three lines"]] },
  tail: { synopsis: "tail [OPTION]... [FILE]...", options: [["-n N", "how many lines (10)"], ["-n +N", "from line N on"], ["-f", "keep printing what is added; Ctrl+C stops"], ["-F", "like -f, and wait for the file to appear"]], examples: [["tail -f app.log", "watch a log"]] },
  wc: { synopsis: "wc [OPTION]... [FILE]...", options: [["-l", "lines"], ["-w", "words"], ["-c", "bytes"], ["-m", "characters"]], examples: [["wc -l < notes.md", "just the number of lines"]] },
  sort: { synopsis: "sort [OPTION]... [FILE]...", options: [["-n", "as numbers"], ["-r", "reverse"], ["-u", "drop repeated lines"], ["-k N", "by column N"], ["-t C", "columns separated by C"], ["-h", "sizes like 2K and 1G"]], examples: [["sort -t, -k2 -n data.csv", "by the second column of a CSV"], ["sort f | uniq -c | sort -rn", "the most repeated lines"]] },
  uniq: { synopsis: "uniq [OPTION]... [FILE]", options: [["-c", "count the repetitions"], ["-d", "only repeated lines"], ["-u", "only lines that are not repeated"]], examples: [["sort f.txt | uniq", "it only compares neighbours, so sort first"]] },
  cut: { synopsis: "cut OPTION... [FILE]...", options: [["-d C", "columns separated by C (tab)"], ["-f LIST", "which columns: 1,3 or 2-4"], ["-c LIST", "characters instead of columns"]], examples: [["cut -d: -f1 /etc/passwd", "the user names"]] },
  tr: { synopsis: "tr [OPTION]... SET1 [SET2]", options: [["-d", "delete the characters in SET1"], ["-s", "squeeze repeats"], ["-c", "everything not in SET1"]], examples: [["echo hi | tr a-z A-Z", "to upper case"], ["tr -d '\\r' < win.txt", "remove carriage returns"]] },
  sed: { synopsis: "sed [OPTION]... SCRIPT [FILE]...", options: [["s/old/new/g", "replace in every line"], ["/re/d", "delete the lines that match"], ["-n '2,4p'", "print only lines 2 to 4"], ["-i", "change the file itself"], ["-E", "extended expressions"]], examples: [["sed -i 's/8080/9090/' app.conf", "edit a setting"], ["sed '1d' data.csv", "drop the header"]] },
  awk: { synopsis: "awk [-F C] [-v NAME=VALUE] 'PATTERN { ACTION }' [FILE]...", options: [["$1, $2, $NF", "the first, second and last column"], ["NR, NF", "line number, number of columns"], ["BEGIN, END", "before the first line, after the last"], ["-F C", "columns separated by C"]], examples: [["awk '{print $1}' f", "the first column"], ["awk '$2 > 30' f", "lines whose second column is over 30"], ["awk '{s += $2} END {print s}' f", "add up a column"]] },
  xargs: { synopsis: "xargs [OPTION]... [COMMAND]", options: [["-n N", "N arguments per run"], ["-I {}", "put each line where {} is"], ["-t", "show each command"]], examples: [["find . -name '*.tmp' | xargs rm", "remove what find prints"], ["ls | xargs -I{} echo 'file: {}'", "one run per name"]] },
  tee: { synopsis: "tee [-a] FILE...", options: [["-a", "add to the file instead of replacing it"]], examples: [["ls | tee list.txt", "see it and save it"]] },
  tar: { synopsis: "tar -c|-x|-t [-z] -f ARCHIVE [FILE]...", options: [["-c", "create"], ["-x", "extract"], ["-t", "list"], ["-z", "compress with gzip"], ["-v", "say each file"], ["-f NAME", "the archive"], ["-C DIR", "work in that directory"]], examples: [["tar -czf docs.tar.gz Documents", "pack a directory"], ["tar -xzf docs.tar.gz", "unpack it"]] },
  diff: { synopsis: "diff [OPTION]... FILE1 FILE2", options: [["-u", "with context, like git"], ["-r", "compare directories"], ["-q", "only say whether they differ"], ["-i", "ignore case"], ["-w", "ignore spaces"]], examples: [["diff -u old.txt new.txt", "- is gone, + is new"]] },
  kill: { synopsis: "kill [-SIGNAL] PID|%JOB...", options: [["-9", "end it without letting it clean up"], ["-l", "list the signals"]], examples: [["kill 1234", "ask a process to end"], ["kill %1", "end a background job"]] },
  ping: { synopsis: "ping [-c COUNT] [-i SECONDS] HOST", options: [["-c N", "stop after N replies"], ["-i N", "seconds between them"]], examples: [["ping -c 3 localhost", "three replies"]] },
  hostname: { synopsis: "hostname [-i]", options: [["-i", "its address"]], examples: [["hostname", "which computer am I on?"]] },
  getent: { synopsis: "getent hosts|passwd|group [NAME]...", examples: [["getent hosts example.com", "the address of a name"], ["getent passwd user", "a user's entry"]] },
  nslookup: { synopsis: "nslookup NAME", examples: [["nslookup example.com", "ask the name server"]] },
  echo: { synopsis: "echo [-n] [-e] [TEXT]...", options: [["-n", "no line break at the end"], ["-e", "understand \\n and \\t"]], examples: [["echo $HOME", "see a variable"], ['echo "line" >> file.txt', "add a line to a file"]] },
  printf: { synopsis: "printf FORMAT [VALUE]...", options: [["%s", "text"], ["%d", "whole number"], ["%.2f", "two decimals"], ["%-10s", "padded to 10 columns"]], examples: [["printf '%s: %d\\n' apples 3", "fill a format"]] },
  date: { synopsis: "date [-d WHEN] [+FORMAT]", options: [["+%F", "2026-01-31"], ["+%T", "14:05:09"], ["-d 'yesterday'", "another day"]], examples: [["date +%Y-%m-%d", "for file names"]] },
  history: { synopsis: "history [N]", options: [["-c", "forget it all"]], examples: [["history 5", "the last five commands"], ["!!", "run the last one again"]] },
  export: { synopsis: "export NAME[=VALUE]...", examples: [["export EDITOR=nano", "scripts and programs will see it"]] },
  alias: { synopsis: "alias [NAME='COMMAND']", examples: [["alias ll='ls -l'", "a shorter name; put it in ~/.bashrc to keep it"]] },
  read: { synopsis: "read [-p TEXT] [-s] [NAME]...", options: [["-p TEXT", "show a question first"], ["-s", "do not show what is typed"], ["-r", "leave backslashes alone"]], examples: [['read -p "Name: " name', "ask for something"]] },
  test: { synopsis: "test EXPRESSION   or   [ EXPRESSION ]", options: [["-f FILE, -d DIR", "it exists, as a file or a directory"], ["-z TEXT, -n TEXT", "empty, not empty"], ["A = B, A != B", "same text or not"], ["A -eq B, -lt, -gt", "numbers"]], examples: [["[ -f notes.md ] && echo yes", "check a file"]] },
  nano: { synopsis: "nano [+LINE] [FILE]", examples: [["nano notes.md", "Ctrl+O saves, Ctrl+X leaves, Ctrl+G lists the keys"], ["nano +12 app.py", "open it at line 12"]] },
  vim: { synopsis: "vim [+LINE] [FILE]", examples: [["vim notes.md", "i to write, Esc, then :wq to save and leave"], ["vim +12 app.py", "open it at line 12"], [":help", "inside vim: the keys you need most"]] },
  less: { synopsis: "less [OPTION]... [FILE]", options: [["-N", "show line numbers"], ["-S", "cut long lines instead of folding them"], ["-i", "ignore case in searches"], ["-F", "just print it if it fits in one screen"], ["+F", "wait for more, like tail -f"], ["+/PATTERN", "start at the first match"]], examples: [["less /etc/services", "Space and b move by pages, / searches, q leaves"], ["ps aux | less", "read a long output"]] },
  more: { synopsis: "more [FILE]", examples: [["more notes.md", "Space goes on, q stops"]] },
  watch: { synopsis: "watch [OPTION]... COMMAND", options: [["-n SECONDS", "how often (2 by default)"], ["-d", "mark what changed"], ["-t", "without the title"], ["-g", "stop when the output changes"]], examples: [["watch -n 1 date", "every second; Ctrl+C stops"], ["watch 'ps aux | tail -3'", "quote a command with pipes"]] },
  htop: { synopsis: "htop", examples: [["htop", "arrows move, F9 or k kills, F5 or t shows the tree, q leaves"]] },
  top: { synopsis: "top [OPTION]...", options: [["-b", "print it once, for a pipe"], ["-d SECONDS", "time between updates"], ["-u USER", "only the processes of USER"], ["-c", "whole commands"]], examples: [["top", "M sorts by memory, k kills, q leaves"], ["top -b -n 1 | head", "a picture of now"]] },
  jobs: { synopsis: "jobs [-l]", options: [["-l", "with process ids"], ["-p", "only process ids"]], examples: [["jobs", "what runs or waits in the background"]] },
  fg: { synopsis: "fg [%JOB]", examples: [["fg", "bring back the last job"], ["fg %2", "or that one"]] },
  bg: { synopsis: "bg [%JOB]", examples: [["bg", "let a job you stopped with Ctrl+Z go on in the background"]] },
  du: { synopsis: "du [OPTION]... [PATH]...", options: [["-h", "sizes like 4.0K"], ["-s", "only the total"], ["-a", "files too"], ["-d N", "how many levels to show"]], examples: [["du -sh *", "how big each thing here is"]] },
  which: { synopsis: "which NAME...", examples: [["which ls", "where a program is"]] },
  sleep: { synopsis: "sleep NUMBER[s|m|h]", examples: [["sleep 2 && echo done", "wait two seconds"]] },
  bash: { synopsis: "bash [-x] [-c COMMAND] [SCRIPT [ARGUMENT]...]", options: [["-x", "show each command before it runs"], ["-c COMMAND", "run this text"]], examples: [["bash script.sh one two", "run a script with arguments"]] },
  ...bytesPages,
  ...textPages,
  ...dataPages,
  ...processPages,
  ...systemPages,
  ...networkPages,
  ln: { synopsis: "ln [OPTION]... TARGET... LINK_NAME|DIRECTORY", options: [["-s", "a symbolic link: a name that points to another path"], ["-f", "replace what has that name"], ["-n", "with -f, replace a link to a directory instead of going into it"], ["-T", "the last name is the link, never a directory to put it in"], ["-r", "work out the path from the link to the target"], ["-v", "say what is made"]], examples: [["ln -s /var/log logs", "logs leads to /var/log"], ["ln -sfn releases/2 current", "move a link to a new version"], ["ln a.txt b.txt", "one file with two names"]] },
  readlink: { synopsis: "readlink [OPTION]... FILE...", options: [["-f", "follow every link, down to the real path"], ["-e", "like -f, but it must exist"], ["-m", "like -f, whatever is missing"], ["-n", "no line break at the end"]], examples: [["readlink current", "where the link points"], ["readlink -f current", "where it ends up"]] },
  realpath: { synopsis: "realpath [OPTION]... FILE...", options: [["-e", "it must exist"], ["-m", "whatever is missing"], ["-s", "leave the links in"], ["--relative-to=DIR", "from that directory"]], examples: [["realpath .", "where you really are"]] },
  unlink: { synopsis: "unlink FILE", examples: [["unlink old", "take one name away"]] },
  systemctl: { synopsis: "systemctl [OPTION]... COMMAND [UNIT]...", options: [["status UNIT", "how it is, its processes and its last lines"], ["start, stop, restart UNIT", "now, until the next change"], ["reload UNIT", "read its configuration again without stopping"], ["enable, disable UNIT", "whether it starts with the computer"], ["is-active, is-enabled UNIT", "one word, and an exit status for scripts"], ["list-units --type=service", "what is running"], ["list-unit-files", "every unit there is"], ["cat UNIT", "the text of its file"], ["daemon-reload", "after you change a unit file"], ["--now", "with enable and disable: start or stop it too"], ["--failed", "only what failed"], ["--no-pager", "print it all"]], examples: [["systemctl status nginx", "is the web server up?"], ["sudo systemctl restart nginx", "stop it and start it"], ["sudo nano /etc/systemd/system/app.service", "write a service of your own; then daemon-reload and enable --now app"]] },
  service: { synopsis: "service NAME start|stop|restart|status   or   service --status-all", examples: [["sudo service nginx restart", "the same as systemctl restart nginx"]] },
  journalctl: { synopsis: "journalctl [OPTION]...", options: [["-u UNIT", "only one service"], ["-n N", "the last N lines (10)"], ["-f", "keep printing what is added; Ctrl+C stops"], ["-b", "since the computer started"], ["-p err", "only errors, or worse"], ["-r", "newest first"], ["-e", "open it at the end"], ["-k", "only the kernel"], ["-g PATTERN", "lines that match"], ["--since WHEN", "today, '10 min ago', '2026-01-31 09:00'"], ["--until WHEN", "the same, for the end"], ["-o FORMAT", "short-iso, cat, json..."], ["--no-pager", "print it all"]], examples: [["journalctl -u nginx -n 20", "the last lines of one service"], ["journalctl -xeu app", "why did it fail?"], ["journalctl -f", "watch everything"]] },
  nginx: { synopsis: "nginx [-t] [-s reload|quit|stop]", options: [["-t", "test the configuration"], ["-s reload", "read it again"], ["-v", "its version"]], examples: [["sudo nginx -t && sudo systemctl reload nginx", "check before you reload"], ["curl localhost", "see what it serves: /var/www/html"]] },
};
