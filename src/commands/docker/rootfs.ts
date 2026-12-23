/** The files of an image from the catalog. */
import { BINARY, FileSystemItem, newDirectory, newFile, newLink, VirtualFileSystem } from "@/lib/vfs";
import { HTTPD_CONF } from "./apache";
import { CADDY_INDEX, CADDYFILE } from "./caddy";
import { ImageSpec, Os, osRelease, OTHER_SYSTEMS } from "./catalog";
import { executable, systemPrograms } from "./packages";
import { WP_CONFIG } from "./webApps";

/** When every image here was built: what tells its files from the ones a container changed. */
const BUILT = new Date("2024-01-10T09:00:00.000Z");

const DIRECTORIES = ["bin", "boot", "dev", "etc", "home", "lib", "media", "mnt", "opt", "proc", "root", "run", "sbin", "srv", "sys", "tmp", "usr", "var"];
const INSIDE = ["usr/bin", "usr/lib", "usr/local", "usr/local/bin", "usr/sbin", "usr/share", "var/cache", "var/lib", "var/log", "var/tmp"];

const users = (os: Os, extra: string[] = []) =>
  [`root:x:0:0:root:/root:${os === "alpine" ? "/bin/ash" : "/bin/bash"}`, "daemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin", "www-data:x:33:33:www-data:/var/www:/usr/sbin/nologin", "nobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin", ...extra].join("\n") + "\n";
const groups = (extra: string[] = []) => ["root:x:0:", "daemon:x:1:", "sudo:x:27:", "www-data:x:33:", "nogroup:x:65534:", ...extra].join("\n") + "\n";

const NGINX_INDEX = `<!DOCTYPE html>
<html>
<head>
<title>Welcome to nginx!</title>
</head>
<body>
<h1>Welcome to nginx!</h1>
<p>If you see this page, the nginx web server is successfully installed and
working. Further configuration is required.</p>
</body>
</html>
`;

const NGINX_50X = `<!DOCTYPE html>
<html>
<head><title>Error</title></head>
<body><h1>An error occurred.</h1></body>
</html>
`;

const NGINX_CONF = `user  nginx;
worker_processes  auto;

error_log  /var/log/nginx/error.log notice;
pid        /var/run/nginx.pid;

events {
    worker_connections  1024;
}

http {
    include       /etc/nginx/mime.types;
    include /etc/nginx/conf.d/*.conf;
}
`;

const NGINX_DEFAULT = `server {
    listen       80;
    server_name  localhost;

    location / {
        root   /usr/share/nginx/html;
        index  index.html index.htm;
    }

    error_page   500 502 503 504  /50x.html;
}
`;

/** Users the program of an image runs as. */
const OWN_USER: Record<string, [name: string, id: number, home: string]> = {
  nginx: ["nginx", 101, "/nonexistent"],
  postgres: ["postgres", 999, "/var/lib/postgresql"],
  mysql: ["mysql", 999, "/var/lib/mysql"],
  mariadb: ["mysql", 999, "/var/lib/mysql"],
  redis: ["redis", 999, "/data"],
  node: ["node", 1000, "/home/node"],
  mongo: ["mongodb", 999, "/data/db"],
  rabbitmq: ["rabbitmq", 999, "/var/lib/rabbitmq"],
};

const REGISTRY_CONFIG = `version: 0.1
log:
  fields:
    service: registry
storage:
  cache:
    blobdescriptor: inmemory
  filesystem:
    rootdirectory: /var/lib/registry
http:
  addr: :5000
  headers:
    X-Content-Type-Options: [nosniff]
health:
  storagedriver:
    enabled: true
    interval: 10s
    threshold: 3
`;

