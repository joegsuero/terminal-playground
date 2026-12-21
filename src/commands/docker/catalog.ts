/**
 * What the simulator knows about well-known images: how big they are, what
 * they run by default, whether they keep running (a service) or exit (a task
 * or a shell), and what their logs look like. Unknown images get sensible
 * defaults, so `docker run anything` still works.
 */
import type { DockerContainer } from "@/types/types";

export type ImageKind =
  /** Keeps running: nginx, postgres, an app image. */
  | "service"
  /** Runs its command and exits: hello-world. */
  | "task"
  /** A base OS image whose default command is a shell: exits unless -it. */
  | "shell";

export interface ImageInfo {
  kind: ImageKind;
  size: string;
  /** Default command, as `docker ps` shows it. */
  cmd: string;
  /** Port the image exposes, if any. */
  port?: number;
  os: "debian" | "ubuntu" | "alpine";
  /** Startup log lines (without timestamps). */
  logs: (c: DockerContainer) => string[];
  /** Files under "/" worth listing beyond the usual top-level dirs. */
  files?: Record<string, string[]>;
}

const nginxLogs = () => [
  "/docker-entrypoint.sh: /docker-entrypoint.d/ is not empty, will attempt to perform configuration",
  "/docker-entrypoint.sh: Launching /docker-entrypoint.d/10-listen-on-ipv6-by-default.sh",
  "/docker-entrypoint.sh: Configuration complete; ready for start up",
  "[notice] 1#1: nginx/1.25.3",
  "[notice] 1#1: start worker processes",
];

const CATALOG: Record<string, ImageInfo> = {
  "hello-world": {
    kind: "task",
    size: "13.3kB",
    cmd: "/hello",
    os: "debian",
    logs: () => HELLO.split("\n"),
  },
  nginx: {
    kind: "service",
    size: "187MB",
    cmd: "/docker-entrypoint.sh nginx -g 'daemon off;'",
    port: 80,
    os: "debian",
    logs: nginxLogs,
    files: { "/usr/share/nginx/html": ["50x.html", "index.html"], "/etc/nginx": ["conf.d", "mime.types", "nginx.conf"] },
  },
  httpd: {
    kind: "service",
    size: "168MB",
    cmd: "httpd-foreground",
    port: 80,
    os: "debian",
    logs: () => ["AH00558: httpd: Could not reliably determine the server's fully qualified domain name", "Apache/2.4.58 (Unix) configured -- resuming normal operations"],
  },
  postgres: {
    kind: "service",
    size: "432MB",
    cmd: "docker-entrypoint.sh postgres",
    port: 5432,
    os: "debian",
    logs: (c) =>
      (c.env ?? []).some((e) => e.startsWith("POSTGRES_PASSWORD="))
        ? [
            "PostgreSQL init process complete; ready for start up.",
            "LOG:  starting PostgreSQL 16.1 on x86_64-pc-linux-gnu",
            "LOG:  listening on IPv4 address \"0.0.0.0\", port 5432",
            "LOG:  database system is ready to accept connections",
          ]
        : [
            "Error: Database is uninitialized and superuser password is not specified.",
            "       You must specify POSTGRES_PASSWORD to a non-empty value for the",
            "       superuser. For example, \"-e POSTGRES_PASSWORD=password\" on \"docker run\".",
          ],
  },
  mysql: {
    kind: "service",
    size: "577MB",
    cmd: "docker-entrypoint.sh mysqld",
    port: 3306,
    os: "debian",
    logs: () => ["[Server] /usr/sbin/mysqld (mysqld 8.2.0) starting as process 1", "[Server] ready for connections. Version: '8.2.0'  port: 3306"],
  },
  redis: {
    kind: "service",
    size: "138MB",
    cmd: "docker-entrypoint.sh redis-server",
    port: 6379,
    os: "debian",
    logs: () => ["# Redis version=7.2.3, bits=64, commit=00000000", "* Ready to accept connections tcp"],
  },
  node: {
    kind: "service",
    size: "118MB",
    cmd: "docker-entrypoint.sh node",
    port: 3000,
    os: "alpine",
    logs: (c) => {
      const link = c.links?.[0];
      if (!link) return ["> app@1.0.0 start", "Server listening on port 3000"];
      const alias = link.split(":")[1] ?? link.split(":")[0];
      return ["> app@1.0.0 start", `Connecting to postgres at ${alias}:5432...`, "Connected to database", "Server listening on port 3000"];
    },
  },
  python: {
    kind: "shell",
    size: "1.02GB",
    cmd: "python3",
    os: "debian",
    logs: () => [],
  },
  ubuntu: { kind: "shell", size: "77.9MB", cmd: "/bin/bash", os: "ubuntu", logs: () => [] },
  debian: { kind: "shell", size: "117MB", cmd: "bash", os: "debian", logs: () => [] },
  alpine: { kind: "shell", size: "7.8MB", cmd: "/bin/sh", os: "alpine", logs: () => [] },
  busybox: { kind: "shell", size: "4.26MB", cmd: "sh", os: "alpine", logs: () => [] },
};

