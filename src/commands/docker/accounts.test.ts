import { beforeEach, describe, expect, it } from "vitest";
import { DockerEngine } from "@/lib/DockerEngine";
import { DockerSession } from "@/lib/DockerSession";

let sh: DockerSession;
/** What a script prints in a new container of an image. */
const inside = (image: string, script: string) => sh.execute(`docker run --rm ${image} sh -c '${script}'`).lines.map((l) => l.content).join("\n");

beforeEach(() => {
  sh = new DockerSession(new DockerEngine());
  sh.execute("docker pull -q alpine; docker pull -q ubuntu");
});

describe("accounts in Alpine", () => {
  it("a user for the program, as in most Dockerfiles", () => {
    expect(inside("alpine", "addgroup -S app && adduser -S app -G app && id app && grep app /etc/passwd")).toBe("uid=100(app) gid=101(app) groups=101(app)\napp:x:100:101:Linux User,,,:/home/app:/bin/false");
    expect(inside("alpine", "adduser -D -u 1500 bob; id bob; su bob -c whoami; addgroup team; addgroup bob team; id -nG bob; deluser bob team; deluser --remove-home bob; ls /home; id bob")).toBe("uid=1500(bob) gid=1500(bob) groups=1500(bob)\nbob\nbob team\nid: 'bob': no such user");
  });
  it("the programs of Debian come in a package", () => {
    expect(inside("alpine", "useradd bob")).toBe("/bin/sh: useradd: not found\n(this image does not bring useradd. To add it: apk add shadow)");
    expect(inside("alpine", "apk add -q shadow; useradd -m bob; id -un bob; ls /home")).toBe("bob\nbob");
  });
  it("says what is wrong", () => {
    expect(inside("alpine", "adduser -D bob; adduser -D bob; adduser -D ana -G x; addgroup bob; delgroup bob; deluser x; adduser bob x; su bob -c \"adduser z\"")).toBe(
      "adduser: user 'bob' in use\nadduser: unknown group x\naddgroup: group 'bob' in use\ndelgroup: 'bob' still has 'bob' as their primary group!\ndeluser: unknown user x\nadduser: unknown group x\nadduser: permission denied (are you root?)");
    expect(inside("alpine", "visudo; chage -l root")).toBe("/bin/sh: visudo: not found\n(this image does not bring visudo. To add it: apk add sudo)\n/bin/sh: chage: not found\n(this image does not bring chage. To add it: apk add shadow)");
  });
});

describe("accounts in Ubuntu", () => {
  it("adduser speaks as Debian's", () => expect(inside("ubuntu", "adduser --disabled-password --gecos \"\" bob; passwd -S bob")).toMatch(/^info: Adding user `bob' \.\.\.\n[^]*\nbob L \d{4}-/));
  it("sudo comes with its rules", () => {
    expect(inside("ubuntu", "apt-get update -qq; apt-get install -y -qq sudo; useradd bob; su bob -c \"sudo -n id\"; echo \"bob ALL=(ALL) NOPASSWD: ALL\" > /etc/sudoers.d/bob; su bob -c \"sudo id -un\"")).toBe("bob is not in the sudoers file.\nroot");
  });
  it("nobody logs in to a container", () => expect(inside("ubuntu", "who; users; echo done")).toBe("done"));
});
