/**
 * The files a server has from the day it is installed, besides the user's own.
 * `withSystemFiles` adds the ones that are missing, so older saves get them too.
 * What only shows the state of the machine (/proc, /dev, the programs) is in
 * liveFiles.ts and is never saved.
 */
import { KERNEL_MESSAGES } from "./hardware";
import { logTime } from "./journal";
import { NGINX_FILES } from "./nginxFiles";
import { FileSystemData, FileSystemItem, newDirectory, newFile, newLink } from "./vfs";

const PASSWD = `root:x:0:0:root:/root:/bin/bash
daemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin
bin:x:2:2:bin:/bin:/usr/sbin/nologin
sys:x:3:3:sys:/dev:/usr/sbin/nologin
sync:x:4:65534:sync:/bin:/bin/sync
man:x:6:12:man:/var/cache/man:/usr/sbin/nologin
mail:x:8:8:mail:/var/mail:/usr/sbin/nologin
www-data:x:33:33:www-data:/var/www:/usr/sbin/nologin
backup:x:34:34:backup:/var/backups:/usr/sbin/nologin
_apt:x:42:65534::/nonexistent:/usr/sbin/nologin
nobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin
systemd-network:x:998:998:systemd Network Management:/:/usr/sbin/nologin
messagebus:x:101:101::/nonexistent:/usr/sbin/nologin
syslog:x:102:102::/nonexistent:/usr/sbin/nologin
sshd:x:103:65534::/run/sshd:/usr/sbin/nologin
user:x:1000:1000:Playground user:/home/user:/bin/bash
`;

const GROUP = `root:x:0:
daemon:x:1:
bin:x:2:
sys:x:3:
adm:x:4:syslog,user
tty:x:5:
disk:x:6:
man:x:12:
mail:x:8:
sudo:x:27:user
www-data:x:33:
backup:x:34:
shadow:x:42:
users:x:100:
messagebus:x:101:
syslog:x:102:
systemd-journal:x:999:
systemd-network:x:998:
crontab:x:997:
nogroup:x:65534:
user:x:1000:
`;

const shadow = () => PASSWD.split("\n").filter(Boolean).map((l) => `${l.split(":")[0]}:${["root", "user"].includes(l.split(":")[0]) ? "*" : "!"}:20000:0:99999:7:::\n`).join("");

const SERVICES: [name: string, port: number, protocols: string, alias?: string][] = [
  ["echo", 7, "tcp udp"], ["discard", 9, "tcp udp", "sink null"], ["ftp-data", 20, "tcp"], ["ftp", 21, "tcp"], ["ssh", 22, "tcp"], ["telnet", 23, "tcp"], ["smtp", 25, "tcp", "mail"], ["time", 37, "tcp udp", "timserver"], ["whois", 43, "tcp", "nicname"],
  ["domain", 53, "tcp udp"], ["bootps", 67, "udp"], ["bootpc", 68, "udp"], ["tftp", 69, "udp"], ["http", 80, "tcp", "www"], ["kerberos", 88, "tcp udp", "kerberos5 krb5"], ["pop3", 110, "tcp", "pop-3"], ["ntp", 123, "udp"], ["imap2", 143, "tcp", "imap"], ["snmp", 161, "tcp udp"],
  ["ldap", 389, "tcp udp"], ["https", 443, "tcp udp"], ["submission", 587, "tcp"], ["ldaps", 636, "tcp udp"], ["imaps", 993, "tcp"], ["pop3s", 995, "tcp"], ["nfs", 2049, "tcp udp"], ["mysql", 3306, "tcp"], ["ms-wbt-server", 3389, "tcp"], ["postgresql", 5432, "tcp", "postgres"], ["redis", 6379, "tcp"], ["http-alt", 8080, "tcp udp", "webcache"],
];

const servicesFile = () =>
  "# Network services, Internet style\n#\n# service-name  port/protocol  [aliases ...]\n\n" +
  SERVICES.flatMap(([name, port, protocols, alias = ""]) => protocols.split(" ").map((p) => `${name.padEnd(16)}${`${port}/${p}`.padEnd(16)}${alias}`.trimEnd() + "\n")).join("");

const SSHD_CONFIG = `# This is the sshd server system-wide configuration file.  See
# sshd_config(5) for more information.

Include /etc/ssh/sshd_config.d/*.conf

#Port 22
#ListenAddress 0.0.0.0

#LoginGraceTime 2m
#PermitRootLogin prohibit-password
#MaxAuthTries 6

#PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no

UsePAM yes
X11Forwarding yes
PrintMotd no
AcceptEnv LANG LC_*
Subsystem	sftp	/usr/lib/openssh/sftp-server
`;

