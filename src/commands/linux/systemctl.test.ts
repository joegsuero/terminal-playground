import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellSession } from "@/lib/ShellSession";
import { VirtualFileSystem } from "@/lib/vfs";

let sh: ShellSession;
/** Run a line to its end, letting its waits pass. */
const run = (cmd: string): string => {
  const first = sh.execute(cmd);
  const lines = [...first.lines];
  let { stream } = first;
  for (let n = 0; stream && n < 200; n++) {
    vi.advanceTimersByTime(60);
    const step = stream.tick();
    lines.push(...step.lines);
    if (step.done) stream = undefined;
  }
  return lines.map((l) => l.content).join("\n");
};
const status = (unit: string) => run(`systemctl status ${unit}`);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-22T12:00:00Z") });
  sh = new ShellSession(new VirtualFileSystem());
});
afterEach(() => {
  sh.close();
  vi.useRealTimers();
});

describe("systemctl", () => {
  it("shows a service that runs, and one that does not", () => {
    expect(status("nginx")).toMatch(/^● nginx\.service - A high performance web server.*\n {5}Loaded: loaded \(\/usr\/lib\/systemd\/system\/nginx\.service; enabled; preset: enabled\)\n {5}Active: active \(running\) since .*; 1h 2\dmin ago\n/);
    expect(status("nginx")).toContain('├─933 "nginx: master process /usr/sbin/nginx');
    run("sudo systemctl stop nginx");
    expect(run("systemctl status nginx; echo $?")).toMatch(/^○ nginx[^]*Active: inactive \(dead\) since[^]*Main PID: 933 \(code=exited, status=0\/SUCCESS\)[^]*\n3$/);
    expect(run("systemctl status nope; echo $?")).toBe("Unit nope.service could not be found.\n4");
  });

  it("stopping nginx takes it away from the network and from the processes", () => {
    expect(run("curl -s localhost | grep title; ss -tln | grep -c :80; pgrep nginx")).toBe("<title>Welcome to nginx!</title>\n1\n933\n934");
    run("sudo systemctl stop nginx");
    expect(run("curl localhost; echo $?")).toBe("curl: (7) Failed to connect to localhost port 80 after 0 ms: Couldn't connect to server\n7");
    expect(run("ss -tln | grep -c :80; pgrep nginx; systemctl is-active nginx; echo $?")).toBe("0\ninactive\n3");
    run("sudo systemctl start nginx");
    expect(run("curl -s localhost | grep -c Welcome; systemctl is-active nginx")).toBe("2\nactive");
  });

  it("needs root to change anything", () => {
    expect(run("systemctl stop nginx; echo $?")).toBe("Failed to stop nginx.service: Interactive authentication required.\nSee system logs and 'systemctl status nginx.service' for details.\n(services belong to the system: use sudo)\n1");
    expect(run("systemctl daemon-reload")).toContain("Failed to reload daemon: Interactive authentication required.");
    expect(run("systemctl is-active nginx")).toBe("active");
  });

  it("complains about units that do not exist", () => {
    expect(run("sudo systemctl start nope; echo $?")).toBe("Failed to start nope.service: Unit nope.service not found.\n5");
    expect(run("sudo systemctl stop nope")).toBe("Failed to stop nope.service: Unit nope.service not loaded.");
    expect(run("sudo systemctl enable nope")).toBe("Failed to enable unit: Unit file nope.service does not exist.");
    expect(run("systemctl is-enabled nope; echo $?")).toBe("not-found\n4");
  });

  it("enable and disable last until the next start of the computer", () => {
    expect(run("sudo systemctl disable --now nginx")).toBe('Removed "/etc/systemd/system/multi-user.target.wants/nginx.service".');
    expect(run("systemctl is-enabled nginx; systemctl is-active nginx")).toBe("disabled\ninactive");
    sh = new ShellSession(VirtualFileSystem.deserialize(sh.vfs.serialize()));
    expect(run("systemctl is-active nginx cron")).toBe("inactive\nactive");
    expect(run("sudo systemctl enable --now nginx")).toBe("Created symlink /etc/systemd/system/multi-user.target.wants/nginx.service → /usr/lib/systemd/system/nginx.service.");
    expect(run("systemctl is-active nginx")).toBe("active");
  });

  it("masks", () => {
    run("sudo systemctl stop nginx; sudo systemctl mask nginx");
    expect(run("sudo systemctl start nginx; systemctl is-enabled nginx")).toBe("Failed to start nginx.service: Unit nginx.service is masked.\nmasked");
    expect(run("sudo systemctl unmask nginx; systemctl is-enabled nginx")).toBe('Removed "/etc/systemd/system/nginx.service".\nenabled');
  });

  it("lists units and their files", () => {
    const list = run("systemctl list-units --type=service --no-pager");
    expect(list).toContain("  cron.service             loaded active running Regular background program processing daemon");
    expect(list).toContain("7 loaded units listed.");
    expect(run("systemctl list-unit-files --type=service | grep -c enabled")).toBe("4");
    expect(run("systemctl --failed")).toContain("0 loaded units listed.");
    expect(run("systemctl cat cron | head -2")).toBe("# /usr/lib/systemd/system/cron.service\n[Unit]");
    expect(run("systemctl show -p ActiveState --value ssh; systemctl status sshd | head -1")).toBe("active\n● ssh.service - OpenBSD Secure Shell server");
  });

  it("service does the same", () => {
    expect(run("service --status-all | grep nginx")).toBe(" [ + ]  nginx");
    run("sudo service nginx stop");
    expect(run("service --status-all | grep nginx; service nope start")).toBe(" [ - ]  nginx\nnope: unrecognized service");
  });
});

