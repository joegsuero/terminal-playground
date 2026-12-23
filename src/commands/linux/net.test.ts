import { beforeEach, describe, expect, it } from "vitest";
import { ShellSession } from "@/lib/ShellSession";
import { HOME, VirtualFileSystem } from "@/lib/vfs";

let sh: ShellSession;
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});

describe("curl", () => {
  it("sends forms, JSON, headers and a password", () => {
    expect(run("curl -s -d a=1 -d b=2 httpbin.org/post | jq -c '[.form, .headers[\"Content-Type\"]]'")).toBe('[{"a":"1","b":"2"},"application/x-www-form-urlencoded"]');
    expect(run(`curl -s --json '{"a":1}' -X PUT httpbin.org/anything | jq -c '[.method, .json]'`)).toBe('["PUT",{"a":1}]');
    expect(run("curl -s -H 'X-Token: abc' -A me -H 'Accept:' httpbin.org/headers | jq -c .headers")).toBe('{"Host":"httpbin.org","User-Agent":"me","X-Token":"abc"}');
    expect(run("curl -s -G -d q=1 --data-urlencode 'w=a b' httpbin.org/get | jq -c .args")).toBe('{"q":"1","w":"a b"}');
    expect(run("curl -s -u me:pw httpbin.org/basic-auth/me/pw | jq .authenticated; curl -s -o /dev/null -w '%{http_code}' httpbin.org/basic-auth/me/pw")).toBe("true\n401");
    run("echo body > f");
    expect(run("curl -s --data-binary @f httpbin.org/anything -H 'Content-Type: text/plain' | jq .data; curl -s -d @none httpbin.org/post; echo $?")).toMatch(/^"body\\n"\ncurl: Failed to open none[^]*\n2$/);
  });

  it("follows redirects with -L only", () => {
    expect(run("curl -s -o /dev/null -w '%{http_code} %{redirect_url}\\n' httpbin.org/redirect/2")).toBe("302 http://httpbin.org/relative-redirect/1");
    expect(run("curl -sL -o /dev/null -w '%{http_code} %{num_redirects} %{url_effective}\\n' httpbin.org/redirect/2")).toBe("200 2 http://httpbin.org/get");
    expect(run("curl -sSL --max-redirs 1 httpbin.org/redirect/3; echo $?")).toBe("curl: (47) Maximum (1) redirects followed\n47");
  });

  it("shows the conversation, and fails when asked to", () => {
    expect(run("curl -v -s -o /dev/null example.com").split("\n")).toEqual(expect.arrayContaining(["> GET / HTTP/1.1", "> Host: example.com", "< HTTP/1.1 200 OK", "* Connection #0 to host example.com left intact"]));
    expect(run("curl -fsS httpbin.org/status/503; echo $?")).toBe("curl: (22) The requested URL returned error: 503\n22");
    expect(run("curl -z 1 example.com; echo $?")).toBe("curl: option -z: is unknown\ncurl: try 'curl --help' or 'curl --manual' for more information\n2");
  });
});

describe("wget", () => {
  it("says how it went in the exit status", () => {
    expect(run("wget -q --spider example.com; echo $?; wget -q httpbin.org/status/404; echo $?; wget -q none.invalid; echo $?")).toBe("0\n8\n4");
    expect(run("wget -qO- httpbin.org/redirect/1 | jq -r .url; wget -qO- --header='X-A: 1' httpbin.org/headers | jq -r '.headers[\"X-A\"]'")).toBe("http://httpbin.org/get\n1");
    run("wget -q example.com; wget -q -nc example.com");
    expect(run("ls index*")).toBe("index.html");
  });
});

describe("interfaces and routes", () => {
  it("ip and ifconfig agree with hostname -I", () => {
    const own = run("hostname -I");
    expect(run("ip -br -4 addr | tail -1")).toBe(`eth0             UP             ${own}/24 `);
    expect(run("ip addr show eth0 | awk '/inet / {print $2}'; ifconfig eth0 | awk '/inet / {print $2}'")).toBe(`${own}/24\n${own}`);
    expect(run("ip route | head -1; ip route get 8.8.8.8 | head -1")).toBe("default via 192.0.2.1 dev eth0 proto static \n8.8.8.8 via 192.0.2.1 dev eth0 src 192.0.2.15 uid 1000 ");
  });

  it("do not pretend to change anything", () => {
    expect(run("ip addr add 10.0.0.1/8 dev eth0; echo $?")).toBe("RTNETLINK answers: Operation not permitted\n2");
    expect(run("ip addr show eth9; ip nothing")).toBe('Device "eth9" does not exist.\nObject "nothing" is unknown, try "ip help".');
  });
});