const CRONTAB = `# /etc/crontab: system-wide crontab
# Unlike any other crontab you don't have to run the \`crontab'
# command to install the new version when you edit this file.
# This file also has a username field, that none of the other crontabs do.

SHELL=/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin

# .---------------- minute (0 - 59)
# |  .------------- hour (0 - 23)
# |  |  .---------- day of month (1 - 31)
# |  |  |  .------- month (1 - 12) OR jan,feb,mar,apr ...
# |  |  |  |  .---- day of week (0 - 6) (Sunday=0 or 7) OR sun,mon,tue,wed,thu,fri,sat
# |  |  |  |  |
# *  *  *  *  * user-name command to be executed
17 *	* * *	root	cd / && run-parts --report /etc/cron.hourly
25 6	* * *	root	test -x /usr/sbin/anacron || { cd / && run-parts --report /etc/cron.daily; }
47 6	* * 7	root	test -x /usr/sbin/anacron || { cd / && run-parts --report /etc/cron.weekly; }
52 6	1 * *	root	test -x /usr/sbin/anacron || { cd / && run-parts --report /etc/cron.monthly; }
`;

const SUDOERS = `#
# This file MUST be edited with the 'visudo' command as root.
#
Defaults	env_reset
Defaults	secure_path="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

# User privilege specification
root	ALL=(ALL:ALL) ALL

# Members of the admin group may gain root privileges
%admin ALL=(ALL) ALL

# Allow members of group sudo to execute any command
%sudo	ALL=(ALL:ALL) NOPASSWD: ALL

@includedir /etc/sudoers.d
`;

const LOGIN_DEFS = `# /etc/login.defs - Configuration control definitions for the login package.
MAIL_DIR        /var/mail
UMASK           022
HOME_MODE       0750
PASS_MAX_DAYS   99999
PASS_MIN_DAYS   0
PASS_WARN_AGE   7
UID_MIN         1000
UID_MAX         60000
GID_MIN         1000
GID_MAX         60000
ENCRYPT_METHOD  SHA512
`;

/** path -> content, and the mode or the group when they are not the usual ones. */
type Spec = string | { content: string; mode?: string; group?: string; owner?: string };

const etc = (hostname: string): Record<string, Spec> => ({
  "/etc/hostname": `${hostname}\n`,
  "/etc/hosts": `127.0.0.1 localhost\n127.0.1.1 ${hostname}\n\n# The following lines are desirable for IPv6 capable hosts\n::1     ip6-localhost ip6-loopback\nfe00::0 ip6-localnet\nff02::1 ip6-allnodes\nff02::2 ip6-allrouters\n`,
  "/etc/os-release": 'PRETTY_NAME="Playground Linux 1.0"\nNAME="Playground Linux"\nVERSION_ID="1.0"\nVERSION="1.0"\nID=playground\nID_LIKE="ubuntu debian"\nHOME_URL="https://github.com/joegsuero/terminal-playground"\n',
  "/etc/issue": "Playground Linux 1.0 \\n \\l\n\n",
  "/etc/debian_version": "trixie/sid\n",
  "/etc/fstab": "# /etc/fstab: static file system information.\n#\n# <file system> <mount point>   <type>  <options>       <dump>  <pass>\n/dev/sda1       /               ext4    errors=remount-ro 0       1\n/dev/sda2       /home           ext4    defaults        0       2\ntmpfs           /tmp            tmpfs   defaults,nosuid,nodev 0   0\n",
  "/etc/services": servicesFile(),
  "/etc/protocols": "# Internet (IP) protocols\nip\t0\tIP\nicmp\t1\tICMP\ntcp\t6\tTCP\nudp\t17\tUDP\nipv6\t41\tIPv6\n",
  "/etc/resolv.conf": "# This is /run/systemd/resolve/stub-resolv.conf managed by man:systemd-resolved(8).\nnameserver 192.0.2.53\noptions edns0 trust-ad\nsearch .\n",
  "/etc/nsswitch.conf": "passwd:         files systemd\ngroup:          files systemd\nshadow:         files\n\nhosts:          files dns\nnetworks:       files\nservices:       db files\n",
  "/etc/passwd": PASSWD,
  "/etc/group": GROUP,
  "/etc/shadow": { content: shadow(), mode: "-rw-r-----", group: "shadow" },
  "/etc/shells": "# /etc/shells: valid login shells\n/bin/sh\n/usr/bin/sh\n/bin/bash\n/usr/bin/bash\n/bin/rbash\n/usr/bin/rbash\n",
  "/etc/login.defs": LOGIN_DEFS,
  "/etc/sudoers": { content: SUDOERS, mode: "-r--r-----" },
  "/etc/sudoers.d/README": { content: "# Files in this directory are read by sudo. Edit them with visudo -f.\n", mode: "-r--r-----" },
  "/etc/crontab": CRONTAB,
  "/etc/timezone": "Etc/UTC\n",
  "/etc/environment": 'PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games:/usr/local/games"\n',
  "/etc/profile": '# /etc/profile: system-wide .profile file for the Bourne shell (sh(1))\n\nif [ "${PS1-}" ] && [ -f /etc/bash.bashrc ]; then\n  . /etc/bash.bashrc\nfi\n',
  "/etc/bash.bashrc": "# System-wide .bashrc file for interactive bash(1) shells.\n",
  "/etc/skel/.bashrc": "# ~/.bashrc: executed by bash(1) for non-login shells.\n",
  "/etc/skel/.profile": "# ~/.profile: executed by the command interpreter for login shells.\n",
  "/etc/ssh/sshd_config": SSHD_CONFIG,
  "/etc/ssh/ssh_config": "Host *\n    SendEnv LANG LC_*\n    HashKnownHosts yes\n    GSSAPIAuthentication yes\n",
  "/etc/apt/sources.list": "# See http://help.ubuntu.com/community/UpgradeNotes for how to upgrade to\n# newer versions of the distribution.\ndeb http://archive.ubuntu.com/ubuntu/ noble main restricted universe\ndeb http://archive.ubuntu.com/ubuntu/ noble-updates main restricted universe\ndeb http://security.ubuntu.com/ubuntu/ noble-security main restricted universe\n",
  "/etc/logrotate.conf": "weekly\nrotate 4\ncreate\ninclude /etc/logrotate.d\n",
  "/etc/sysctl.conf": "# /etc/sysctl.conf - Configuration file for setting system variables\n#net.ipv4.ip_forward=1\n",
});