/** Images built or committed by the learner behave like an app service. */
const APP: ImageInfo = {
  kind: "service",
  size: "126MB",
  cmd: "docker-entrypoint.sh npm start",
  port: 3000,
  os: "alpine",
  logs: () => ["> app@1.0.0 start", "> node server.js", "Server listening on port 3000"],
};

/** Other official images `docker pull` accepts; they behave like a generic service. */
const OFFICIAL = [
  "mongo", "mariadb", "rabbitmq", "memcached", "golang", "php", "ruby", "rust", "openjdk",
  "eclipse-temurin", "gcc", "perl", "caddy", "traefik", "haproxy", "wordpress", "ghost",
  "nextcloud", "registry", "centos", "fedora", "amazonlinux", "rockylinux", "elasticsearch",
  "influxdb", "cassandra", "couchdb", "sonarqube", "vault", "consul", "bash", "nats",
];

const generic = (name: string): ImageInfo => ({
  kind: "service",
  size: "215MB",
  cmd: `docker-entrypoint.sh ${name}`,
  os: "debian",
  logs: () => [`Starting ${name}...`, `${name} is ready`],
});

/** "library/nginx" -> "nginx"; "docker.io/library/redis" -> "redis". */
const officialName = (repository: string) => repository.replace(/^(docker\.io\/)?(library\/)?/, "");

/** How an image behaves. `base` is the catalog image it derives from, when known. */
export const imageInfo = (repository: string): ImageInfo => {
  const name = officialName(repository);
  if (CATALOG[name]) return CATALOG[name];
  if (OFFICIAL.includes(name)) return generic(name);
  return APP;
};

/** Whether `docker pull` can find the repository on the (simulated) Docker Hub. */
export const onDockerHub = (repository: string) => {
  const name = officialName(repository);
  return name in CATALOG || OFFICIAL.includes(name);
};

export const HELLO = `
Hello from Docker!
This message shows that your installation appears to be working correctly.

To generate this message, Docker took the following steps:
 1. The Docker client contacted the Docker daemon.
 2. The Docker daemon pulled the "hello-world" image from the Docker Hub.
    (amd64)
 3. The Docker daemon created a new container from that image which runs the
    executable that produces the output you are currently reading.
 4. The Docker daemon streamed that output to the Docker client, which sent it
    to your terminal.

To try something more ambitious, you can run an Ubuntu container with:
 $ docker run -it ubuntu bash

For more examples and ideas, visit:
 https://docs.docker.com/get-started/`;

export const OS_RELEASE: Record<ImageInfo["os"], string> = {
  debian: `PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"
NAME="Debian GNU/Linux"
VERSION_ID="12"
VERSION="12 (bookworm)"
ID=debian`,
  ubuntu: `PRETTY_NAME="Ubuntu 22.04.3 LTS"
NAME="Ubuntu"
VERSION_ID="22.04"
VERSION="22.04.3 LTS (Jammy Jellyfish)"
ID=ubuntu
ID_LIKE=debian`,
  alpine: `NAME="Alpine Linux"
ID=alpine
VERSION_ID=3.19.0
PRETTY_NAME="Alpine Linux v3.19"`,
};
