/** Manual pages: the network. */
import type { Manual } from "../manual";

export const networkPages: Record<string, Manual> = {
  ip: { synopsis: "ip [OPTION]... address|route|link|neigh [show]", options: [["-br", "one line for each"], ["-4, -6", "only that kind of address"], ["-o", "each interface on one line"], ["addr show eth0", "only one"], ["route get ADDRESS", "which way goes to it"]], examples: [["ip -br addr", "the addresses of this computer"], ["ip route", "which way is out: default via"], ["ip a | grep inet", "only the addresses"]] },
  ifconfig: { synopsis: "ifconfig [INTERFACE]", examples: [["ifconfig eth0", "the older ip addr"]] },
  traceroute: { synopsis: "traceroute [-n] HOST", options: [["-n", "only addresses"], ["-m N", "N steps at most (30)"]], examples: [["traceroute example.com", "the computers on the way (made up here)"]] },
  curl: {
    synopsis: "curl [OPTION]... URL...",
    options: [
      ["-o FILE", "save it to a file"], ["-O", "save it with its own name"], ["-L", "follow redirects"], ["-i, -I", "with the headers; only the headers"], ["-s, -S", "print no progress and no errors; -sS, only errors"], ["-f", "fail when the server answers 400 or more"], ["-v", "show the whole conversation"],
      ["-X METHOD", "PUT, DELETE, PATCH..."], ["-d DATA", "send a form; @FILE reads it from a file"], ["--json DATA", "send JSON, with its headers"], ["--data-urlencode N=V", "escape what needs it"], ["-G", "put the data in the address"], ["-H 'NAME: VALUE'", "add a header"], ["-u USER:PASSWORD", "sign in"], ["-A, -e, -b", "agent, referer, cookies"], ["-w FORMAT", "print %{http_code}, %{time_total}..."],
    ],
    examples: [
      ["curl -fsSL http://example.com -o page.html", "what scripts do: quiet, and fail if it fails"], ["curl -s -o /dev/null -w '%{http_code}\\n' example.com", "is it up?"],
      ["curl --json '{\"name\":\"ana\"}' httpbin.org/post", "call an API; httpbin answers with what it got"], ["curl -s httpbin.org/json | jq .slideshow.title", "with jq"],
    ],
  },
  wget: { synopsis: "wget [OPTION]... URL...", options: [["-O FILE", "name of the file; - for the screen"], ["-q", "print nothing"], ["-nv", "print one line"], ["-P DIR", "save in that directory"], ["-nc", "skip what is already there"], ["-S", "show the headers"], ["--spider", "only see whether it is there"], ["--header=TEXT", "add a header"], ["--post-data=TEXT", "send a form"]], examples: [["wget http://example.com", "save a page"], ["wget -qO- example.com | head", "to a pipe"]] },
  dig: { synopsis: "dig [@SERVER] NAME [TYPE] [+OPTION]...", options: [["+short", "only the answer"], ["+noall +answer", "only the lines of the answer"], ["A, MX, NS, TXT...", "which record (A)"], ["-x ADDRESS", "from an address to a name"]], examples: [["dig +short example.com", "its address"], ["dig example.com MX", "who takes its mail; here only example.com has more than an address"]] },
  host: { synopsis: "host [-t TYPE] NAME", options: [["-t TYPE", "MX, NS, TXT..."]], examples: [["host example.com", "its address, in words"]] },
  whois: { synopsis: "whois NAME", examples: [["whois example.com", "who registered a name; it needs the real internet, so here it fails"]] },
  ss: { synopsis: "ss [OPTION]... [sport = :PORT]", options: [["-t, -u", "TCP, UDP"], ["-l", "only what waits for connections"], ["-a", "everything"], ["-n", "numbers, not names"], ["-p", "with the program; root sees them all"], ["-s", "a summary"], ["-H", "without titles"]], examples: [["ss -tln", "which ports are open, and for whom"], ["sudo ss -tulpn", "and which program has them"]] },
  netstat: { synopsis: "netstat [OPTION]...", options: [["-t, -u", "TCP, UDP"], ["-l, -a", "only what waits; everything"], ["-n", "numbers, not names"], ["-p", "with the program"], ["-r", "the routes"]], examples: [["sudo netstat -tulpn", "the older ss -tulpn"], ["netstat -rn", "the older ip route"]] },
  nc: { synopsis: "nc [-z] [-v] [-w SECONDS] HOST PORT[-PORT]", options: [["-z", "only try the port"], ["-v", "say how it went"], ["-w N", "give up after N seconds"], ["-u", "UDP"]], examples: [["nc -zv localhost 22", "is the port open?"], ["printf 'GET / HTTP/1.0\\r\\n\\r\\n' | nc example.com 80", "talk to a server by hand"]] },
  telnet: { synopsis: "telnet HOST [PORT]", examples: [["telnet localhost 22", "Connected means that something answers; Ctrl+D leaves"]] },
  ssh: { synopsis: "ssh [OPTION]... [USER@]HOST [COMMAND]", options: [["-p PORT", "another port (22)"], ["-i FILE", "with this key"], ["-l USER", "as USER"]], examples: [["ssh localhost", "open a session here: the only computer there is"], ["ssh localhost uptime", "run one command there and come back"]] },
  scp: { synopsis: "scp [OPTION]... SOURCE... [USER@HOST:]DESTINATION", options: [["-r", "directories and what they hold"], ["-P PORT", "another port (22)"], ["-p", "keep the dates"], ["-q", "say nothing"]], examples: [["scp notes.md localhost:/tmp/", "a path after the : is on the other side"]] },
  "ssh-keygen": { synopsis: "ssh-keygen [OPTION]...", options: [["-t TYPE", "ed25519, rsa or ecdsa"], ["-b BITS", "size of an rsa key (3072)"], ["-C TEXT", "a comment: whose it is"], ["-f FILE", "where to save it"], ["-N TEXT", "the passphrase; '' for none"], ["-l", "the fingerprint of a key; -v draws it"], ["-R HOST", "forget the key of a computer"]], examples: [["ssh-keygen -t ed25519 -C ana@laptop", "it asks for the rest"], ["cat ~/.ssh/id_ed25519.pub", "what you give to GitHub or a server; never the other file"]] },
};
