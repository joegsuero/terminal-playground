/**
 * What the simulator knows about well-known images: their size, what they run,
 * and the system they are built on. rootfs.ts turns this into files. Images
 * nobody described here get sensible defaults, so `docker run` still works.
 */

export type Os = "debian" | "ubuntu" | "alpine";

/** What an image says about the containers made from it. */
export interface ImageConfig {
  /** Runs first, with the command as its arguments. */
  entrypoint: string[];
  cmd: string[];
  /** NAME=value. */
  env: string[];
  workdir: string;
  user: string;
  ports: number[];
  volumes: string[];
}

export interface ImageSpec {
  /** "nginx": the key in the catalog. */
  name: string;
  os: Os;
  size: string;
  /** Version of the main program: "16.20.2" for node:16-alpine. */
  version: string;
  config: ImageConfig;
  /** Programs it brings beyond its base system. */
  programs: string[];
  /** A server this playground only knows by name: it says it started, and stays. */
  generic?: boolean;
}

interface Entry {
  os?: Os;
  size: string;
  /** Size of the -alpine and -slim variants. */
  small?: string;
  version: string;
  /** Newest version of each major one, for tags like node:18. */
  versions?: Record<string, string>;
  entrypoint?: string[];
  cmd: string[];
  env?: (version: string) => string[];
  port?: number;
  workdir?: string;
  programs?: string[];
  generic?: boolean;
}

const ENTRYPOINT = ["docker-entrypoint.sh"];

const CATALOG: Record<string, Entry> = {
  "hello-world": { size: "13.3kB", version: "1", cmd: ["/hello"] },
  nginx: {
    size: "187MB", small: "42.6MB", version: "1.25.3",
    versions: { "1.24": "1.24.0", "1.25": "1.25.3" },
    entrypoint: ["/docker-entrypoint.sh"], cmd: ["nginx", "-g", "daemon off;"], port: 80,
    env: (v) => [`NGINX_VERSION=${v}`], programs: ["nginx", "curl"],
  },
  httpd: { size: "168MB", small: "59.4MB", version: "2.4.58", cmd: ["httpd-foreground"], port: 80, workdir: "/usr/local/apache2", programs: ["httpd-foreground"], env: (v) => [`HTTPD_VERSION=${v}`] },
  postgres: {
    size: "432MB", small: "240MB", version: "16.1", versions: { 13: "13.13", 14: "14.10", 15: "15.5", 16: "16.1" },
    entrypoint: ENTRYPOINT, cmd: ["postgres"], port: 5432,
    env: (v) => [`PG_MAJOR=${v.split(".")[0]}`, `PG_VERSION=${v}`, "PGDATA=/var/lib/postgresql/data"], programs: ["postgres", "psql", "pg_isready"],
  },
  mysql: { size: "577MB", version: "8.2.0", entrypoint: ENTRYPOINT, cmd: ["mysqld"], port: 3306, env: (v) => [`MYSQL_VERSION=${v}-1.el8`], programs: ["mysqld", "mysql"] },
  mariadb: { size: "405MB", version: "11.2.2", entrypoint: ENTRYPOINT, cmd: ["mariadbd"], port: 3306, env: (v) => [`MARIADB_VERSION=1:${v}+maria~ubu2204`], programs: ["mariadbd", "mysql"] },
  redis: { size: "138MB", small: "41MB", version: "7.2.3", entrypoint: ENTRYPOINT, cmd: ["redis-server"], port: 6379, workdir: "/data", env: (v) => [`REDIS_VERSION=${v}`], programs: ["redis-server", "redis-cli"] },
  node: {
    size: "1.1GB", small: "118MB", version: "21.5.0", versions: { 14: "14.21.3", 16: "16.20.2", 18: "18.19.0", 20: "20.10.0", 21: "21.5.0", 22: "22.12.0", lts: "20.10.0" },
    entrypoint: ENTRYPOINT, cmd: ["node"], env: (v) => [`NODE_VERSION=${v}`, "YARN_VERSION=1.22.19"], programs: ["node", "npm", "npx", "yarn"],
  },
  python: {
    size: "1.02GB", small: "130MB", version: "3.12.1", versions: { 3.9: "3.9.18", "3.10": "3.10.13", 3.11: "3.11.7", 3.12: "3.12.1", 3: "3.12.1" },
    cmd: ["python3"], env: (v) => ["LANG=C.UTF-8", `PYTHON_VERSION=${v}`], programs: ["python3", "python", "pip", "pip3"],
  },
  ubuntu: { os: "ubuntu", size: "77.9MB", version: "22.04", cmd: ["/bin/bash"], programs: ["ps", "top", "free", "uptime", "pgrep", "pkill"] },
  debian: { size: "117MB", small: "74.8MB", version: "12", cmd: ["bash"] },
  alpine: { os: "alpine", size: "7.8MB", version: "3.19.0", cmd: ["/bin/sh"] },
  busybox: { os: "alpine", size: "4.26MB", version: "1.36.1", cmd: ["sh"] },
};

