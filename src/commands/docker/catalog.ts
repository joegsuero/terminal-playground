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
  release: Release;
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
  /** More ports it declares. */
  ports?: number[];
  volumes?: string[];
  stopSignal?: string;
  workdir?: string;
  programs?: string[];
  generic?: boolean;
  /** What depends on the version or on the words of the tag. */
  variant?: (version: string, tag: string) => Partial<Pick<Entry, "size" | "ports" | "programs" | "cmd" | "env">>;
}

const ENTRYPOINT = ["docker-entrypoint.sh"];

const CATALOG: Record<string, Entry> = {
  "hello-world": { size: "13.3kB", version: "1", cmd: ["/hello"] },
  nginx: {
    size: "187MB", small: "42.6MB", version: "1.25.3",
    versions: { "1.24": "1.24.0", "1.25": "1.25.3" },
    entrypoint: ["/docker-entrypoint.sh"], cmd: ["nginx", "-g", "daemon off;"], port: 80, stopSignal: "SIGQUIT",
    env: (v) => [`NGINX_VERSION=${v}`], programs: ["nginx", "curl"],
  },
  httpd: { size: "168MB", small: "59.4MB", version: "2.4.58", cmd: ["httpd-foreground"], port: 80, stopSignal: "SIGWINCH", workdir: "/usr/local/apache2", programs: ["httpd-foreground", "httpd"], env: (v) => ["HTTPD_PREFIX=/usr/local/apache2", `HTTPD_VERSION=${v}`] },
  postgres: {
    size: "432MB", small: "240MB", version: "16.1", versions: { 13: "13.13", 14: "14.10", 15: "15.5", 16: "16.1" },
    entrypoint: ENTRYPOINT, cmd: ["postgres"], port: 5432, stopSignal: "SIGINT", volumes: ["/var/lib/postgresql/data"],
    env: (v) => [`PG_MAJOR=${v.split(".")[0]}`, `PG_VERSION=${v}`, "PGDATA=/var/lib/postgresql/data"], programs: ["postgres", "psql", "pg_isready", "pg_dump"],
  },
  mysql: {
    size: "577MB", version: "8.2.0", versions: { 5: "5.7.44", 5.7: "5.7.44", 8: "8.2.0", "8.0": "8.0.35" },
    entrypoint: ENTRYPOINT, cmd: ["mysqld"], port: 3306, ports: [33060], volumes: ["/var/lib/mysql"],
    env: (v) => ["GOSU_VERSION=1.16", "MYSQL_MAJOR=innovation", `MYSQL_VERSION=${v}-1.el8`], programs: ["mysqld", "mysql", "mysqldump", "mysqladmin"],
  },
  mariadb: {
    size: "405MB", version: "11.2.2", versions: { 10: "10.11.6", 10.11: "10.11.6", 11: "11.2.2", lts: "10.11.6" },
    entrypoint: ENTRYPOINT, cmd: ["mariadbd"], port: 3306, volumes: ["/var/lib/mysql"], env: (v) => [`MARIADB_VERSION=1:${v}+maria~ubu2204`],
    // The names of MySQL are gone since version 11.
    variant: (v) => ({ programs: ["mariadbd", "mariadb", "mariadb-dump", "mariadb-admin", "healthcheck.sh", ...(parseInt(v) < 11 ? ["mysqld", "mysql", "mysqldump", "mysqladmin"] : [])] }),
  },
  redis: { size: "138MB", small: "41MB", version: "7.2.3", versions: { 6: "6.2.14", 7: "7.2.3" }, entrypoint: ENTRYPOINT, cmd: ["redis-server"], port: 6379, workdir: "/data", volumes: ["/data"], env: (v) => [`REDIS_VERSION=${v}`], programs: ["redis-server", "redis-cli"] },
  mongo: {
    os: "ubuntu", size: "757MB", version: "7.0.4", versions: { 4: "4.4.26", 5: "5.0.23", 6: "6.0.12", 7: "7.0.4" }, entrypoint: ENTRYPOINT, cmd: ["mongod"], port: 27017, volumes: ["/data/configdb", "/data/db"],
    env: (v) => ["GOSU_VERSION=1.16", "JSYAML_VERSION=3.13.1", `MONGO_MAJOR=${v.split(".").slice(0, 2).join(".")}`, `MONGO_VERSION=${v}`],
    variant: (v) => ({ programs: ["mongod", ...(parseInt(v) < 6 ? ["mongo"] : []), ...(parseInt(v) > 4 ? ["mongosh"] : [])] }),
  },
  caddy: {
    os: "alpine", size: "48.4MB", version: "2.7.6", versions: { 2: "2.7.6" }, cmd: ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"], port: 80, ports: [443, 2019], workdir: "/srv",
    env: (v) => [`CADDY_VERSION=v${v}`, "XDG_CONFIG_HOME=/config", "XDG_DATA_HOME=/data"], programs: ["caddy"],
  },
  rabbitmq: {
    os: "ubuntu", size: "217MB", small: "110MB", version: "3.12.10", versions: { 3: "3.12.10", 3.12: "3.12.10" }, entrypoint: ENTRYPOINT, cmd: ["rabbitmq-server"], port: 5672, ports: [4369, 5671, 15691, 15692, 25672], volumes: ["/var/lib/rabbitmq"],
    env: (v) => [`RABBITMQ_VERSION=${v}`, "RABBITMQ_DATA_DIR=/var/lib/rabbitmq"], programs: ["rabbitmq-server", "rabbitmqctl", "rabbitmq-diagnostics", "rabbitmq-plugins"],
    variant: (_, tag) => (tag.includes("management") ? { size: "251MB", ports: [4369, 5671, 15671, 15672, 15691, 15692, 25672] } : {}),
  },
  registry: { os: "alpine", size: "25.4MB", version: "2.8.3", versions: { 2: "2.8.3" }, entrypoint: ["/entrypoint.sh"], cmd: ["/etc/docker/registry/config.yml"], port: 5000, volumes: ["/var/lib/registry"], programs: ["registry"] },
  adminer: { os: "alpine", size: "250MB", version: "4.8.1", versions: { 4: "4.8.1" }, entrypoint: ["entrypoint.sh"], cmd: ["php", "-S", "[::]:8080", "-t", "/var/www/html"], port: 8080, workdir: "/var/www/html", env: (v) => [`ADMINER_VERSION=${v}`, "PHP_VERSION=7.4.33"], programs: ["php"] },
  wordpress: {
    size: "739MB", version: "6.4.2", versions: { 6: "6.4.2" }, entrypoint: ENTRYPOINT, cmd: ["apache2-foreground"], port: 80, stopSignal: "SIGWINCH", workdir: "/var/www/html", volumes: ["/var/www/html"],
    env: () => ["PHP_VERSION=8.2.14", "APACHE_CONFDIR=/etc/apache2"], programs: ["apache2-foreground", "php"],
  },
  node: {
    size: "1.1GB", small: "118MB", version: "21.5.0", versions: { 14: "14.21.3", 16: "16.20.2", 18: "18.19.0", 20: "20.10.0", 21: "21.5.0", 22: "22.12.0", lts: "20.10.0" },
    entrypoint: ENTRYPOINT, cmd: ["node"], env: (v) => [`NODE_VERSION=${v}`, "YARN_VERSION=1.22.19"], programs: ["node", "npm", "npx", "yarn"],
  },
  python: {
    size: "1.02GB", small: "130MB", version: "3.12.1", versions: { 3.9: "3.9.18", "3.10": "3.10.13", 3.11: "3.11.7", 3.12: "3.12.1", 3: "3.12.1" },
    cmd: ["python3"], env: (v) => ["LANG=C.UTF-8", `PYTHON_VERSION=${v}`], programs: ["python3", "python", "pip", "pip3"],
  },
  golang: { size: "823MB", small: "219MB", version: "1.21.6", versions: { 1: "1.21.6", "1.20": "1.20.13", 1.21: "1.21.6", 1.22: "1.22.0", 1.23: "1.23.4" }, cmd: ["bash"], workdir: "/go", env: (v) => [`GOLANG_VERSION=${v}`, "GOPATH=/go"], programs: ["go", "gofmt"] },
  rust: { size: "1.47GB", small: "788MB", version: "1.75.0", versions: { 1: "1.75.0" }, cmd: ["bash"], env: (v) => ["RUSTUP_HOME=/usr/local/rustup", "CARGO_HOME=/usr/local/cargo", `RUST_VERSION=${v}`], programs: ["cargo", "rustc"] },
  ruby: { size: "989MB", small: "95.8MB", version: "3.3.0", versions: { 2.7: "2.7.8", 3: "3.3.0", "3.0": "3.0.6", 3.1: "3.1.4", 3.2: "3.2.2", 3.3: "3.3.0" }, cmd: ["irb"], env: (v) => ["LANG=C.UTF-8", `RUBY_VERSION=${v}`], programs: ["ruby", "irb", "gem", "bundle"] },
  php: {
    size: "527MB", small: "101MB", version: "8.3.1", versions: { 7: "7.4.33", 7.4: "7.4.33", 8: "8.3.1", "8.0": "8.0.30", 8.1: "8.1.27", 8.2: "8.2.14", 8.3: "8.3.1" }, cmd: ["php", "-a"], env: (v) => [`PHP_VERSION=${v}`, "PHP_INI_DIR=/usr/local/etc/php"], programs: ["php"],
    variant: (_, tag) => (tag.includes("apache") ? { cmd: ["apache2-foreground"], ports: [80], programs: ["php", "apache2-foreground"] } : {}),
  },
  openjdk: { size: "470MB", small: "327MB", version: "21.0.1", versions: { 8: "8.0.342", 11: "11.0.16", 17: "17.0.2", 21: "21.0.1" }, cmd: ["jshell"], env: (v) => [`JAVA_HOME=/usr/local/openjdk-${v.split(".")[0]}`, "LANG=C.UTF-8", `JAVA_VERSION=${v}`], programs: ["java", "javac", "jshell"] },
  "eclipse-temurin": { os: "ubuntu", size: "456MB", small: "353MB", version: "21.0.1", versions: { 8: "8.0.392", 11: "11.0.21", 17: "17.0.9", 21: "21.0.1" }, cmd: ["jshell"], env: (v) => ["JAVA_HOME=/opt/java/openjdk", `JAVA_VERSION=${v}`], programs: ["java", "javac", "jshell"] },
  gcc: { size: "1.38GB", version: "13.2.0", versions: { 12: "12.3.0", 13: "13.2.0" }, cmd: ["bash"], env: (v) => [`GCC_VERSION=${v}`], programs: ["gcc", "g++"] },
  perl: { size: "890MB", small: "122MB", version: "5.38.2", versions: { 5: "5.38.2" }, cmd: ["perl", "-de0"], workdir: "/usr/src/app", env: (v) => [`PERL_VERSION=${v}`], programs: ["perl"] },
  ubuntu: { os: "ubuntu", size: "77.9MB", version: "22.04", cmd: ["/bin/bash"], programs: ["ps", "top", "free", "uptime", "pgrep", "pkill"] },
  debian: { size: "117MB", small: "74.8MB", version: "12", cmd: ["bash"] },
  alpine: { os: "alpine", size: "7.8MB", version: "3.19.0", cmd: ["/bin/sh"] },
  "polinux/stress": { os: "alpine", size: "9.74MB", version: "1.0.4", cmd: ["stress"], programs: ["stress"] },
  busybox: { os: "alpine", size: "4.26MB", version: "1.36.1", cmd: ["sh"] },
};

