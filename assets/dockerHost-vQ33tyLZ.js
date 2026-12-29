import{H as t,c as o,a as n,n as r,V as a}from"./ansi-CljuwjdE.js";import"./process-Dtt6fTup.js";const p="docker-playground",c=`${t}/app`,i=`FROM node:16-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
EXPOSE 3000
CMD ["npm", "start"]
`,l=`{
  "name": "app",
  "version": "1.0.0",
  "scripts": {
    "start": "node server.js"
  }
}
`,D=`const http = require("http");

const server = http.createServer((req, res) => {
  res.end("Hello from my-app!\\n");
});

server.listen(3000);
console.log("Server listening on port 3000");
`,d=()=>{const e=o(p);e[t]=[n("app")];for(const s of["Documents","Downloads","projects"])delete e[`${t}/${s}`];return e[c]=[r("Dockerfile",i),r("package.json",l),r("server.js",D)],new a(e)};export{c as APP_DIR,p as DOCKER_HOSTNAME,d as createDockerHost};
