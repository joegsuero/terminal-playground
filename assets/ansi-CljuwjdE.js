var C=Object.defineProperty;var z=(n,e,t)=>e in n?C(n,e,{enumerable:!0,configurable:!0,writable:!0,value:t}):n[e]=t;var x=(n,e,t)=>z(n,typeof e!="symbol"?e+"":e,t);import{d as F,f as U,t as W,e as L}from"./process-Dtt6fTup.js";const H={background:"#0a0c10",foreground:"#d7dbe2",black:"#1a1e25",red:"#ff6b6b",green:"#3ddc84",yellow:"#f2c14e",blue:"#4ea1ff",magenta:"#c58cff",cyan:"#59c2ff",white:"#d7dbe2",brightBlack:"#5f6775",brightRed:"#ff8787",brightGreen:"#5ee59a",brightYellow:"#f7d06b",brightBlue:"#74b5ff",brightMagenta:"#d4a5ff",brightCyan:"#7fd3ff",brightWhite:"#ffffff"},G={background:"#fbfcfd",foreground:"#1d222b",black:"#1d222b",red:"#d33a3a",green:"#12884b",yellow:"#9a6400",blue:"#1f6fd1",magenta:"#8a46c9",cyan:"#0a7fa8",white:"#5a6372",brightBlack:"#8a93a2",brightRed:"#e04848",brightGreen:"#14a35a",brightYellow:"#ad7300",brightBlue:"#2a7fe6",brightMagenta:"#9b55dd",brightCyan:"#0e93c2",brightWhite:"#14171c"},xe=(n,e)=>{const t=n==="light"?G:H;return{...t,cursor:e,cursorAccent:t.background,selectionBackground:`${e}4d`}},y={gzip:"\b",bzip2:"BZh91AY&SY",xz:"\uDCFD7zXZ\0",tar:"ustar\0",zip:"PK"},K=n=>btoa(Array.from(L(n)?new TextEncoder().encode(n):W(n),e=>String.fromCharCode(e)).join("")),Y=n=>U(Uint8Array.from(atob(n),e=>e.charCodeAt(0))),_=(n,e,t)=>`${y[n]}${t.toString(36)}\0${K(e)}`,O=n=>Object.keys(y).find(e=>n.startsWith(y[e]))??null,I=(n,e)=>{if(!e.startsWith(y[n]))return null;const t=e.slice(y[n].length),s=t.indexOf("\0");if(s===-1)return null;try{return{size:parseInt(t.slice(0,s),36),payload:Y(t.slice(s+1))}}catch{return null}},p=n=>{var t;const e=O(n);return e&&((t=I(e,n))==null?void 0:t.size)||F(n)},E={gzip:{ratio:.42,empty:24},bzip2:{ratio:.36,empty:40},xz:{ratio:.38,empty:56}},P=(n,e=E.gzip.ratio)=>{const t=p(n);if(L(n))return Math.round(t/1e3);const s=O(n);return Math.round(t<100||s&&s!=="tar"?t:60+t*e)},ve=(n,e)=>_(n,e,E[n].empty+P(e,E[n].ratio)),X=(n,e)=>{var t;return((t=I(n,e))==null?void 0:t.payload)??null},we=n=>X("gzip",n),$=n=>n===void 0?null:JSON.parse(n),Se=(n,e)=>{const t=e??n.reduce((s,o)=>s+512+Math.ceil(p(o.content??"")/512)*512,1024);return _("tar",JSON.stringify(n),Math.ceil(t/10240)*10240)},ke=n=>{var e;return $((e=I("tar",n))==null?void 0:e.payload)},Ie=n=>_("zip",JSON.stringify(n),n.reduce((e,t)=>e+130+P(t.content??""),22)),Ae=n=>{var e;return $((e=I("zip",n))==null?void 0:e.payload)},q=`user www-data;
worker_processes auto;
pid /run/nginx.pid;
error_log /var/log/nginx/error.log;
include /etc/nginx/modules-enabled/*.conf;

events {
	worker_connections 768;
}

http {
	sendfile on;
	tcp_nopush on;
	types_hash_max_size 2048;

	include /etc/nginx/mime.types;
	default_type application/octet-stream;

	access_log /var/log/nginx/access.log;

	gzip on;

	include /etc/nginx/conf.d/*.conf;
	include /etc/nginx/sites-enabled/*;
}
`,J=`# Default server configuration
server {
	listen 80 default_server;

	root /var/www/html;

	# Add index.php to the list if you are using PHP
	index index.html index.htm index.nginx-debian.html;

	server_name _;

	location / {
		# First attempt to serve request as file, then
		# as directory, then fall back to displaying a 404.
		try_files $uri $uri/ =404;
	}
}
`,Z=`<!DOCTYPE html>
<html>
<head>
<title>Welcome to nginx!</title>
<style>
html { color-scheme: light dark; }
body { width: 35em; margin: 0 auto;
font-family: Tahoma, Verdana, Arial, sans-serif; }
</style>
</head>
<body>
<h1>Welcome to nginx!</h1>
<p>If you see this page, the nginx web server is successfully installed and
working. Further configuration is required.</p>

<p><em>Thank you for using nginx.</em></p>
</body>
</html>
`,V={"/etc/nginx/nginx.conf":q,"/etc/nginx/mime.types":`types {
    text/html                             html htm shtml;
    text/css                              css;
    application/javascript                js;
    application/json                      json;
    image/png                             png;
    image/svg+xml                         svg svgz;
    text/plain                            txt;
}
`,"/etc/nginx/conf.d/":"","/etc/nginx/modules-enabled/":"","/etc/nginx/sites-available/default":J,"/etc/nginx/sites-enabled/default":"-> /etc/nginx/sites-available/default","/etc/systemd/system/multi-user.target.wants/nginx.service":"-> /usr/lib/systemd/system/nginx.service","/var/www/html/index.nginx-debian.html":Z,"/var/log/nginx/access.log":"","/var/log/nginx/error.log":""},u=(n,e,t,s={})=>`[Unit]
Description=${n}
Documentation=${e}
${s.after?`After=${s.after}
`:""}
[Service]
${t.trim()}
${s.install===void 0?"":`
[Install]
${s.install||"WantedBy=multi-user.target"}
`}`,Ee={systemd:{"systemd-journald.service":u("Journal Service","man:systemd-journald.service(8) man:journald.conf(5)",`ExecStart=/usr/lib/systemd/systemd-journald
Restart=always
RestartSec=0
Type=notify`),"systemd-logind.service":u("User Login Management","man:sd-login(3) man:systemd-logind.service(8)",`ExecStart=/usr/lib/systemd/systemd-logind
Restart=always
RestartSec=0
Type=notify`,{after:"dbus.socket"})},dbus:{"dbus.service":u("D-Bus System Message Bus","man:dbus-daemon(1)",`Type=notify
ExecStart=@/usr/bin/dbus-daemon @dbus-daemon --system --address=systemd: --nofork --nopidfile --systemd-activation --syslog-only`)},rsyslog:{"rsyslog.service":u("System Logging Service","man:rsyslogd(8) https://www.rsyslog.com/doc/",`Type=notify
ExecStart=/usr/sbin/rsyslogd -n -iNONE
ExecReload=/usr/bin/kill -HUP $MAINPID
Restart=on-failure`,{after:"network.target",install:""})},cron:{"cron.service":u("Regular background program processing daemon","man:cron(8)",`EnvironmentFile=-/etc/default/cron
ExecStart=/usr/sbin/cron -f -P $EXTRA_OPTS
IgnoreSIGPIPE=false
KillMode=process
Restart=on-failure`,{after:"remote-fs.target nss-user-lookup.target",install:""})},"openssh-server":{"ssh.service":u("OpenBSD Secure Shell server","man:sshd(8) man:sshd_config(5)",`EnvironmentFile=-/etc/default/ssh
ExecStartPre=/usr/sbin/sshd -t
ExecStart=/usr/sbin/sshd -D $SSHD_OPTS
ExecReload=/usr/sbin/sshd -t
ExecReload=/bin/kill -HUP $MAINPID
KillMode=process
Restart=on-failure
RestartPreventExitStatus=255
Type=notify
RuntimeDirectory=sshd`,{after:"network.target auditd.service",install:`WantedBy=multi-user.target
Alias=sshd.service`})},nginx:{"nginx.service":u("A high performance web server and a reverse proxy server","man:nginx(8)",`Type=forking
PIDFile=/run/nginx.pid
ExecStartPre=/usr/sbin/nginx -t -q -g 'daemon on; master_process on;'
ExecStart=/usr/sbin/nginx -g 'daemon on; master_process on;'
ExecReload=/usr/sbin/nginx -g 'daemon on; master_process on;' -s reload
ExecStop=-/sbin/start-stop-daemon --quiet --stop --retry QUIT/5 --pidfile /run/nginx.pid
TimeoutStopSec=5
KillMode=mixed`,{after:"network-online.target remote-fs.target nss-lookup.target",install:""})},"docker-ce":{"docker.service":u("Docker Application Container Engine","https://docs.docker.com",`Type=notify
ExecStart=/usr/bin/dockerd -H fd:// --containerd=/run/containerd/containerd.sock
ExecReload=/bin/kill -s HUP $MAINPID
TimeoutStartSec=0
RestartSec=2
Restart=always`,{after:"network-online.target containerd.service",install:""})},"containerd.io":{"containerd.service":u("containerd container runtime","https://containerd.io",`ExecStart=/usr/bin/containerd
Type=notify
Restart=always
RestartSec=5`,{after:"network.target",install:""})}},g="/usr/lib/systemd/system",R=`root:x:0:0:root:/root:/bin/bash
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
`,Q=`root:x:0:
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
utmp:x:43:
shadow:x:42:
users:x:100:
messagebus:x:101:
syslog:x:102:
systemd-journal:x:999:
systemd-network:x:998:
crontab:x:997:
nogroup:x:65534:
user:x:1000:
`,ee=()=>R.split(`
`).filter(Boolean).map(n=>`${n.split(":")[0]}:${["root","user"].includes(n.split(":")[0])?"*":"!"}:20000:0:99999:7:::
`).join(""),te=[["echo",7,"tcp udp"],["discard",9,"tcp udp","sink null"],["ftp-data",20,"tcp"],["ftp",21,"tcp"],["ssh",22,"tcp"],["telnet",23,"tcp"],["smtp",25,"tcp","mail"],["time",37,"tcp udp","timserver"],["whois",43,"tcp","nicname"],["domain",53,"tcp udp"],["bootps",67,"udp"],["bootpc",68,"udp"],["tftp",69,"udp"],["http",80,"tcp","www"],["kerberos",88,"tcp udp","kerberos5 krb5"],["pop3",110,"tcp","pop-3"],["ntp",123,"udp"],["imap2",143,"tcp","imap"],["snmp",161,"tcp udp"],["ldap",389,"tcp udp"],["https",443,"tcp udp"],["submission",587,"tcp"],["ldaps",636,"tcp udp"],["imaps",993,"tcp"],["pop3s",995,"tcp"],["nfs",2049,"tcp udp"],["mysql",3306,"tcp"],["ms-wbt-server",3389,"tcp"],["postgresql",5432,"tcp","postgres"],["redis",6379,"tcp"],["http-alt",8080,"tcp udp","webcache"]],se=()=>`# Network services, Internet style
#
# service-name  port/protocol  [aliases ...]

`+te.flatMap(([n,e,t,s=""])=>t.split(" ").map(o=>`${n.padEnd(16)}${`${e}/${o}`.padEnd(16)}${s}`.trimEnd()+`
`)).join(""),ne=`# This is the sshd server system-wide configuration file.  See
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
`,re=`# /etc/crontab: system-wide crontab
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
`,oe=`#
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
`,ie=`# /etc/login.defs - Configuration control definitions for the login package.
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
`,ae=n=>({"/etc/hostname":`${n}
`,"/etc/hosts":`127.0.0.1 localhost
127.0.1.1 ${n}

# The following lines are desirable for IPv6 capable hosts
::1     ip6-localhost ip6-loopback
fe00::0 ip6-localnet
ff02::1 ip6-allnodes
ff02::2 ip6-allrouters
`,"/etc/gitconfig":`[init]
	defaultBranch = main
`,"/etc/os-release":`PRETTY_NAME="Playground Linux 1.0"
NAME="Playground Linux"
VERSION_ID="1.0"
VERSION="1.0"
ID=playground
ID_LIKE="ubuntu debian"
HOME_URL="https://github.com/joegsuero/terminal-playground"
`,"/etc/issue":`Playground Linux 1.0 \\n \\l

`,"/etc/debian_version":`trixie/sid
`,"/etc/fstab":`# /etc/fstab: static file system information.
#
# <file system> <mount point>   <type>  <options>       <dump>  <pass>
/dev/sda1       /               ext4    errors=remount-ro 0       1
/dev/sda2       /home           ext4    defaults        0       2
tmpfs           /tmp            tmpfs   defaults,nosuid,nodev 0   0
`,"/etc/services":se(),"/etc/protocols":`# Internet (IP) protocols
ip	0	IP
icmp	1	ICMP
tcp	6	TCP
udp	17	UDP
ipv6	41	IPv6
`,"/etc/resolv.conf":`# This is /run/systemd/resolve/stub-resolv.conf managed by man:systemd-resolved(8).
nameserver 192.0.2.53
options edns0 trust-ad
search .
`,"/etc/nsswitch.conf":`passwd:         files systemd
group:          files systemd
shadow:         files

hosts:          files dns
networks:       files
services:       db files
`,"/etc/passwd":R,"/etc/group":Q,"/etc/shadow":{content:ee(),mode:"-rw-r-----",group:"shadow"},"/etc/shells":`# /etc/shells: valid login shells
/bin/sh
/usr/bin/sh
/bin/bash
/usr/bin/bash
/bin/rbash
/usr/bin/rbash
`,"/etc/login.defs":ie,"/etc/sudoers":{content:oe,mode:"-r--r-----"},"/etc/sudoers.d/README":{content:`# Files in this directory are read by sudo. Edit them with visudo -f.
`,mode:"-r--r-----"},"/etc/crontab":re,"/etc/timezone":`Etc/UTC
`,"/etc/environment":`PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games:/usr/local/games"
`,"/etc/profile":`# /etc/profile: system-wide .profile file for the Bourne shell (sh(1))

if [ "\${PS1-}" ] && [ -f /etc/bash.bashrc ]; then
  . /etc/bash.bashrc
fi
`,"/etc/bash.bashrc":`# System-wide .bashrc file for interactive bash(1) shells.
`,"/etc/skel/.bashrc":`# ~/.bashrc: executed by bash(1) for non-login shells.
`,"/etc/skel/.profile":`# ~/.profile: executed by the command interpreter for login shells.
`,"/etc/ssh/sshd_config":ne,"/etc/ssh/ssh_config":`Host *
    SendEnv LANG LC_*
    HashKnownHosts yes
    GSSAPIAuthentication yes
`,"/etc/apt/sources.list":`# See http://help.ubuntu.com/community/UpgradeNotes for how to upgrade to
# newer versions of the distribution.
deb http://archive.ubuntu.com/ubuntu/ noble main restricted universe
deb http://archive.ubuntu.com/ubuntu/ noble-updates main restricted universe
deb http://security.ubuntu.com/ubuntu/ noble-security main restricted universe
`,"/etc/logrotate.conf":`weekly
rotate 4
create
include /etc/logrotate.d
`,"/etc/sysctl.conf":`# /etc/sysctl.conf - Configuration file for setting system variables
#net.ipv4.ip_forward=1
`}),ce={...Object.fromEntries(["syslog","auth.log","kern.log"].map(n=>[`/var/log/${n}`,{content:"",mode:"-rw-r-----",owner:"syslog",group:"adm"}])),"/var/log/wtmp":{content:"",mode:"-rw-rw-r--",group:"utmp"},"/var/log/dpkg.log":"","/var/log/apt/history.log":""},le={"/boot":{},"/dev":{},"/etc":{},"/home":{},"/media":{},"/mnt":{},"/opt":{},"/proc":{mode:"dr-xr-xr-x"},"/root":{mode:"drwx------"},"/run":{},"/srv":{},"/sys":{mode:"dr-xr-xr-x"},"/tmp":{mode:"drwxrwxrwt"},"/usr":{},"/usr/bin":{},"/usr/sbin":{},"/usr/lib":{},"/usr/lib/systemd":{},"/usr/lib/systemd/system":{},"/usr/local":{},"/usr/local/bin":{},"/usr/local/sbin":{},"/usr/local/lib":{},"/usr/share":{},"/usr/share/doc":{},"/usr/games":{},"/usr/src":{},"/var":{},"/var/backups":{},"/var/cache":{},"/var/lib":{},"/var/lib/dpkg":{},"/var/lib/apt":{},"/var/log":{mode:"drwxrwxr-x",group:"syslog"},"/var/mail":{mode:"drwxrwsr-x",group:"mail"},"/var/spool":{},"/var/spool/cron":{},"/var/spool/cron/crontabs":{mode:"drwx-wx--T",group:"crontab"},"/var/tmp":{mode:"drwxrwxrwt"},"/etc/cron.d":{},"/etc/cron.hourly":{},"/etc/cron.daily":{},"/etc/cron.weekly":{},"/etc/cron.monthly":{},"/etc/logrotate.d":{},"/etc/ssh/sshd_config.d":{},"/etc/apt/sources.list.d":{},"/etc/systemd":{},"/etc/systemd/system":{},"/etc/systemd/system/multi-user.target.wants":{}},v="/etc/systemd/system/multi-user.target.wants",de={"/bin":"usr/bin","/sbin":"usr/sbin","/lib":"usr/lib","/etc/localtime":"/usr/share/zoneinfo/Etc/UTC","/etc/mtab":"../proc/self/mounts","/var/run":"/run","/var/lock":"/run/lock",[`${v}/cron.service`]:`${g}/cron.service`,[`${v}/rsyslog.service`]:`${g}/rsyslog.service`,[`${v}/ssh.service`]:`${g}/ssh.service`,"/etc/systemd/system/sshd.service":`${g}/ssh.service`},M=(n,e="linux-playground")=>{var o;const t=(r,i)=>{const a=r.slice(0,r.lastIndexOf("/"))||"/";a!=="/"&&!n[a]&&t(a,w("","drwxr-xr-x","root")),!n[a].some(c=>c.name===r.slice(a==="/"?1:a.length+1))&&(n[a]=[...n[a],{...i,name:r.slice(r.lastIndexOf("/")+1)}],i.type==="directory"&&(n[r]??(n[r]=[])))};for(const r of["/bin"])((o=n[r])==null?void 0:o.length)===0&&(delete n[r],n["/"]=n["/"].filter(i=>`/${i.name}`!==r));for(const[r,{mode:i="drwxr-xr-x",group:a="root"}]of Object.entries(le))t(r,{...w("",i,"root"),group:a});for(const[r,i]of Object.entries(de))t(r,S("",i,"root"));if(e==="docker-playground")for(const r of["containerd","docker"])t(`${v}/${r}.service`,S("",`${g}/${r}.service`,"root"));const s={...ae(e),...ce,...e==="docker-playground"?{}:V};for(const[r,i]of Object.entries(s))r.endsWith("/")?t(r.slice(0,-1),w("","drwxr-xr-x","root")):typeof i=="string"?t(r,i.startsWith("-> ")?S("",i.slice(3),"root"):D("",i,"root")):t(r,D("",i.content,i.owner??"root",i.mode,i.group??i.owner??"root"));return n},N="/home/user",k=`ELF
`,ue=n=>`${k}program ${n}
`,me=n=>n!=null&&n.startsWith(`${k}program `)?n.slice(k.length+8).trimEnd():void 0,T=3,m=(n,e="drwxr-xr-x",t="user")=>({name:n,type:"directory",permissions:e,owner:t,group:t,size:4096,modified:new Date}),h=(n,e,t="user",s="-rw-r--r--",o=t)=>({name:n,type:"file",content:e,permissions:s,owner:t,group:o,size:p(e),modified:new Date}),B=(n,e,t="user",s=t)=>({name:n,type:"link",target:e,permissions:"lrwxrwxrwx",owner:t,group:s,size:p(e),modified:new Date}),he=1310720,D=h,w=m,S=B,pe={"/home/user":[m("Documents"),m("Downloads"),m("projects"),h("welcome.txt",`Welcome to the Linux Terminal Playground!
This is a simulated environment for learning Linux commands.
Try: ls, cat welcome.txt, help, or open a split with Ctrl+B then %
`),h("notes.md",`# Notes
- learn pipes
- learn redirection
- master tmux
`)],"/home/user/Documents":[h("todo.txt",`buy milk
write code
read a book
write code
`)],"/home/user/Downloads":[],"/home/user/projects":[]},j=(n="linux-playground")=>{const e=new Date,t=Object.fromEntries(Object.entries(pe).map(([s,o])=>[s,o.map(r=>({...r,modified:e}))]));return M({"/":[],"/home":[m("user","drwxr-xr-x")],...t},n)},fe=40,d=n=>n.substring(0,n.lastIndexOf("/"))||"/",A=n=>n.substring(n.lastIndexOf("/")+1);class b{constructor(e,t={}){x(this,"data");x(this,"live");x(this,"state");this.data=e||j(),this.state=t}entry(e){var t,s;return this.stored(e)??((t=this.state.deleted)!=null&&t.includes(e)?null:((s=this.live)==null?void 0:s.getItem(e))??null)}storedIn(e){return this.data[e]??[]}stored(e){var s;if(e==="/")return m("/","drwxr-xr-x","root");const t=A(e);return((s=this.data[d(e)])==null?void 0:s.find(o=>o.name===t))??null}resolve(e,t=!0,s){const o=e.split("/").filter(Boolean);let r="",i=0;for(;o.length>0;){const a=o.shift();if(a===".")continue;if(a===".."){r=d(r||"/").replace(/^\/$/,"");continue}s==null||s(r||"/");const c=`${r}/${a}`,f=this.entry(c);if((f==null?void 0:f.type)!=="link"||o.length===0&&!t){r=c;continue}if(++i>fe)return null;f.target.startsWith("/")&&(r=""),o.unshift(...f.target.split("/").filter(Boolean))}return r||"/"}locate(e){return this.resolve(e,!1)??e}stat(e){const t=this.resolve(e);return t===null?null:this.entry(t)}isDir(e){var t;return((t=this.stat(e))==null?void 0:t.type)==="directory"}exists(e){return this.getItem(e)!==null}getItem(e){return this.entry(this.locate(e))}list(e){var a;const t=this.resolve(e);if(t===null)return[];const s=this.storedIn(t),o=((a=this.live)==null?void 0:a.list(t))??[];if(o.length===0)return s;const r=new Set(s.map(c=>c.name)),{deleted:i}=this.state;return[...s,...o.filter(c=>!r.has(c.name)&&!(i!=null&&i.includes(`${t==="/"?"":t}/${c.name}`)))]}update(e,t){var r;const s=this.entry(e);if(!s||e==="/")return!1;if(!this.stored(e))return(r=this.live)!=null&&r.isFixed(e)?!1:(this.add(e,{...s,...t}),!0);const o=s.inode===void 0?[d(e)]:Object.keys(this.data);for(const i of o){const a=c=>s.inode===void 0?c.name===s.name:c.inode===s.inode;this.data[i].some(a)&&(this.data[i]=this.data[i].map(c=>a(c)?{...c,...t}:c))}return!0}add(e,t){var r;const s=d(e),o=A(e);this.data[s]=[...this.data[s].filter(i=>i.name!==o),{...t,name:o}],t.type==="directory"&&((r=this.data)[e]??(r[e]=[]))}mkdir(e,t=!1){const s=this.locate(e);if(s==="/")return!1;if(t){const o=d(s);return this.isDir(o)||this.mkdir(o,!0),this.isDir(s)||this.mkdir(s)}return this.entry(s)||!this.isDir(d(s))?!1:(this.add(s,m("")),!0)}writeFile(e,t){const s=this.resolve(e);return s===null||!(d(s)in this.data)||s in this.data||this.isFixed(s)?!1:this.entry(s)?this.update(s,{content:t,size:p(t),modified:new Date}):(this.add(s,h("",t)),!0)}put(e,t){const s=d(e);this.isDir(s)||this.mkdir(s,!0),this.add(this.locate(e),t)}symlink(e,t,s="user"){const o=this.locate(t);return this.entry(o)||!(d(o)in this.data)?!1:(this.add(o,B("",e,s)),!0)}link(e,t){const[s,o]=[this.locate(e),this.locate(t)],r=this.entry(s);if(!r||r.type==="directory"||this.entry(o)||!(d(o)in this.data))return!1;const i=r.inode??Math.max(he,...Object.values(this.data).flatMap(a=>a.map(c=>c.inode??0)))+1;return this.update(s,{inode:i}),this.add(o,{...r,inode:i}),!0}links(e){const t=this.locate(e),s=this.entry(t);return(s==null?void 0:s.type)==="directory"?2+this.list(t).filter(o=>o.type==="directory").length:(s==null?void 0:s.inode)===void 0?1:Object.values(this.data).reduce((o,r)=>o+r.filter(i=>i.inode===s.inode).length,0)}inode(e){var r;const t=this.locate(e),s=(r=this.entry(t))==null?void 0:r.inode;if(s!==void 0)return s;let o=7;for(const i of t)o=(o*31+i.charCodeAt(0))%1000003;return t==="/"?2:131072+o}isFixed(e){var s;const t=this.locate(e);return!this.stored(t)&&(((s=this.live)==null?void 0:s.isFixed(t))??!1)}isReadOnly(e){return!1}touch(e){const t=this.resolve(e);return t===null||!(d(t)in this.data)||this.isFixed(t)?!1:this.entry(t)?this.update(t,{modified:new Date}):(this.add(t,h("","")),!0)}chmod(e,t){return this.update(this.locate(e),{permissions:t})}chown(e,t,s){return this.update(this.locate(e),{owner:t,group:s})}move(e,t){const[s,o]=[this.locate(e),this.locate(t)],r=this.entry(s);if(!r||s==="/"||!(d(o)in this.data)||this.isFixed(s))return!1;if(this.remove(o,!0),r.type!=="directory"?this.remove(s):this.data[d(s)]=this.data[d(s)].filter(i=>i.name!==r.name),this.data[d(o)]=[...this.data[d(o)],{...r,name:A(o)}],r.type!=="directory")return!0;for(const i of Object.keys(this.data))i!==s&&!i.startsWith(s+"/")||(this.data[o+i.slice(s.length)]=this.data[i],delete this.data[i]);return!0}remove(e,t=!1){var i;const s=this.locate(e),o=this.entry(s);if(!o||s==="/"||o.type==="directory"&&!t||this.isFixed(s))return!1;(i=this.live)!=null&&i.getItem(s)&&(this.state.deleted=[...new Set([...this.state.deleted??[],s])]);const r=d(s);if(this.data[r]=this.data[r].filter(a=>a.name!==o.name),o.type==="directory")for(const a of Object.keys(this.data))(a===s||a.startsWith(`${s}/`))&&delete this.data[a];return!0}save(){return{version:T,data:this.data,...Object.keys(this.state).length>0&&{state:this.state}}}serialize(){return JSON.stringify(this.save())}static deserialize(e){try{return b.load(JSON.parse(e))}catch{return new b}}static load(e){var s,o,r;const t=e.version?e.data:e;return Object.values(t).forEach(i=>i.forEach(a=>{a.modified=new Date(a.modified),!e.version&&a.content&&!a.content.endsWith(`
`)&&(a.content+=`
`,a.size=p(a.content))})),t["/"]&&(e.version??1)<T&&M(t,(r=(o=(s=t["/etc"])==null?void 0:s.find(i=>i.name==="hostname"))==null?void 0:o.content)==null?void 0:r.trim()),new b(t,e.state)}}const De=Object.freeze(Object.defineProperty({__proto__:null,BINARY:k,HOME:N,VirtualFileSystem:b,createInitialData:j,newDirectory:w,newFile:D,newLink:S,programFile:ue,programIn:me},Symbol.toStringTag,{value:"Module"})),l={reset:"\x1B[0m",bold:"\x1B[1m",dim:"\x1B[2m",red:"\x1B[31m",green:"\x1B[32m",yellow:"\x1B[33m",blue:"\x1B[34m",magenta:"\x1B[35m",cyan:"\x1B[36m",brightGreen:"\x1B[92m",brightBlue:"\x1B[94m",brightCyan:"\x1B[96m"},ge=n=>{switch(n){case"dir":return l.bold+l.brightBlue;case"device":return l.bold+l.yellow;case"exec":return l.bold+l.brightGreen;case"link":return l.bold+l.brightCyan;case"broken":return l.bold+l.red;case"compressed":return l.red;case"note":return l.dim;case"match":return l.bold+l.red;case"file":return l.magenta;case"number":return l.green;case"separator":return l.cyan;default:return""}},_e=n=>n.segments&&n.segments.length>0?n.segments.map(e=>{const t=ge(e.color);return t?t+e.text+l.reset:e.text}).join(""):n.type==="error"&&!n.info?l.red+n.content+l.reset:n.content,Te=(n,e)=>n.split(`\r
`).map(t=>{let s=0,o="";for(const[r,i,a]of t.matchAll(/( *)([^ ]*)/g)){if(!r)continue;const c=a.replace(/\x1b\[[0-9;]*m/g,"").length;s>0&&s+i.length+c>e?(o+=`\r
`+a,s=c):(o+=r,s+=i.length+c)}return o}).join(`\r
`),Le=(n,e=N)=>n===e?"~":n.startsWith(e+"/")?"~"+n.slice(e.length):n;export{l as A,k as B,N as H,V as N,oe as S,Ee as U,b as V,w as a,S as b,j as c,g as d,ue as e,O as f,we as g,p as h,ve as i,X as j,Ae as k,_e as l,Ie as m,D as n,Le as o,Se as p,me as q,ke as u,De as v,Te as w,xe as x};
