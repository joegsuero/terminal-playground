/** The computer Docker runs on: a small Linux with a sample app in ~/app. */
import { createInitialData, FileSystemData, HOME, newDirectory, newFile, VirtualFileSystem } from "./vfs";

export const DOCKER_HOSTNAME = "docker-playground";
export const APP_DIR = `${HOME}/app`;

const DOCKERFILE = `FROM node:16-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
EXPOSE 3000
CMD ["npm", "start"]
`;

const PACKAGE = `{
  "name": "app",
  "version": "1.0.0",
  "scripts": {
    "start": "node server.js"
  }
}
`;

const SERVER = `const http = require("http");

const server = http.createServer((req, res) => {
  res.end("Hello from my-app!\\n");
});

server.listen(3000);
console.log("Server listening on port 3000");
`;

export const createDockerHost = (): VirtualFileSystem => {
  const data: FileSystemData = createInitialData();
  data[HOME] = [newDirectory("app")];
  for (const dir of ["Documents", "Downloads", "projects"]) delete data[`${HOME}/${dir}`];
  data[APP_DIR] = [newFile("Dockerfile", DOCKERFILE), newFile("package.json", PACKAGE), newFile("server.js", SERVER)];
  data["/etc"] = data["/etc"].map((f) => (f.name === "hostname" ? newFile("hostname", `${DOCKER_HOSTNAME}\n`, "root") : f));
  return new VirtualFileSystem(data);
};