/** What the logs already say: the computer started a while ago, and someone tried to get in. */
const logs = (hostname: string): Record<string, Spec> => {
  const start = Date.now() - 84 * 60_000;
  const lines = (list: [seconds: number, who: string, text: string][]) => list.map(([s, who, text]) => `${logTime(new Date(start + s * 1000))} ${hostname} ${who}: ${text}\n`).join("");
  const booting = KERNEL_MESSAGES.map(([at, , text]): [number, string, string] => {
    // systemd writes there too while nothing else can keep its messages.
    const [, who, words] = text.match(/^(systemd\[1\]): (.*)/) ?? ["", "kernel", text];
    return [Math.floor(at), who, words];
  });
  const protect = { mode: "-rw-r-----", owner: "syslog", group: "adm" };
  return {
    "/var/log/syslog": {
      ...protect,
      content: lines([
        ...booting,
        [3, "systemd[1]", "Starting rsyslog.service - System Logging Service..."],
        [3, "systemd[1]", "Started cron.service - Regular background program processing daemon."],
        [4, "systemd[1]", "Started ssh.service - OpenBSD Secure Shell server."],
        [4, "systemd[1]", "Reached target multi-user.target - Multi-User System."],
        [5, "systemd[1]", "Startup finished in 2.131s (kernel) + 3.902s (userspace) = 6.033s."],
        [1020, "CRON[1101]", "(root) CMD (cd / && run-parts --report /etc/cron.hourly)"],
      ]),
    },
    "/var/log/auth.log": {
      ...protect,
      content: lines([
        [4, "sshd[812]", "Server listening on 0.0.0.0 port 22."],
        [1800, "sshd[901]", "Failed password for root from 203.0.113.9 port 50412 ssh2"],
        [1803, "sshd[901]", "Failed password for root from 203.0.113.9 port 50412 ssh2"],
        [1809, "sshd[901]", "Connection closed by authenticating user root 203.0.113.9 port 50412 [preauth]"],
        [2400, "sshd[934]", "Accepted publickey for user from 192.0.2.10 port 40022 ssh2: ED25519 SHA256:uJ4rUZk3mXo2yqPcw7J5T0a9QfH1sVbN8dLeK6gRtWA"],
        [2400, "sshd[934]", "pam_unix(sshd:session): session opened for user user(uid=1000) by user(uid=0)"],
      ]),
    },
    "/var/log/kern.log": { ...protect, content: lines(booting.filter(([, who]) => who === "kernel")) },
    "/var/log/dpkg.log": "",
    "/var/log/apt/history.log": "",
  };
};