/** What an image has besides its system and its programs. */
const FILES: Record<string, (spec: ImageSpec) => Record<string, string>> = {
  nginx: () => ({
    "/usr/share/nginx/html/index.html": NGINX_INDEX,
    "/usr/share/nginx/html/50x.html": NGINX_50X,
    "/etc/nginx/nginx.conf": NGINX_CONF,
    "/etc/nginx/mime.types": "types {\n    text/html  html htm;\n    text/css   css;\n}\n",
    "/etc/nginx/conf.d/default.conf": NGINX_DEFAULT,
    "/var/log/nginx/access.log": "",
    "/var/log/nginx/error.log": "",
  }),
  httpd: () => ({ "/usr/local/apache2/htdocs/index.html": "<html><body><h1>It works!</h1></body></html>\n", "/usr/local/apache2/conf/httpd.conf": HTTPD_CONF, "/usr/local/apache2/logs/": "" }),
  caddy: () => ({ "/etc/caddy/Caddyfile": CADDYFILE, "/usr/share/caddy/index.html": CADDY_INDEX, "/config/caddy/": "", "/data/caddy/": "" }),
  mongo: () => ({ "/data/db/": "", "/data/configdb/": "", "/docker-entrypoint-initdb.d/": "" }),
  rabbitmq: ({ config }) => ({ "/var/lib/rabbitmq/": "", "/etc/rabbitmq/enabled_plugins": `[${config.ports.includes(15672) ? "rabbitmq_management," : ""}rabbitmq_prometheus].\n`, "/etc/rabbitmq/conf.d/10-defaults.conf": "loopback_users.guest = false\nlog.console = true\n" }),
  registry: () => ({ "/etc/docker/registry/config.yml": REGISTRY_CONFIG, "/var/lib/registry/": "" }),
  adminer: () => ({ "/var/www/html/adminer.php": "<?php\n// Adminer\n", "/var/www/html/index.php": "<?php\n// Adminer\n" }),
  wordpress: () => ({ "/var/www/html/": "", "/usr/src/wordpress/wp-config-docker.php": WP_CONFIG }),
  postgres: () => ({ "/var/lib/postgresql/data/": "" }),
  mysql: () => ({ "/var/lib/mysql/": "" }),
  mariadb: () => ({ "/var/lib/mysql/": "" }),
  redis: () => ({ "/data/": "" }),
  node: () => ({ "/home/node/": "" }),
};

/** Build the files of an image. The result can be changed freely: it is a new copy. */
export const buildRootfs = (spec: ImageSpec, fs: VirtualFileSystem): VirtualFileSystem => {
  const put = (path: string, item: FileSystemItem) => fs.put(path, { ...item, modified: BUILT });
  const file = (path: string, content: string) => {
    // put makes the directories that are missing; they belong to root as well.
    const parts = path.split("/").slice(1, -1);
    parts.forEach((_, i) => {
      const dir = `/${parts.slice(0, i + 1).join("/")}`;
      if (!fs.isDir(dir)) put(dir, newDirectory("", "drwxr-xr-x", "root"));
    });
    if (!path.endsWith("/")) put(path, newFile("", content, "root"));
  };

  if (spec.name === "hello-world") {
    put("/hello", executable());
    return fs;
  }

  const alpine = spec.os === "alpine";
  for (const d of [...DIRECTORIES.filter((x) => (alpine ? x !== "boot" : !["bin", "sbin", "lib"].includes(x))), ...INSIDE]) {
    put(`/${d}`, newDirectory("", d === "tmp" || d === "var/tmp" ? "drwxrwxrwt" : d === "root" ? "drwx------" : "drwxr-xr-x", "root"));
  }
  // In Debian these are the ones in /usr.
  if (!alpine) for (const d of ["bin", "sbin", "lib"]) put(`/${d}`, newLink("", `usr/${d}`, "root"));
  const own = OWN_USER[spec.name];
  // BusyBox is not a distribution.
  const other = OTHER_SYSTEMS[spec.name];
  if (other) file("/etc/os-release", other);
  else if (spec.name !== "busybox") {
    file("/etc/os-release", osRelease(spec.os, spec.release));
    if (alpine) file("/etc/alpine-release", `${spec.release.full}\n`);
    else file("/etc/debian_version", `${spec.os === "ubuntu" ? `${spec.release.debian ?? "bookworm"}/sid` : spec.release.full}\n`);
  }
  file("/etc/passwd", users(spec.os, own && [`${own[0]}:x:${own[1]}:${own[1]}::${own[2]}:/bin/sh`]));
  file("/etc/group", groups(own && [`${own[0]}:x:${own[1]}:`]));

  // The image of BusyBox alone has nothing to install more with.
  for (const [path, target] of systemPrograms(spec.os)) if (spec.name !== "busybox" || path !== "/sbin/apk") put(path, target ? newLink("", target, "root") : executable());
  if (spec.name === "bash") put("/bin/bash", executable());
  const system = ["curl", "nginx", "postgres", "psql", "pg_isready", "pg_dump", "mysqldump", "mysqladmin", "mysql", "mariadb", "mariadb-dump", "mariadb-admin", "mongod", "mongosh", "mongo", "caddy", "ps", "top", "free", "uptime", "pgrep", "pkill"];
  for (const p of spec.programs) put(`${system.includes(p) ? "/usr/bin" : "/usr/local/bin"}/${p}`, executable(spec.generic ? `${BINARY}service` : BINARY));
  const [entrypoint] = spec.config.entrypoint;
  if (entrypoint) put(entrypoint.startsWith("/") ? entrypoint : `/usr/local/bin/${entrypoint}`, executable());

  for (const [path, content] of Object.entries(FILES[spec.name]?.(spec) ?? {})) file(path, content);
  if (own && fs.isDir(own[2])) fs.chown(own[2], own[0], own[0]);
  return fs;
};
