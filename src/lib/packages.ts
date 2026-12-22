/**
 * The packages of the distribution, and which are on a computer. Containers
 * use the same list: there, Alpine may have its own name for one.
 */
import { NGINX_FILES } from "./nginxFiles";
import { UNIT_DIRECTORY, UNIT_FILES } from "./unitFiles";
import { BINARY, type VirtualFileSystem } from "./vfs";

export interface Package {
  name: string;
  version: string;
  /** Installed size, in KiB. */
  size: number;
  section: string;
  description: string;
  programs: string[];
  /** Alpine's name for it, when it is another. */
  apk?: string;
  depends?: string[];
  /** Every system has it, images too, and nobody should remove it. */
  essential?: boolean;
  /** It is not on a computer until someone installs it. */
  extra?: boolean;
  /** Only some computers come with it: their session says so. */
  special?: boolean;
  /** Images have it, or not, as they like, and say nothing about it. */
  hidden?: boolean;
  /** Files in /etc and /var it brings, which stay until it is purged. */
  config?: Record<string, string>;
}

type Options = Partial<Omit<Package, "name" | "version" | "size" | "section" | "description" | "programs">>;
const p = (name: string, version: string, size: number, section: string, description: string, programs = "", options: Options = {}): Package => ({ name, version, size, section, description, programs: programs.split(" ").filter(Boolean), ...options });

const base = { essential: true, hidden: true };
const system = { hidden: true };
const extra = { extra: true };