describe("nginx", () => {
  const site = (text: string) => run(`echo '${text}' | sudo tee /etc/nginx/sites-available/app > /dev/null; sudo ln -sf /etc/nginx/sites-available/app /etc/nginx/sites-enabled/`);

  it("does not start with a broken configuration, and says why in the journal", () => {
    site("server { listen 8080 root /srv; }\nserver {");
    expect(run("sudo nginx -t; echo $?")).toBe('nginx: [emerg] unexpected end of file, expecting "}" in /etc/nginx/sites-enabled/app:2\nnginx: configuration file /etc/nginx/nginx.conf test failed\n1');
    expect(run("sudo systemctl restart nginx; echo $?")).toBe('Job for nginx.service failed because the control process exited with error code.\nSee "systemctl status nginx.service" and "journalctl -xeu nginx.service" for details.\n1');
    expect(status("nginx")).toMatch(/^× nginx[^]*Active: failed \(Result: exit-code\)[^]*ExecStartPre=[^\n]*\(code=exited, status=1\/FAILURE\)[^]*nginx\[\d+\]: nginx: \[emerg\]/);
  });

  it("serves another site after a reload, not before", () => {
    run("sudo mkdir -p /srv/app; echo hello app | sudo tee /srv/app/index.html");
    site("server {\n listen 8080;\n server_name app.test;\n root /srv/app;\n}");
    expect(run("curl -s localhost:8080; echo $?")).toBe("7");
    expect(run("sudo systemctl reload nginx; curl -s localhost:8080; ss -tln | grep -c :8080")).toBe("hello app\n1");
    expect(run("curl -s localhost:8080/nope | grep title; tail -1 /var/log/nginx/error.log")).toMatch(/404 Not Found[^]*open\(\) "\/srv\/app\/nope" failed \(2: No such file or directory\)/);
    expect(run("sudo chmod 700 /srv/app; curl -s localhost:8080 | grep title")).toContain("403 Forbidden");
    expect(run("cut -d' ' -f6,7,9 /var/log/nginx/access.log")).toBe('"GET / 200\n"GET /nope 404\n"GET / 403');
  });

  it("only root may run it", () => {
    expect(run("nginx -s reload; echo $?")).toContain('open() "/run/nginx.pid" failed (13: Permission denied)\n1');
    expect(run("sudo nginx")).toBe("nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)");
    run("sudo systemctl stop nginx; sudo nginx");
    expect(run("curl -s localhost | grep -c Welcome; sudo nginx -s stop; curl -s localhost; echo $?")).toBe("2\n7");
  });
});

