/** What the nginx package leaves in /etc and /var. "-> x" is a link; a "/" at the end, a directory. */

const NGINX_CONF = `user www-data;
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
`;

const DEFAULT_SITE = `# Default server configuration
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
`;

const WELCOME = `<!DOCTYPE html>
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
`;

export const NGINX_FILES: Record<string, string> = {
  "/etc/nginx/nginx.conf": NGINX_CONF,
  "/etc/nginx/mime.types": "types {\n    text/html                             html htm shtml;\n    text/css                              css;\n    application/javascript                js;\n    application/json                      json;\n    image/png                             png;\n    image/svg+xml                         svg svgz;\n    text/plain                            txt;\n}\n",
  "/etc/nginx/conf.d/": "",
  "/etc/nginx/modules-enabled/": "",
  "/etc/nginx/sites-available/default": DEFAULT_SITE,
  "/etc/nginx/sites-enabled/default": "-> /etc/nginx/sites-available/default",
  "/etc/systemd/system/multi-user.target.wants/nginx.service": "-> /usr/lib/systemd/system/nginx.service",
  "/var/www/html/index.nginx-debian.html": WELCOME,
  "/var/log/nginx/access.log": "",
  "/var/log/nginx/error.log": "",
};