export const PACKAGES: Package[] = [
  p("adduser", "3.137ubuntu1", 452, "admin", "add and remove users and groups", "adduser deluser addgroup delgroup", { ...system, depends: ["passwd"] }),
  p("apt", "2.8.3", 4108, "admin", "commandline package manager", "apt apt-get apt-cache apt-mark", system),
  p("bash", "5.2.21-2ubuntu4", 1900, "shells", "GNU Bourne Again SHell", "bash", { essential: true }),
  p("bc", "1.07.1-3ubuntu4", 213, "math", "GNU bc arbitrary precision calculator language", "bc", system),
  p("binutils", "2.42-4ubuntu2.3", 18, "devel", "GNU assembler, linker and binary utilities", "strings", system),
  p("bsdextrautils", "2.39.3-9ubuntu6.1", 345, "utils", "extra utilities from 4.4BSD-Lite", "col column hd hexdump look ul", system),
  p("build-essential", "12.10ubuntu1", 17, "devel", "Informational list of build-essential packages", "", { ...extra, apk: "build-base", depends: ["gcc", "g++", "make"] }),
  p("bzip2", "1.0.8-5.1build0.1", 109, "utils", "high-quality block-sorting file compressor - utilities", "bzip2 bunzip2 bzcat", system),
  p("ca-certificates", "20240203", 314, "misc", "Common CA certificates", "", { depends: ["openssl"] }),
  p("cmatrix", "2.0-6", 52, "misc", "simulates the display from \"The Matrix\"", "cmatrix", extra),
  p("containerd.io", "1.6.25-1", 86_940, "devel", "An open and reliable container runtime", "containerd", { special: true, hidden: true }),
  p("coreutils", "9.4-3ubuntu6", 6944, "utils", "GNU core utilities", "[ arch b2sum base32 base64 basename cat chgrp chmod chown cksum cp csplit cut date dd df dirname du echo env expand expr factor false fmt fold groups head id install join ln ls md5sum mkdir mktemp mv nice nl nohup nproc numfmt od paste pr printenv printf pwd readlink realpath rm rmdir seq sha1sum sha224sum sha256sum sha384sum sha512sum shred shuf sleep sort split stat stty sum sync tac tail tee test timeout touch tr true truncate tsort tty uname unexpand uniq unlink users wc who whoami yes", base),
  p("cowsay", "3.03+dfsg2-8", 93, "games", "configurable talking cow", "cowsay cowthink", { ...extra, depends: ["perl"] }),
  p("cron", "3.0pl1-184ubuntu2", 246, "admin", "process scheduling daemon", "cron crontab", system),
  p("curl", "8.5.0-2ubuntu10.6", 534, "web", "command line tool for transferring data with URL syntax", "curl"),
  p("dash", "0.5.12-6ubuntu5", 187, "shells", "POSIX-compliant shell", "sh", base),
  p("dbus", "1.14.10-4ubuntu4", 167, "admin", "simple interprocess messaging system (system message bus)", "", system),
  p("debianutils", "5.17build1", 224, "utils", "Miscellaneous utilities specific to Debian", "which run-parts", base),
  p("diffutils", "1:3.10-1build1", 452, "utils", "File comparison utilities", "diff cmp comm sdiff", base),
  p("dnsutils", "1:9.18.30-0ubuntu0.24.04.2", 404, "net", "Clients provided with BIND 9", "nslookup dig host", { apk: "bind-tools" }),
  p("docker-ce", "5:24.0.7-1", 112_785, "admin", "Docker: the open-source application container engine", "docker dockerd", { special: true, hidden: true, depends: ["containerd.io"] }),
  p("dos2unix", "7.5.1-1", 1454, "text", "convert text file line endings between CRLF and LF", "dos2unix unix2dos", system),
  p("dpkg", "1.22.6ubuntu6.1", 6238, "admin", "Debian package management system", "dpkg dpkg-query update-alternatives", base),
  p("figlet", "2.2.5-3", 692, "text", "Make large character ASCII banners out of ordinary text", "figlet", extra),
  p("file", "1:5.45-3build1", 63, "utils", "Recognize the type of data in a file using \"magic\" numbers", "file"),
  p("findutils", "4.9.0-5build1", 552, "utils", "utilities for finding files--find, xargs", "find xargs", base),
  p("fortune-mod", "1:1.99.1-7.3build1", 96, "games", "provides fortune cookies on demand", "fortune", extra),
  p("g++", "4:13.2.0-7ubuntu1", 13, "devel", "GNU C++ compiler", "g++", { ...extra, depends: ["gcc"] }),
  p("gcc", "4:13.2.0-7ubuntu1", 37, "devel", "GNU C compiler", "gcc cc", extra),
  p("gettext-base", "0.21-14ubuntu2", 254, "utils", "GNU Internationalization utilities for the base system", "envsubst", { ...system, apk: "gettext" }),
  p("git", "1:2.43.0-1ubuntu7.1", 21_708, "vcs", "fast, scalable, distributed revision control system", "git", { depends: ["perl"] }),
  p("gnupg", "2.4.4-2ubuntu17", 509, "utils", "GNU privacy guard - a free PGP replacement", "gpg"),
  p("grep", "3.11-4build1", 344, "utils", "GNU grep, egrep and fgrep", "grep egrep fgrep", base),
  p("gzip", "1.12-1ubuntu3", 244, "utils", "GNU compression utilities", "gzip gunzip zcat zless zgrep", base),
  p("hostname", "3.23+nmu2ubuntu2", 46, "admin", "utility to set/show the host name or domain name", "hostname", base),
  p("htop", "3.3.0-4build1", 434, "utils", "interactive processes viewer", "htop", system),
  p("inetutils-telnet", "2:2.5-3ubuntu4", 268, "net", "telnet client", "telnet", { ...system, apk: "busybox-extras" }),
  p("iproute2", "6.1.0-1ubuntu6", 2888, "net", "networking and traffic control tools", "ss ip"),
  p("iputils-ping", "3:20240117-1build1", 100, "net", "Tools to test the reachability of network hosts", "ping", { apk: "iputils" }),
  p("jq", "1.7.1-3build1", 109, "utils", "lightweight and flexible command-line JSON processor", "jq"),
  p("less", "590-2ubuntu2.1", 309, "text", "pager program similar to more", "less"),
  p("libc-bin", "2.39-0ubuntu8.3", 2185, "libs", "GNU C Library: Binaries", "getent ldd locale", base),
  p("libc6", "2.39-0ubuntu8.3", 13_429, "libs", "GNU C Library: Shared libraries", "", base),
  p("logrotate", "3.21.0-2build1", 140, "admin", "Log rotation utility", "", system),
  p("lolcat", "100.0.1-3", 33, "games", "colorful `cat`", "lolcat", extra),
  p("lsb-release", "12.0-2", 53, "misc", "Linux Standard Base version reporting utility (minimal implementation)", "lsb_release", system),
  p("lsof", "4.95.0-1build3", 475, "utils", "utility to list open files", "lsof", system),
  p("make", "4.3-4.1build2", 404, "devel", "utility for directing compilation", "make", extra),
  p("man-db", "2.12.0-4build2", 3083, "doc", "tools for reading manual pages", "man apropos whatis", { apk: "mandoc" }),
  p("mawk", "1.3.4.20240123-1build1", 273, "interpreters", "Pattern scanning and text processing language", "awk", base),
  p("mount", "2.39.3-9ubuntu6.1", 375, "admin", "tools for mounting and manipulating filesystems", "mount umount", system),
  p("nano", "7.2-2ubuntu0.1", 836, "editors", "small, friendly text editor inspired by Pico", "nano"),
  p("ncal", "12.1.8", 61, "utils", "display a calendar and the date of Easter", "cal ncal", system),
  p("ncurses-bin", "6.4+20240113-1ubuntu2", 642, "utils", "terminal-related programs and man pages", "clear", { ...base, apk: "ncurses" }),
  p("net-tools", "2.10-0.1ubuntu4", 816, "net", "NET-3 networking toolkit", "netstat ifconfig route arp"),
  p("netcat-openbsd", "1.226-1ubuntu2", 106, "net", "TCP/IP swiss army knife", "nc netcat", system),
  p("nginx", "1.24.0-2ubuntu7.1", 1391, "web", "small, powerful, scalable web/proxy server", "nginx", { special: true, hidden: true, config: NGINX_FILES }),
  p("nodejs", "18.19.1+dfsg-6ubuntu5", 180, "javascript", "evented I/O for V8 javascript - runtime executable", "node", extra),
  p("npm", "9.2.0~ds1-2", 3184, "javascript", "package manager for Node.js", "npm npx", { ...extra, depends: ["nodejs"] }),
  p("openssh-client", "1:9.6p1-3ubuntu13.5", 3307, "net", "secure shell (SSH) client, for secure access to remote machines", "ssh scp sftp ssh-keygen ssh-copy-id ssh-agent ssh-add"),
  p("openssh-server", "1:9.6p1-3ubuntu13.5", 2042, "net", "secure shell (SSH) server, for secure access from remote machines", "sshd", { hidden: true, depends: ["openssh-client"] }),
  p("openssl", "3.0.13-0ubuntu3.4", 1885, "utils", "Secure Sockets Layer toolkit - cryptographic utility", "openssl"),
  p("passwd", "1:4.13+dfsg1-4ubuntu3", 2419, "admin", "change and administer password and group data", "passwd chage chpasswd useradd userdel usermod groupadd groupdel groupmod gpasswd chsh vipw", base),
  p("patch", "2.7.6-7build3", 223, "vcs", "Apply a diff file to an original", "patch", system),
  p("perl", "5.38.2-3.2build2", 674, "perl", "Larry Wall's Practical Extraction and Report Language", "", system),
  p("plocate", "1.1.19-2ubuntu2", 514, "utils", "much faster locate", "locate updatedb", system),
  p("procps", "2:4.0.4-4ubuntu3", 1800, "admin", "/proc file system utilities", "ps top free uptime pgrep pkill watch vmstat w pidof sysctl"),
  p("psmisc", "23.7-1build1", 596, "admin", "utilities that use the proc file system", "killall pstree fuser", system),
  p("python3", "3.12.3-0ubuntu2", 81, "python", "interactive high-level object-oriented language (default python3 version)", "python3"),
  p("python3-pip", "24.0+dfsg-1ubuntu1.1", 6862, "python", "Python package installer", "pip pip3", { ...extra, apk: "py3-pip", depends: ["python3"] }),
  p("rename", "2.02-1", 60, "perl", "Perl extension for renaming multiple files", "rename", { ...system, depends: ["perl"] }),
  p("rsync", "3.2.7-1ubuntu1", 787, "net", "fast, versatile, remote (and local) file-copying tool", "rsync", system),
  p("rsyslog", "8.2312.0-3ubuntu9", 1840, "admin", "reliable system and kernel logging daemon", "rsyslogd", system),
  p("sed", "4.9-2build1", 340, "utils", "GNU stream editor for filtering/transforming text", "sed", base),
  p("sl", "5.02-1", 60, "games", "Correct you if you type `sl' by mistake", "sl", extra),
  p("sudo", "1.9.15p5-3ubuntu5", 3472, "admin", "Provide limited super user privileges to specific users", "sudo visudo"),
  p("systemd", "255.4-1ubuntu8", 11_752, "admin", "system and service manager", "systemctl journalctl hostnamectl timedatectl loginctl systemd-analyze", system),
  p("sysvinit-utils", "3.08-6ubuntu3", 82, "admin", "System-V-like utilities", "service", system),
  p("tar", "1.35+dfsg-3build1", 720, "utils", "GNU version of the tar archiving utility", "tar", base),
  p("tmux", "3.4-1ubuntu0.1", 1160, "admin", "terminal multiplexer", "tmux", { ...system, extra: true }),
  p("traceroute", "1:2.1.5-1", 158, "net", "Traces the route taken by packets over an IPv4/IPv6 network", "traceroute"),
  p("tree", "2.1.1-2ubuntu3", 111, "utils", "displays an indented directory tree, in color", "tree"),
  p("tzdata", "2024a-3ubuntu1", 1391, "localization", "time zone and daylight-saving time data"),
  p("unzip", "6.0-28ubuntu4", 375, "utils", "De-archiver for .zip files", "unzip"),
  p("util-linux", "2.39.3-9ubuntu6.1", 3439, "utils", "miscellaneous system utilities", "agetty dmesg flock getopt last lastb logger lsblk lscpu more nologin renice rev script setsid su whereis", base),
  p("uuid-runtime", "2.39.3-9ubuntu6.1", 126, "utils", "runtime components for the Universally Unique ID library", "uuidgen", { ...system, apk: "util-linux-misc" }),
  p("vim", "2:9.1.0016-1ubuntu7.3", 4112, "editors", "Vi IMproved - enhanced vi editor", "vim vi"),
  p("wget", "1.21.4-1ubuntu4.1", 916, "web", "retrieves files from the web", "wget"),
  p("whois", "5.5.22", 380, "net", "intelligent WHOIS client", "whois", system),
  p("xxd", "2:9.1.0016-1ubuntu7.3", 274, "editors", "tool to make (or reverse) a hex dump", "xxd", system),
  p("xz-utils", "5.6.1+really5.4.5-1", 732, "utils", "XZ-format compression utilities", "xz unxz xzcat", system),
  p("zip", "3.0-13build1", 536, "utils", "Archiver for .zip files", "zip"),
];

