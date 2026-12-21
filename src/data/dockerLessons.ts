import { Lesson } from "@/types/types";

/**
 * Docker lessons. They build on each other, starting from an empty daemon:
 * lesson 3 creates my-nginx, which lessons 4–6 use; lesson 11 cleans up.
 * src/lib/dockerLessons.test.ts runs all of them in order, so every step
 * must work in the simulator.
 */
export const dockerLessons: Lesson[] = [
  {
    id: "1",
    title: "Docker Basics",
    description: "Check that Docker is there and see what it can do",
    commands: ["docker --version", "docker info", "docker --help"],
    commandExplanations: [
      "Prints the version of the Docker client",
      "Shows how the daemon is set up and what it holds: containers, images, storage",
      "Lists every Docker command, grouped by what it manages",
    ],
    expectedOutputs: [
      "One line such as 'Docker version 24.0.7, build afdd53b'",
      "Client and Server sections, with 0 containers and 0 images on a fresh install",
      "Common Commands, Management Commands and the rest",
    ],
  },
  {
    id: "2",
    title: "Working with Images",
    description: "Download images and list the ones you have",
    commands: ["docker images", "docker pull nginx", "docker pull node:16-alpine", "docker images"],
    commandExplanations: [
      "Lists the images stored on this machine",
      "Downloads the latest nginx image from Docker Hub (no tag means :latest)",
      "Downloads a specific tag: Node.js 16 on Alpine Linux, a very small base",
      "Lists images again, now with the two you pulled",
    ],
    expectedOutputs: [
      "Only the column headers: a fresh install has no images",
      "One 'Pull complete' line per layer, then 'Status: Downloaded newer image for nginx:latest'",
      "The same, for node:16-alpine",
      "nginx latest and node 16-alpine, with their IDs and sizes",
    ],
  },
  {
    id: "3",
    title: "Running Containers",
    description: "Create and run your first containers",
    commands: ["docker run hello-world", "docker run -d --name my-nginx -p 8080:80 nginx", "docker ps"],
    commandExplanations: [
      "Runs a tiny test image. Docker pulls it first because it is not on your machine yet",
      "Starts nginx in the background (-d), names it my-nginx and maps port 8080 on your machine to port 80 inside",
      "Lists running containers",
    ],
    expectedOutputs: [
      "'Unable to find image… locally', the pull, then 'Hello from Docker!'",
      "The new container's 64-character ID",
      "my-nginx, Up, with 0.0.0.0:8080->80/tcp. hello-world is not there: it already exited",
    ],
  },
  {
    id: "4",
    title: "Container Management",
    description: "Stop, start and list containers",
    commands: ["docker ps", "docker stop my-nginx", "docker ps -a", "docker start my-nginx", "docker ps"],
    commandExplanations: [
      "Lists running containers (my-nginx from the last lesson)",
      "Stops my-nginx. Its files and settings stay",
      "Lists all containers, stopped ones too (-a)",
      "Starts my-nginx again with the same settings",
      "Lists running containers to confirm it is back",
    ],
    expectedOutputs: [
      "my-nginx with status Up",
      "my-nginx: Docker repeats the name it stopped",
      "my-nginx 'Exited (0)', plus the hello-world container from before",
      "my-nginx",
      "my-nginx Up again",
    ],
  },
  {
    id: "5",
    title: "Container Logs and Inspection",
    description: "See what a container prints and how it is configured",
    commands: ["docker logs my-nginx", "docker inspect my-nginx", "docker stats --no-stream"],
    commandExplanations: [
      "Shows what the container wrote to its output",
      "Shows everything Docker knows about the container, as JSON",
      "Shows CPU, memory and network use once (--no-stream). Without it the table refreshes until Ctrl+C",
    ],
    expectedOutputs: [
      "nginx startup messages",
      "JSON with State, Config, Mounts and NetworkSettings (its IP address and ports)",
      "One row per running container",
    ],
  },
  {
    id: "6",
    title: "Interactive Containers",
    description: "Open a shell inside a container",
    commands: [
      "docker run -it ubuntu bash",
      "cat /etc/os-release",
      "exit",
      "docker exec -it my-nginx bash",
      "ls /usr/share/nginx/html",
      "exit",
    ],
    commandExplanations: [
      "Starts an Ubuntu container and attaches your terminal to its bash (-i keeps input open, -t gives it a terminal)",
      "You are inside the container now: this file says which Linux it runs",
      "Leaves the shell. The container stops, because bash was its main process",
      "Opens a second shell inside the already-running my-nginx container",
      "Lists the pages nginx serves",
      "Leaves the shell. my-nginx keeps running: exec only added a process",
    ],
    expectedOutputs: [
      "A new prompt like root@3f2a1b4c5d6e:/#",
      "PRETTY_NAME=\"Ubuntu 22.04.3 LTS\"",
      "Back to the user@docker-playground prompt",
      "root@<container id>:/#",
      "50x.html  index.html",
      "Back on the host; docker ps still shows my-nginx",
    ],
  },
  {
    id: "7",
    title: "Building Custom Images",
    description: "Turn the app in this folder into an image",
    commands: ["cat Dockerfile", "docker build -t my-app .", "docker images", "docker run -d --name app1 -p 3000:3000 my-app"],
    commandExplanations: [
      "Shows the recipe: start from node:16-alpine, copy the app, install, run it",
      "Builds an image from the Dockerfile in this folder (.) and names it my-app",
      "Lists images: my-app is new",
      "Runs your image in the background and publishes its port 3000",
    ],
    expectedOutputs: [
      "FROM node:16-alpine, WORKDIR, COPY, RUN npm install, CMD",
      "One line per Dockerfile step, then 'naming to docker.io/library/my-app'",
      "my-app latest, created seconds ago",
      "The container ID",
    ],
  },
  {
    id: "8",
    title: "Data Management",
    description: "Keep data in a volume that outlives containers",
    commands: [
      "docker volume create my_volume",
      "docker volume ls",
      "docker run -v my_volume:/data alpine ls /data",
      "docker volume inspect my_volume",
    ],
    commandExplanations: [
      "Creates a named volume: storage that Docker manages",
      "Lists volumes",
      "Runs an Alpine container with the volume mounted at /data and lists it",
      "Shows where the volume lives on the host",
    ],
    expectedOutputs: [
      "my_volume",
      "local  my_volume",
      "Nothing: the volume is empty. The container exits when ls finishes",
      "JSON with the Mountpoint, /var/lib/docker/volumes/my_volume/_data",
    ],
  },
  {
    id: "9",
    title: "Networking",
    description: "Put containers on a network of their own",
    commands: [
      "docker network ls",
      "docker network create my-network",
      "docker run -d --network my-network --name web nginx",
      "docker network inspect my-network",
    ],
    commandExplanations: [
      "Lists networks: Docker always has bridge, host and none",
      "Creates a bridge network. Containers on it can reach each other by name",
      "Runs nginx in the background on that network",
      "Shows the network, its subnet and the containers on it",
    ],
    expectedOutputs: [
      "bridge, host and none",
      "The new network's ID",
      "The container ID",
      "JSON with Subnet 172.18.0.0/16 and web under Containers",
    ],
  },
  {
    id: "10",
    title: "Multi-container Applications",
    description: "Run an app and its database side by side",
    commands: [
      "docker run -d --name db -e POSTGRES_PASSWORD=secret postgres",
      "docker run -d --name app --link db:database node:16-alpine",
      "docker ps",
      "docker logs app",
    ],
    commandExplanations: [
      "Runs PostgreSQL. -e sets an environment variable: postgres refuses to start without a password",
      "Runs a Node.js container that can reach db under the name 'database' (--link is the old way; lesson 9's networks are the modern one)",
      "Lists running containers",
      "Shows the app's output",
    ],
    expectedOutputs: [
      "The container ID (postgres is pulled first)",
      "The container ID",
      "db and app, both Up",
      "'Connecting to postgres at database:5432…' then 'Connected to database'",
    ],
  },
  {
    id: "11",
    title: "Cleanup and Maintenance",
    description: "Remove everything you created",
    commands: ["docker stop $(docker ps -q)", "docker rm $(docker ps -aq)", "docker rmi $(docker images -q)", "docker system prune -f"],
    commandExplanations: [
      "Stops every running container. $(docker ps -q) is replaced by their IDs",
      "Removes every container (-a includes stopped ones)",
      "Removes every image",
      "Removes whatever is left unused: networks, dangling images, build cache. -f skips the 'Are you sure?' question",
    ],
    expectedOutputs: [
      "The ID of each container it stopped",
      "The ID of each container it removed",
      "'Untagged:' and 'Deleted:' lines for each image",
      "Deleted Networks: my-network, then the space reclaimed",
    ],
  },
  {
    id: "12",
    title: "Advanced Operations",
    description: "Make images from containers, rename them and move them as files",
    commands: [
      "docker run -d --name base nginx",
      "docker commit base my-custom-nginx",
      "docker tag my-custom-nginx my-registry/nginx:v1",
      "docker save -o nginx.tar my-custom-nginx",
      "docker rmi my-custom-nginx",
      "docker load -i nginx.tar",
    ],
    commandExplanations: [
      "Starts an nginx container to work from",
      "Saves the container's current state as a new image",
      "Gives the image a second name, the form you would push to a registry",
      "Writes the image to a tar file you could copy to another machine",
      "Removes the name my-custom-nginx. The image stays: my-registry/nginx:v1 still points to it",
      "Loads the image back from the tar file",
    ],
    expectedOutputs: [
      "The container ID (nginx is pulled again if lesson 11 removed it)",
      "sha256: and the new image's ID",
      "Nothing: no news is good news",
      "Nothing. ls now shows nginx.tar",
      "Untagged: my-custom-nginx:latest",
      "Loaded image: my-custom-nginx:latest",
    ],
  },
];
