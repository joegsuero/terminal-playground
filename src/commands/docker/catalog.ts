/**
 * What the simulator knows about well-known images: their size, what they run,
 * and the system they are built on. rootfs.ts turns this into files. Images
 * nobody described here get sensible defaults, so `docker run` still works.
 */

import type { HealthOptions } from "@/types/types";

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
  /** Ports it declares that are not TCP. */
  udp?: number[];
  volumes: string[];
  labels?: Record<string, string>;
  healthcheck?: HealthOptions;
  stopSignal?: string;
  /** What runs the shell form of RUN, CMD... when it is not /bin/sh -c. */
  shell?: string[];
  /** Instructions for the builds that start from it. */
  onbuild?: string[];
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
  "polinux/stress": { os: "alpine", size: "9.74MB", version: "1.0.4", cmd: ["stress"], programs: ["stress"] },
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

/** Words a tag may be made of, besides versions: "16-alpine", "8.2-fpm-bookworm". */
const TAG_WORDS = new Set("latest stable mainline edge rolling lts current alpine slim bookworm bullseye buster trixie jammy noble focal mantic perl otel fpm apache cli zts management jdk jre temurin community oss glibc musl uclibc debian ubuntu standard dev perl bare builder windowsservercore nanoserver linux unprivileged enterprise test rc beta".split(" "));

/** Whether an image has a tag. The simulator does not know the list, only what tags look like and which versions cannot be yet. */
export const tagExists = (repository: string, tag: string): boolean => {
  const entry = entryFor(officialName(repository));
  if (!entry) return false;
  const fits = tag.split("-").every((part) => {
    const [, word, number] = part.match(/^([a-z]*)(v?[\d.]*\w*)$/i) ?? [];
    return word !== undefined && (word === "" || TAG_WORDS.has(word) || /^(v|rc|beta|php|java|jdk|jre|ubi)$/.test(word)) && (number === "" || /^v?\d[\d.]*\w*$/.test(number));
  });
  const major = Number(tag.match(/^v?(\d+)/)?.[1]);
  const newest = Number(entry.version.split(".")[0]);
  return fits && !(major > newest + 4);
};

/** What `docker search` says about each image. */
const ABOUT: Record<string, [about: string, stars: number]> = {
  "hello-world": ["Hello World! (an example of minimal Dockerization)", 2300], nginx: ["Official build of Nginx.", 20300], httpd: ["The Apache HTTP Server Project", 4800],
  postgres: ["The PostgreSQL object-relational database system provides reliability and data integrity.", 13900], mysql: ["MySQL is a widely used, open-source relational database management system (RDBMS).", 15500],
  mariadb: ["MariaDB Server is a high performing open source relational database, forked from MySQL.", 5900], redis: ["Redis is the world's fastest data platform for caching, vector search, and NoSQL databases.", 13000],
  node: ["Node.js is a JavaScript-based platform for server-side and networking applications.", 13700], python: ["Python is an interpreted, interactive, object-oriented, open-source programming language.", 9900],
  ubuntu: ["Ubuntu is a Debian-based Linux operating system based on free software.", 17300], debian: ["Debian is a Linux distribution that's composed entirely of free and open-source software.", 5100],
  "polinux/stress": ["A docker container to generate workload, based on stress", 38],
  alpine: ["A minimal Docker image based on Alpine Linux with a complete package index and only 5 MB in size!", 11200], busybox: ["Busybox base image.", 3400], golang: ["Go (golang) is a general purpose, higher-level, imperative programming language.", 4900],
  rust: ["Rust is a systems programming language focused on safety, speed, and concurrency.", 1200], gcc: ["The GNU Compiler Collection is a compiling system that supports several languages.", 850], centos: ["DEPRECATED; The official build of CentOS.", 7700],
  fedora: ["Official Docker builds of Fedora", 1200], amazonlinux: ["Amazon Linux provides a stable, secure, and high-performance execution environment for applications running on Amazon EC2.", 1100], rockylinux: ["The official build of Rocky Linux.", 240],
  bash: ["Bash is the GNU Project's Bourne Again SHell", 550], openjdk: ["Pre-release / non-production builds of OpenJDK", 3900], "eclipse-temurin": ["Official Images for OpenJDK binaries built by Eclipse Temurin.", 620],
  php: ["While designed for web development, the PHP scripting language also provides general-purpose use.", 7700], ruby: ["Ruby is a dynamic, reflective, object-oriented, general-purpose, open-source programming language.", 2400],
  perl: ["Perl is a high-level, general-purpose, interpreted, dynamic programming language.", 470], mongo: ["MongoDB document databases provide high availability and easy scalability.", 10400], rabbitmq: ["RabbitMQ is an open source multi-protocol messaging broker.", 5200],
  memcached: ["Free & open source, high-performance, distributed memory object caching system.", 2300], caddy: ["Caddy 2 is a powerful, enterprise-ready, open source web server with automatic HTTPS written in Go.", 870], traefik: ["Traefik, The Cloud Native Edge Router", 3500],
  haproxy: ["HAProxy - The Reliable, High Performance TCP/HTTP Load Balancer", 1950], wordpress: ["The WordPress rich content management system can utilize plugins, widgets, and themes.", 5800], ghost: ["Ghost is a free and open source blogging platform written in JavaScript", 1750],
  nextcloud: ["Manual docker image of Nextcloud", 4300], registry: ["Distribution implementation for storing and distributing of container images and artifacts", 4100], elasticsearch: ["Elasticsearch is a powerful open source search and analytics engine that makes data easy to explore.", 6500],
  influxdb: ["InfluxDB is the open source time series data platform.", 1950], cassandra: ["Apache Cassandra is an open-source distributed storage system.", 1550], couchdb: ["CouchDB is a database that uses JSON for documents, an HTTP API, & JavaScript/declarative indexing.", 560],
  sonarqube: ["Official images for SonarQube Server and SonarQube Community Build.", 2500], vault: ["DEPRECATED; use hashicorp/vault instead", 1100], consul: ["DEPRECATED; use hashicorp/consul instead", 1450], nats: ["NATS is an open source, secure and high performance messaging system.", 640],
};

export interface HubResult {
  name: string;
  about: string;
  stars: number;
  official: boolean;
}

/** Images whose name or description has the term, best known first. */
export const hubSearch = (term: string): HubResult[] =>
  Object.entries(ABOUT)
    .filter(([name, [about]]) => name.includes(term) || new RegExp(`\\b${term.replace(/[^\w ]/g, ".")}\\b`, "i").test(about))
    .map(([name, [about, stars]]) => ({ name, about, stars, official: !name.includes("/") }))
    .sort((a, b) => Number(b.name === term) - Number(a.name === term) || b.stars - a.stars);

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
