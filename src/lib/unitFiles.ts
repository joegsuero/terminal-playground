/** The unit files packages leave in /usr/lib/systemd/system, by the package they come with. */

const unit = (description: string, docs: string, service: string, options: { after?: string; install?: string } = {}) =>
  `[Unit]\nDescription=${description}\nDocumentation=${docs}\n${options.after ? `After=${options.after}\n` : ""}\n[Service]\n${service.trim()}\n${options.install === undefined ? "" : `\n[Install]\n${options.install || "WantedBy=multi-user.target"}\n`}`;

export const UNIT_FILES: Record<string, Record<string, string>> = {
  systemd: {
    "systemd-journald.service": unit("Journal Service", "man:systemd-journald.service(8) man:journald.conf(5)", "ExecStart=/usr/lib/systemd/systemd-journald\nRestart=always\nRestartSec=0\nType=notify"),
    "systemd-logind.service": unit("User Login Management", "man:sd-login(3) man:systemd-logind.service(8)", "ExecStart=/usr/lib/systemd/systemd-logind\nRestart=always\nRestartSec=0\nType=notify", { after: "dbus.socket" }),
  },
  dbus: {
    "dbus.service": unit("D-Bus System Message Bus", "man:dbus-daemon(1)", "Type=notify\nExecStart=@/usr/bin/dbus-daemon @dbus-daemon --system --address=systemd: --nofork --nopidfile --systemd-activation --syslog-only"),
  },
  rsyslog: {
    "rsyslog.service": unit("System Logging Service", "man:rsyslogd(8) https://www.rsyslog.com/doc/", "Type=notify\nExecStart=/usr/sbin/rsyslogd -n -iNONE\nExecReload=/usr/bin/kill -HUP $MAINPID\nRestart=on-failure", { after: "network.target", install: "" }),
  },
  cron: {
    "cron.service": unit("Regular background program processing daemon", "man:cron(8)", "EnvironmentFile=-/etc/default/cron\nExecStart=/usr/sbin/cron -f -P $EXTRA_OPTS\nIgnoreSIGPIPE=false\nKillMode=process\nRestart=on-failure", { after: "remote-fs.target nss-user-lookup.target", install: "" }),
  },
  "openssh-server": {
    "ssh.service": unit("OpenBSD Secure Shell server", "man:sshd(8) man:sshd_config(5)", "EnvironmentFile=-/etc/default/ssh\nExecStartPre=/usr/sbin/sshd -t\nExecStart=/usr/sbin/sshd -D $SSHD_OPTS\nExecReload=/usr/sbin/sshd -t\nExecReload=/bin/kill -HUP $MAINPID\nKillMode=process\nRestart=on-failure\nRestartPreventExitStatus=255\nType=notify\nRuntimeDirectory=sshd", { after: "network.target auditd.service", install: "WantedBy=multi-user.target\nAlias=sshd.service" }),
  },
  nginx: {
    "nginx.service": unit("A high performance web server and a reverse proxy server", "man:nginx(8)", "Type=forking\nPIDFile=/run/nginx.pid\nExecStartPre=/usr/sbin/nginx -t -q -g 'daemon on; master_process on;'\nExecStart=/usr/sbin/nginx -g 'daemon on; master_process on;'\nExecReload=/usr/sbin/nginx -g 'daemon on; master_process on;' -s reload\nExecStop=-/sbin/start-stop-daemon --quiet --stop --retry QUIT/5 --pidfile /run/nginx.pid\nTimeoutStopSec=5\nKillMode=mixed", { after: "network-online.target remote-fs.target nss-lookup.target", install: "" }),
  },
  "docker-ce": {
    "docker.service": unit("Docker Application Container Engine", "https://docs.docker.com", "Type=notify\nExecStart=/usr/bin/dockerd -H fd:// --containerd=/run/containerd/containerd.sock\nExecReload=/bin/kill -s HUP $MAINPID\nTimeoutStartSec=0\nRestartSec=2\nRestart=always", { after: "network-online.target containerd.service", install: "" }),
  },
  "containerd.io": {
    "containerd.service": unit("containerd container runtime", "https://containerd.io", "ExecStart=/usr/bin/containerd\nType=notify\nRestart=always\nRestartSec=5", { after: "network.target", install: "" }),
  },
};

export const UNIT_DIRECTORY = "/usr/lib/systemd/system";