describe("a service of your own", () => {
  const unit = (lines: string) => run(`printf '[Unit]\\nDescription=My app\\n[Service]\\n${lines}\\n[Install]\\nWantedBy=multi-user.target\\n' | sudo tee /etc/systemd/system/app.service > /dev/null`);
  const script = (lines: string) => run(`printf '${lines}' > app.sh; chmod +x app.sh`);

  it("runs a script, and what it prints is in the journal", () => {
    script("#!/bin/bash\\necho \"hello from $USER, $MODE\"\\nwhile true; do sleep 5; echo tick; done\\n");
    unit("ExecStart=/home/user/app.sh\\nUser=user\\nEnvironment=MODE=test");
    expect(run("sudo systemctl enable --now app; systemctl is-active app")).toContain("active");
    vi.advanceTimersByTime(11_000);
    expect(run("journalctl -u app -o cat")).toBe("Started app.service - My app.\nhello from user, test\ntick\ntick");
    expect(run("ps aux | grep -c [a]pp.sh; journalctl -u app -n 1")).toMatch(/^1\nDec 22 \d\d:\d\d:\d\d linux-playground app\.sh\[\d+\]: tick$/);
    run("sudo systemctl stop app");
    expect(run("journalctl -u app -o cat -n 3; pgrep app.sh")).toBe("Stopping app.service - My app...\napp.service: Deactivated successfully.\nStopped app.service - My app.");
    sh = new ShellSession(VirtualFileSystem.deserialize(sh.vfs.serialize()));
    expect(run("systemctl is-active app")).toBe("active");
  });

  it("starts again when it fails, and gives up when it keeps failing", () => {
    script("#!/bin/bash\\necho trying\\nexit 3\\n");
    unit("ExecStart=/home/user/app.sh\\nRestart=on-failure\\nRestartSec=1");
    expect(run("sudo systemctl start app; echo $?; systemctl is-active app")).toBe("0\nactivating");
    expect(status("app")).toContain("Active: activating (auto-restart) (Result: exit-code)");
    vi.advanceTimersByTime(8000);
    expect(run("systemctl is-active app; journalctl -u app -o cat | tail -4")).toBe("failed\napp.service: Scheduled restart job, restart counter is at 5.\napp.service: Start request repeated too quickly.\napp.service: Failed with result 'exit-code'.\nFailed to start app.service - My app.");
    expect(run("journalctl -u app -o cat | grep -c trying")).toBe("5");
  });

  it("says why a program cannot start", () => {
    unit("ExecStart=/home/user/app.sh");
    run("sudo systemctl start app");
    expect(status("app")).toMatch(/Main PID: \d+ \(code=exited, status=203\/EXEC\)[^]*Failed at step EXEC spawning \/home\/user\/app.sh: No such file or directory/);
    run("echo 'echo hi' > app.sh; sudo systemctl start app");
    expect(status("app")).toContain("Failed at step EXEC spawning /home/user/app.sh: Permission denied");
    run("chmod +x app.sh; sudo systemctl start app");
    expect(status("app")).toContain("Exec format error");
    unit("ExecStart=/home/user/app.sh\\nUser=ghost");
    expect(run("sudo systemctl start app")).toContain("changed on disk. Run 'systemctl daemon-reload'");
    run("sudo systemctl daemon-reload; sudo systemctl start app");
    expect(status("app")).toContain("status=217/USER");
    unit("Restart=no");
    run("sudo systemctl daemon-reload");
    expect(run("sudo systemctl start app")).toBe("Failed to start app.service: Unit app.service has a bad unit file setting.\nSee system logs and 'systemctl status app.service' for details.");
  });

  it("says that timers do not run", () => {
    run("printf '[Timer]\\nOnCalendar=daily\\n' | sudo tee /etc/systemd/system/t.timer; sudo systemctl daemon-reload");
    expect(run("sudo systemctl start t.timer")).toContain("(only services run here, and not timer units: for something by the clock, use crontab -e)");
  });

  it("oneshot waits for the end, and kill counts as a failure", () => {
    script("#!/bin/bash\\nsleep 1\\necho did it\\n");
    unit("Type=oneshot\\nExecStart=/home/user/app.sh\\nRemainAfterExit=yes");
    run("sudo systemctl start app");
    expect(status("app")).toMatch(/Active: active \(exited\)[^]*did it[^]*Finished app\.service - My app\./);
    unit("ExecStart=/usr/bin/sleep 1000");
    run("sudo systemctl daemon-reload; sudo systemctl restart app; sudo kill -9 $(systemctl show -p MainPID --value app)");
    expect(status("app")).toMatch(/Active: failed \(Result: signal\)[^]*Main PID: \d+ \(code=killed, signal=KILL\)[^]*Main process exited, code=killed, status=9\/KILL/);
  });
});