/** Other official images: the ones that open a shell, and the servers. */
const WITH_SHELL = ["centos", "fedora", "amazonlinux", "rockylinux", "bash"];
const SERVERS: Record<string, [command: string, port: number]> = {
  memcached: ["memcached", 11211], traefik: ["traefik", 80],
  haproxy: ["haproxy", 80], ghost: ["ghost", 2368], nextcloud: ["apache2-foreground", 80],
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
  // Of the images it only knows by name, it does not know the newest version either.
  const known = Object.hasOwn(CATALOG, officialName(repository));
  // nginx:1.161, as in the documentation of Kubernetes: nobody gets that far in one major version.
  const [minor, last] = [tag, entry.version].map((v) => Number(v.match(/^v?\d+\.(\d+)/)?.[1] ?? 0));
  return fits && !(known && (major > newest + 4 || (major === newest && minor > last + 60)));
};

/** What `docker search` says about each image. */
const ABOUT: Record<string, [about: string, stars: number]> = {
  "hello-world": ["Hello World! (an example of minimal Dockerization)", 2300], nginx: ["Official build of Nginx.", 20300], httpd: ["The Apache HTTP Server Project", 4800],
  postgres: ["The PostgreSQL object-relational database system provides reliability and data integrity.", 13900], mysql: ["MySQL is a widely used, open-source relational database management system (RDBMS).", 15500],
  mariadb: ["MariaDB Server is a high performing open source relational database, forked from MySQL.", 5900], redis: ["Redis is the world's fastest data platform for caching, vector search, and NoSQL databases.", 13000],
  node: ["Node.js is a JavaScript-based platform for server-side and networking applications.", 13700], python: ["Python is an interpreted, interactive, object-oriented, open-source programming language.", 9900],
  ubuntu: ["Ubuntu is a Debian-based Linux operating system based on free software.", 17300], debian: ["Debian is a Linux distribution that's composed entirely of free and open-source software.", 5100],
  adminer: ["Database management in a single PHP file.", 750],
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
  const base = entryFor(name);
  if (!base) return undefined;
  const os = tag.includes("alpine") ? "alpine" : base.os ?? "debian";
  const wanted = tag.replace(/-?(alpine|slim|bookworm|bullseye|buster|jammy|focal|management|cli|apache|fpm|jdk|jre).*$/, "");
  // "2.4" is the newest 2.4.x there is.
  const known = Object.entries(base.versions ?? {}).find(([major]) => wanted === major)?.[1] ?? [base.version, ...Object.values(base.versions ?? {})].find((v) => v.startsWith(`${wanted}.`));
  const version = known ?? (/^\d+(\.\d+)+$/.test(wanted) ? wanted : base.version);
  const entry: Entry = { ...base, ...base.variant?.(version, tag) };
  return {
    name,
    os,
    release: releaseOf(os, name, tag),
    size: /alpine|slim/.test(tag) && entry.small ? entry.small : entry.size,
    version,
    config: {
      entrypoint: entry.entrypoint ?? [],
      cmd: entry.cmd,
      env: [`PATH=${PATH}`, ...(entry.env?.(version) ?? [])],
      workdir: entry.workdir ?? "",
      user: "",
      ports: [...(entry.port ? [entry.port] : []), ...(entry.ports ?? [])],
      volumes: [...(entry.volumes ?? [])],
      ...(entry.stopSignal && { stopSignal: entry.stopSignal }),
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

/** A release of a system: what its files say it is. */
export interface Release {
  /** "22.04", "12", "3.19" */
  version: string;
  /** With its last update: "22.04.3", "12.4", "3.19.0". */
  full: string;
  /** "jammy", "bookworm" */
  codename?: string;
  /** "Jammy Jellyfish" */
  title?: string;
  /** What Ubuntu writes in /etc/debian_version. */
  debian?: string;
}

/** The first of each is what a tag that says nothing gets. */
const RELEASES: Record<Os, Release[]> = {
  debian: [["12", "12.4", "bookworm"], ["9", "9.13", "stretch"], ["10", "10.13", "buster"], ["11", "11.8", "bullseye"], ["13", "13.0", "trixie"]].map(([version, full, codename]) => ({ version, full, codename })),
  ubuntu: [["22.04", "22.04.3", "Jammy Jellyfish", "bookworm"], ["16.04", "16.04.7", "Xenial Xerus", "stretch"], ["18.04", "18.04.6", "Bionic Beaver", "buster"], ["20.04", "20.04.6", "Focal Fossa", "bullseye"], ["24.04", "24.04.1", "Noble Numbat", "trixie"]].map(
    ([version, full, title, debian]) => ({ version, full, title, codename: title.split(" ")[0].toLowerCase(), debian })
  ),
  alpine: ["3.19.0", "3.14.10", "3.15.11", "3.16.9", "3.17.7", "3.18.6", "3.20.3", "3.21.0"].map((full) => ({ version: full.replace(/\.\d+$/, ""), full })),
};

/** The release an image is built on, from its tag: ubuntu:20.04, debian:bullseye, node:18-alpine3.18. */
const releaseOf = (os: Os, name: string, tag: string): Release => {
  const all = RELEASES[os];
  const number = (name === os ? tag : tag.match(/alpine(.*)/)?.[1] ?? "").match(/^\d+(\.\d+)*/)?.[0];
  if (number === undefined) return all.find((r) => r.codename && tag.includes(r.codename)) ?? all[0];
  const found = all.find((r) => r.full === number || r.version === number) ?? all.find((r) => r.version.startsWith(`${number}.`));
  if (found) return found;
  const version = os === "debian" ? number.split(".")[0] : number.split(".").slice(0, 2).join(".");
  return { ...all.find((r) => r.version === version), version, full: number.includes(".") ? number : `${number}.0` };
};

/** Systems the playground knows by name. They have the programs of Debian, but say who they are. */
export const OTHER_SYSTEMS: Record<string, string> = Object.fromEntries(
  [["centos", "CentOS Linux", "8"], ["fedora", "Fedora Linux", "39"], ["rockylinux", "Rocky Linux", "9.3"], ["amazonlinux", "Amazon Linux", "2023"]].map(([name, title, version]) => [name, `NAME="${title}"\nVERSION="${version}"\nID="${name.replace("linux", "")}"\nVERSION_ID="${version}"\nPRETTY_NAME="${title} ${version}"\n`])
);

/** /etc/os-release */
export const osRelease = (os: Os, { version, full, codename, title }: Release): string => {
  if (os === "alpine") return `NAME="Alpine Linux"\nID=alpine\nVERSION_ID=${full}\nPRETTY_NAME="Alpine Linux v${version}"\nHOME_URL="https://alpinelinux.org/"\nBUG_REPORT_URL="https://gitlab.alpinelinux.org/alpine/aports/-/issues"\n`;
  const named = codename ? `VERSION_CODENAME=${codename}\n` : "";
  if (os === "ubuntu") return `PRETTY_NAME="Ubuntu ${full} LTS"\nNAME="Ubuntu"\nVERSION_ID="${version}"\nVERSION="${full} LTS${title ? ` (${title})` : ""}"\n${named}ID=ubuntu\nID_LIKE=debian\nHOME_URL="https://www.ubuntu.com/"\n${named && `UBUNTU_CODENAME=${codename}\n`}`;
  const words = `${version}${codename ? ` (${codename})` : ""}`;
  return `PRETTY_NAME="Debian GNU/Linux ${words}"\nNAME="Debian GNU/Linux"\nVERSION_ID="${version}"\nVERSION="${words}"\n${named}ID=debian\nHOME_URL="https://www.debian.org/"\n`;
};