const DIRECTORIES: Record<string, { mode?: string; group?: string; owner?: string }> = {
  "/boot": {}, "/dev": {}, "/etc": {}, "/home": {}, "/media": {}, "/mnt": {}, "/opt": {}, "/proc": { mode: "dr-xr-xr-x" }, "/root": { mode: "drwx------" }, "/run": {}, "/srv": {}, "/sys": { mode: "dr-xr-xr-x" },
  "/tmp": { mode: "drwxrwxrwt" }, "/usr": {}, "/usr/bin": {}, "/usr/sbin": {}, "/usr/lib": {}, "/usr/lib/systemd": {}, "/usr/lib/systemd/system": {}, "/usr/local": {}, "/usr/local/bin": {}, "/usr/local/sbin": {}, "/usr/local/lib": {}, "/usr/share": {}, "/usr/share/doc": {}, "/usr/games": {}, "/usr/src": {},
  "/var": {}, "/var/backups": {}, "/var/cache": {}, "/var/lib": {}, "/var/lib/dpkg": {}, "/var/lib/apt": {}, "/var/log": { mode: "drwxrwxr-x", group: "syslog" }, "/var/mail": { mode: "drwxrwsr-x", group: "mail" }, "/var/spool": {}, "/var/spool/cron": {}, "/var/spool/cron/crontabs": { mode: "drwx-wx--T", group: "crontab" }, "/var/tmp": { mode: "drwxrwxrwt" },
  "/etc/cron.d": {}, "/etc/cron.hourly": {}, "/etc/cron.daily": {}, "/etc/cron.weekly": {}, "/etc/cron.monthly": {}, "/etc/logrotate.d": {}, "/etc/ssh/sshd_config.d": {}, "/etc/apt/sources.list.d": {}, "/etc/systemd": {}, "/etc/systemd/system": {}, "/etc/systemd/system/multi-user.target.wants": {},
};

const UNITS = "/usr/lib/systemd/system";
const WANTS = "/etc/systemd/system/multi-user.target.wants";

const LINKS: Record<string, string> = {
  "/bin": "usr/bin", "/sbin": "usr/sbin", "/lib": "usr/lib",
  "/etc/localtime": "/usr/share/zoneinfo/Etc/UTC", "/etc/mtab": "../proc/self/mounts", "/var/run": "/run", "/var/lock": "/run/lock",
  [`${WANTS}/cron.service`]: `${UNITS}/cron.service`, [`${WANTS}/rsyslog.service`]: `${UNITS}/rsyslog.service`, [`${WANTS}/ssh.service`]: `${UNITS}/ssh.service`,
};

/** Add to a computer the system files it lacks. Changes `data`, and returns it. */
export const withSystemFiles = (data: FileSystemData, hostname = "linux-playground"): FileSystemData => {
  const add = (path: string, item: FileSystemItem) => {
    const parent = path.slice(0, path.lastIndexOf("/")) || "/";
    if (parent !== "/" && !data[parent]) add(parent, newDirectory("", "drwxr-xr-x", "root"));
    if (data[parent].some((i) => i.name === path.slice(parent === "/" ? 1 : parent.length + 1))) return;
    data[parent] = [...data[parent], { ...item, name: path.slice(path.lastIndexOf("/") + 1) }];
    if (item.type === "directory") data[path] ??= [];
  };
  // They were directories with nothing in them.
  for (const path of ["/bin"]) {
    if (data[path]?.length !== 0) continue;
    delete data[path];
    data["/"] = data["/"].filter((i) => `/${i.name}` !== path);
  }
  for (const [path, { mode = "drwxr-xr-x", group = "root" }] of Object.entries(DIRECTORIES)) add(path, { ...newDirectory("", mode, "root"), group });
  for (const [path, target] of Object.entries(LINKS)) add(path, newLink("", target, "root"));
  // A computer that already had users keeps its lists as they were.
  const files = { ...etc(hostname), ...logs(hostname), ...(hostname === "linux-playground" ? NGINX_FILES : {}) };
  for (const [path, spec] of Object.entries(files)) {
    if (path.endsWith("/")) add(path.slice(0, -1), newDirectory("", "drwxr-xr-x", "root"));
    else if (typeof spec === "string") add(path, spec.startsWith("-> ") ? newLink("", spec.slice(3), "root") : newFile("", spec, "root"));
    else add(path, newFile("", spec.content, spec.owner ?? "root", spec.mode, spec.group ?? spec.owner ?? "root"));
  }
  return data;
};