describe("ports", () => {
  it("ss and netstat show the program only to who may know", () => {
    expect(run("ss -tln | grep :22")).toBe("LISTEN 0      128            0.0.0.0:22         0.0.0.0:*");
    expect(run("ss -tlnp | grep -c users; sudo ss -tlnpH | grep :22")).toBe('0\nLISTEN 0      128            0.0.0.0:22         0.0.0.0:* users:(("sshd",pid=812,fd=3))');
    expect(run("sudo netstat -tlnp | grep :22").trim()).toMatch(/^tcp .* 0\.0\.0\.0:22 .* LISTEN +812\/sshd$/);
  });

  it("nc tries them", () => {
    run("echo 127.0.0.1 app.test | sudo tee -a /etc/hosts");
    expect(run("ping -c 1 app.test | head -2")).toMatch(/^PING app.test \(127\.0\.0\.1\) 56\(84\) bytes of data\.\n64 bytes from app\.test \(127\.0\.0\.1\): /);
    expect(run("nc -zv localhost 22 80 2>&1 | grep -c succeeded")).toBe("2");
    expect(run("nc -zv localhost 22-23; nc -z localhost 81; echo $?; nc -z localhost 22; echo $?")).toBe(
      "Connection to localhost (127.0.0.1) 22 port [tcp/ssh] succeeded!\nnc: connect to localhost (127.0.0.1) port 23 (tcp) failed: Connection refused\n1\n0"
    );
    expect(run("printf 'GET /ip HTTP/1.0\\r\\n\\r\\n' | nc httpbin.org 80 | head -1")).toBe("HTTP/1.1 200 OK\r");
  });
});

it("dig and host answer what they know", () => {
  const address = run("dig +short example.com");
  expect(address).toMatch(/^\d+(\.\d+){3}$/);
  expect(run("host example.com | head -1; dig +noall +answer example.com MX")).toBe(`example.com has address ${address}\nexample.com.\t3600\tIN\tMX\t0 .`);
  expect(run("dig none.invalid | grep -o 'status: [A-Z]*'; host none; echo $?")).toBe("status: NXDOMAIN\nHost none not found: 3(NXDOMAIN)\n1");
});

describe("ssh", () => {
  it("opens a session on this computer, once it is trusted", () => {
    const first = sh.execute("ssh localhost");
    expect(first.ask?.prompt).toContain("Are you sure you want to continue connecting");
    first.stream!.tick("yes");
    expect(run("pwd; tty; exit")).toContain(`${HOME}\n/dev/pts/1`);
    expect(run("cat .ssh/known_hosts")).toMatch(/^localhost ssh-ed25519 /);
    expect(run("tty")).toBe("/dev/pts/0");
    expect(run("ssh localhost 'echo $((1 + 1)); false'; echo $?")).toBe("2\n1");
    expect(run("ssh root@localhost; echo $?")).toBe("root@localhost: Permission denied (publickey).\n255");
  });

  it("says that the others are not there", () => {
    expect(run("ssh nohost; echo $?").split("\n")).toEqual(["ssh: Could not resolve hostname nohost: Name or service not known", expect.stringContaining("no other computers"), "255"]);
  });

  it("ssh-keygen makes keys, asks, and does not overwrite", () => {
    const first = sh.execute("ssh-keygen -t ed25519");
    expect(first.ask?.prompt).toBe(`Enter file in which to save the key (${HOME}/.ssh/id_ed25519): `);
    first.stream!.tick("");
    first.stream!.tick("");
    expect(first.stream!.tick("").done).toBe(true);
    expect(run("stat -c '%a %n' .ssh .ssh/*; cut -d' ' -f1,3 .ssh/id_ed25519.pub")).toBe("700 .ssh\n600 .ssh/id_ed25519\n644 .ssh/id_ed25519.pub\nssh-ed25519 user@linux-playground");
    expect(run("ssh-keygen -l | grep -c 'SHA256:.*(ED25519)'; ssh-keygen -q -t rsa -b 2048 -N '' -f r; ssh-keygen -lf r | cut -d' ' -f1")).toBe("1\n2048");
    expect(sh.execute("ssh-keygen -t ed25519 -N '' -f r").ask?.prompt).toContain("Overwrite (y/n)?");
  });

  it("scp copies to itself", () => {
    expect(run("scp -q notes.md c.md; cmp notes.md c.md && echo same; scp none x; echo $?")).toBe('same\nscp: stat local "none": No such file or directory\n1');
  });
});

it("curl -L goes where the answer says, with its password only to the same computer", () => {
  expect(run("curl -sL 'httpbin.org/redirect-to?url=/get?x=1' | jq -c .args")).toBe('{"x":"1"}');
  expect(run("curl -sL -u ana:pw 'httpbin.org/redirect-to?url=/headers' | grep -c Authorization")).toBe("1");
  expect(run("curl -sLv -u ana:pw 'httpbin.org/redirect-to?url=http://example.com/' 2>&1 | grep -E '^> (Host|Auth)'")).toBe("> Host: httpbin.org\n> Authorization: Basic YW5hOnB3\n> Host: example.com");
});