export const findPackage = (name: string): Package | undefined => PACKAGES.find((x) => x.name === name);

/** Servers with a file to run, although nobody types their name. */
const DAEMONS = new Set(["sshd", "cron", "rsyslogd", "containerd", "dockerd", "nologin", "agetty"]);

/** Servers that are not in $PATH. */
const SERVERS: Record<string, string[]> = { systemd: ["/usr/lib/systemd/systemd-journald", "/usr/lib/systemd/systemd-logind"], dbus: ["/usr/bin/dbus-daemon"] };

/** What is installed on a computer that is not a container. */
export class Packages {
  constructor(
    private readonly vfs: VirtualFileSystem,
    /** Whether the playground can run a program. */
    readonly works: (program: string) => boolean,
    /** Special packages this computer comes with. */
    private readonly own: string[]
  ) {}

  /** What was on it from the start. A program that does not exist here is not mentioned. */
  private isStandard(x: Package): boolean {
    if (x.special) return this.own.includes(x.name);
    return !x.extra && (x.programs.length === 0 || x.programs.some((n) => this.works(n) || DAEMONS.has(n)));
  }

  isInstalled(x: Package): boolean {
    const { installed, removed } = this.vfs.state;
    return installed?.includes(x.name) || (this.isStandard(x) && !removed?.includes(x.name));
  }