/** Other official images: the ones that open a shell, and the servers. */
const WITH_SHELL = ["golang", "rust", "gcc", "centos", "fedora", "amazonlinux", "rockylinux", "bash", "openjdk", "eclipse-temurin", "php", "ruby", "perl"];
const SERVERS: Record<string, [command: string, port: number]> = {
  mongo: ["mongod", 27017], rabbitmq: ["rabbitmq-server", 5672], memcached: ["memcached", 11211], caddy: ["caddy", 80], traefik: ["traefik", 80],
  haproxy: ["haproxy", 80], wordpress: ["apache2-foreground", 80], ghost: ["ghost", 2368], nextcloud: ["apache2-foreground", 80], registry: ["registry", 5000],
  elasticsearch: ["elasticsearch", 9200], influxdb: ["influxd", 8086], cassandra: ["cassandra", 9042], couchdb: ["couchdb", 5984], sonarqube: ["sonarqube", 9000],
  vault: ["vault", 8200], consul: ["consul", 8500], nats: ["nats-server", 4222],
};

/** "library/nginx" -> "nginx"; "docker.io/library/redis" -> "redis". */
const officialName = (repository: string) => repository.replace(/^(docker\.io\/)?(library\/)?/, "");

const entryFor = (name: string): Entry | undefined => {
  if (Object.hasOwn(CATALOG, name)) return CATALOG[name];
  if (WITH_SHELL.includes(name)) return { size: "215MB", version: "1", cmd: [name === "bash" ? "bash" : "/bin/bash"] };
  if (!Object.hasOwn(SERVERS, name)) return undefined;
  const [command, port] = SERVERS[name];
  return { size: "215MB", version: "1", cmd: [command], port, programs: [command], generic: true };
};

/** Whether `docker pull` can find the repository on the (simulated) Docker Hub. */
export const onDockerHub = (repository: string) => entryFor(officialName(repository)) !== undefined;

export const PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/** An image of the catalog, or undefined when there is no such image. */
export const imageSpec = (repository: string, tag = "latest"): ImageSpec | undefined => {
  const name = officialName(repository);
  const entry = entryFor(name);
  if (!entry) return undefined;
  const os = entry.os ?? (tag.includes("alpine") ? "alpine" : "debian");
  const wanted = tag.replace(/-?(alpine|slim|bookworm|bullseye|jammy).*$/, "");
  const known = Object.entries(entry.versions ?? {}).find(([major]) => wanted === major)?.[1];
  const version = known ?? (/^\d+(\.\d+)+$/.test(wanted) ? wanted : entry.version);
  return {
    name,
    os,
    size: /alpine|slim/.test(tag) && entry.small ? entry.small : entry.size,
    version,
    config: {
      entrypoint: entry.entrypoint ?? [],
      cmd: entry.cmd,
      env: [`PATH=${PATH}`, ...(entry.env?.(version) ?? [])],
      workdir: entry.workdir ?? "",
      user: "",
      ports: entry.port ? [entry.port] : [],
      volumes: [],
    },
    programs: entry.programs ?? [],
    generic: entry.generic,
  };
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

Share images, automate workflows, and more with a free Docker ID:
 https://hub.docker.com/

For more examples and ideas, visit:
 https://docs.docker.com/get-started/
`;

export const OS_RELEASE: Record<Os, string> = {
  debian: `PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"
NAME="Debian GNU/Linux"
VERSION_ID="12"
VERSION="12 (bookworm)"
VERSION_CODENAME=bookworm
ID=debian
`,
  ubuntu: `PRETTY_NAME="Ubuntu 22.04.3 LTS"
NAME="Ubuntu"
VERSION_ID="22.04"
VERSION="22.04.3 LTS (Jammy Jellyfish)"
ID=ubuntu
ID_LIKE=debian
`,
  alpine: `NAME="Alpine Linux"
ID=alpine
VERSION_ID=3.19.0
PRETTY_NAME="Alpine Linux v3.19"
`,
};