describe("journalctl", () => {
  it("filters by unit, level, time and text", () => {
    expect(run("journalctl -u cron -n 1 --no-pager")).toMatch(/^Dec 22 11:17:01 linux-playground CRON\[\d+\]: \(root\) CMD/);
    expect(run("journalctl -k -o cat -n 3")).toContain("IPv6");
    expect(run("journalctl --since '5 min ago' -q; journalctl --since '5 min ago' -u nginx")).toBe("-- No entries --");
    expect(run("journalctl -g 'startup finished' -o cat")).toContain("Startup finished in");
    expect(run("journalctl -r | head -1; journalctl | tail -1").split("\n")).toHaveLength(2);
    expect(run("journalctl -p nope; journalctl --since nope; journalctl --nope")).toBe("Unknown log level nope\nFailed to parse timestamp: nope\njournalctl: unrecognized option '--nope'");
    expect(run("journalctl _PID=812 -n 1")).toContain("sshd[812]");
  });

  it("follows what is added", () => {
    const { stream } = sh.execute("journalctl -f -u cron -n 0");
    sh.machine.journal.write({ who: "cron", pid: 688, text: "new line", unit: "cron.service" });
    expect(stream!.tick().lines.map((l) => l.content).join()).toContain("cron[688]: new line");
    stream!.interrupt();
  });

  it("is for those who may read the logs", () => {
    run("sudo useradd -m ana");
    expect(run("sudo -u ana journalctl; echo $?")).toMatch(/^Hint: You are currently not seeing[^]*No journal files were opened due to insufficient permissions\.\n1$/);
  });

  it("remembers the visits before this one", () => {
    run("sudo ls");
    vi.advanceTimersByTime(3_600_000);
    sh = new ShellSession(VirtualFileSystem.deserialize(sh.vfs.serialize()));
    expect(run("journalctl --list-boots | wc -l; journalctl --no-pager | grep -c -- '-- Boot'")).toBe("3\n1");
    expect(run("journalctl -b -g COMMAND=/usr/bin/ls -q; journalctl -b -1 -g COMMAND=/usr/bin/ls -o cat")).toContain("USER=root ; COMMAND=/usr/bin/ls");
  });

  it("the logs of the system grow", () => {
    expect(run("sudo true; tail -1 /var/log/auth.log")).toContain("sudo: pam_unix(sudo:session): session closed for user root");
    run("sudo systemctl stop rsyslog");
    const before = run("wc -l < /var/log/auth.log");
    expect(run("sudo true; wc -l < /var/log/auth.log")).toBe(before);
  });
});