  installed(): Package[] {
    return PACKAGES.filter((x) => this.isInstalled(x));
  }

  /** Removed, but its configuration is still there. */
  hasLeftovers(x: Package): boolean {
    return !this.isInstalled(x) && Object.keys(x.config ?? {}).some((path) => this.vfs.getItem(path.replace(/\/$/, "")) !== null);
  }

  add(x: Package): void {
    const { state } = this.vfs;
    state.removed = state.removed?.filter((n) => n !== x.name);
    if (!this.isStandard(x)) state.installed = [...new Set([...(state.installed ?? []), x.name])];
    // Files someone deleted by hand come back with their package.
    state.deleted = state.deleted?.filter((path) => !this.filesOf(x).includes(path));
  }

  drop(x: Package): void {
    const { state } = this.vfs;
    state.installed = state.installed?.filter((n) => n !== x.name);
    if (this.isStandard(x)) state.removed = [...new Set([...(state.removed ?? []), x.name])];
  }

  /** Programs of the packages that are here, out of these. Those of no package always are. */
  present(all: string[]): string[] {
    const owned = new Map(PACKAGES.flatMap((x) => x.programs.map((n) => [n, x] as const)));
    const here = this.installed();
    const added = here.filter((x) => !this.isStandard(x)).flatMap((x) => x.programs);
    return [...new Set([...all.filter((n) => !owned.has(n) || here.includes(owned.get(n)!)), ...here.flatMap((x) => x.programs).filter((n) => DAEMONS.has(n)), ...added])];
  }

  /** Files of the packages that are here, besides programs: path -> content. */
  files(): Record<string, string> {
    return Object.fromEntries(this.installed().flatMap((x) => [...Object.entries(UNIT_FILES[x.name] ?? {}).map(([name, text]) => [`${UNIT_DIRECTORY}/${name}`, text]), ...(SERVERS[x.name] ?? []).map((path) => [path, BINARY])]));
  }

  /** Every file a package brings. */
  filesOf(x: Package): string[] {
    return [...x.programs.filter((n) => this.works(n) || DAEMONS.has(n) || x.extra).map((n) => `${directoryOf(n)}/${n}`), ...Object.keys(UNIT_FILES[x.name] ?? {}).map((n) => `${UNIT_DIRECTORY}/${n}`), ...(SERVERS[x.name] ?? []), `/usr/share/doc/${x.name}/copyright`, ...Object.keys(x.config ?? {}).map((f) => f.replace(/\/$/, ""))].sort();
  }
}

/** Programs only an administrator needs. */
const ADMIN = new Set("addgroup adduser agetty chgpasswd chpasswd chroot cron delgroup deluser fdisk fsck groupadd groupdel groupmod ifconfig init invoke-rc.d iptables ldconfig losetup lsmod mkfs modprobe netplan nginx nologin poweroff reboot route rsyslogd service shutdown sshd swapon sysctl update-rc.d useradd userdel usermod vipw visudo".split(" "));
const GAMES = new Set(["cowsay", "cowthink", "fortune", "lolcat", "sl"]);
export const directoryOf = (program: string) => (ADMIN.has(program) ? "/usr/sbin" : GAMES.has(program) ? "/usr/games" : "/usr/bin");
