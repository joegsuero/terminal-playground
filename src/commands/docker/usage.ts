/**
 * The help texts of the docker command, as the real one prints them. They are
 * also where a command's options are read from: `optionsOf` says which ones take
 * a value, and Tab offers them.
 */
import { COMPOSE_USAGE } from "./composeUsage";
import type { OptionSpec } from "./util";

export interface Usage {
  /** How it is written. */
  usage: string;
  about: string;
  /** Other ways to write it. */
  aliases?: string;
  options?: string;
  /** Real options this playground does nothing with: using one is an error that says so. */
  missing?: string[];
}

/** Options of `docker run` and `docker create`. */
const CREATE = `      --add-host list                    Add a custom host-to-IP mapping (host:ip)
  -a, --attach list                      Attach to STDIN, STDOUT or STDERR
      --cap-add list                     Add Linux capabilities
      --cap-drop list                    Drop Linux capabilities
      --cidfile string                   Write the container ID to the file
  -c, --cpu-shares int                   CPU shares (relative weight)
      --cpus decimal                     Number of CPUs
      --cpuset-cpus string               CPUs in which to allow execution (0-3, 0,1)
      --device list                      Add a host device to the container
      --dns list                         Set custom DNS servers
      --dns-search list                  Set custom DNS search domains
      --entrypoint string                Overwrite the default ENTRYPOINT of the image
  -e, --env list                         Set environment variables
      --env-file list                    Read in a file of environment variables
      --expose list                      Expose a port or a range of ports
      --gpus gpu-request                 GPU devices to add to the container ('all' to pass all GPUs)
      --group-add list                   Add additional groups to join
      --health-cmd string                Command to run to check health
      --health-interval duration         Time between running the check (ms|s|m|h) (default 0s)
      --health-retries int               Consecutive failures needed to report unhealthy
      --health-start-interval duration   Time between running the check during the start period (ms|s|m|h) (default 0s)
      --health-start-period duration     Start period for the container to initialize before starting health-retries countdown (ms|s|m|h) (default 0s)
      --health-timeout duration          Maximum time to allow one check to run (ms|s|m|h) (default 0s)
      --help                             Print usage
  -h, --hostname string                  Container host name
      --init                             Run an init inside the container that forwards signals and reaps processes
  -i, --interactive                      Keep STDIN open even if not attached
      --ip string                        IPv4 address (e.g., 172.30.100.104)
      --ipc string                       IPC mode to use
  -l, --label list                       Set meta data on a container
      --label-file list                  Read in a line delimited file of labels
      --link list                        Add link to another container
      --log-driver string                Logging driver for the container
      --log-opt list                     Log driver options
      --mac-address string               Container MAC address (e.g., 92:d0:c6:0a:29:33)
  -m, --memory bytes                     Memory limit
      --memory-reservation bytes         Memory soft limit
      --memory-swap bytes                Swap limit equal to memory plus swap: '-1' to enable unlimited swap
      --mount mount                      Attach a filesystem mount to the container
      --name string                      Assign a name to the container
      --network network                  Connect a container to a network
      --network-alias list               Add network-scoped alias for the container
      --no-healthcheck                   Disable any container-specified HEALTHCHECK
      --pids-limit int                   Tune container pids limit (set -1 for unlimited)
      --platform string                  Set platform if server is multi-platform capable
      --privileged                       Give extended privileges to this container
  -p, --publish list                     Publish a container's port(s) to the host
  -P, --publish-all                      Publish all exposed ports to random ports
      --pull string                      Pull image before running ("always", "missing", "never") (default "missing")
  -q, --quiet                            Suppress the pull output
      --read-only                        Mount the container's root filesystem as read only
      --restart string                   Restart policy to apply when a container exits (default "no")
      --rm                               Automatically remove the container and its associated anonymous volumes when it exits
      --security-opt list                Security Options
      --shm-size bytes                   Size of /dev/shm
      --stop-signal string               Signal to stop the container
      --stop-timeout int                 Timeout (in seconds) to stop a container
      --sysctl map                       Sysctl options (default map[])
      --tmpfs list                       Mount a tmpfs directory
  -t, --tty                              Allocate a pseudo-TTY
      --ulimit ulimit                    Ulimit options (default [])
  -u, --user string                      Username or UID (format: <name|uid>[:<group|gid>])
  -v, --volume list                      Bind mount a volume
      --volumes-from list                Mount volumes from the specified container(s)
  -w, --workdir string                   Working directory inside the container`;

/** Real ones that would change nothing you can see here, or need a real kernel. */
const CREATE_MISSING = (
  "annotation blkio-weight blkio-weight-device cgroup-parent cgroupns cpu-period cpu-quota cpu-rt-period cpu-rt-runtime cpuset-mems device-cgroup-rule device-read-bps device-read-iops device-write-bps device-write-iops " +
  "disable-content-trust dns-option domainname ip6 isolation kernel-memory link-local-ip memory-swappiness oom-kill-disable oom-score-adj pid runtime storage-opt userns uts volume-driver"
).split(" ").map((o) => `--${o}`);

const line = (usage: string, about: string, more: Partial<Usage> = {}): Usage => ({ usage: `docker ${usage}`, about, ...more });
const FORMAT = `      --format string   Format output using a custom template:
                        'table':            Print output in table format with column headers (default)
                        'table TEMPLATE':   Print output in table format using the given Go template
                        'json':             Print in JSON format
                        'TEMPLATE':         Print output using the given Go template.
                        Refer to https://docs.docker.com/go/formatting/ for more information about formatting output with templates`;
const INSPECT_FORMAT = `  -f, --format string   Format output using a custom template:
                        'json':             Print in JSON format
                        'TEMPLATE':         Print output using the given Go template.
                        Refer to https://docs.docker.com/go/formatting/ for more information about formatting output with templates`;
const PRUNE = (what: string, filters = "") => `      --filter filter   Provide filter values (e.g. "until=<timestamp>"${filters})
  -f, --force           Do not prompt for confirmation${what}`;

export const USAGE: Record<string, Usage> = {
  attach: line("attach [OPTIONS] CONTAINER", "Attach local standard input, output, and error streams to a running container", {
    aliases: "docker container attach, docker attach",
    options: `      --detach-keys string   Override the key sequence for detaching a container
      --no-stdin             Do not attach STDIN
      --sig-proxy            Proxy all received signals to the process (default true)`,
  }),
  build: line("buildx build [OPTIONS] PATH | URL | -", "Start a build", {
    aliases: "docker build, docker builder build, docker image build, docker buildx b",
    options: `      --add-host strings              Add a custom host-to-IP mapping (format: "host:ip")
      --build-arg stringArray         Set build-time variables
      --build-context stringArray     Additional build contexts (e.g., name=path)
      --builder string                Override the configured builder instance
      --cache-from stringArray        External cache sources (e.g., "user/app:cache", "type=local,src=path/to/dir")
      --cache-to stringArray          Cache export destinations (e.g., "user/app:cache", "type=local,dest=path/to/dir")
      --call string                   Set method for evaluating build ("check", "outline", "targets") (default "build")
      --check                         Shorthand for "--call=check" (default false)
  -D, --debug                         Enable debug logging
  -f, --file string                   Name of the Dockerfile (default: "PATH/Dockerfile")
      --iidfile string                Write the image ID to a file
      --label stringArray             Set metadata for an image
      --load                          Shorthand for "--output=type=docker"
      --network string                Set the networking mode for the "RUN" instructions during build (default "default")
      --no-cache                      Do not use cache when building the image
      --no-cache-filter stringArray   Do not cache specified stages
  -o, --output stringArray            Output destination (format: "type=local,dest=path")
      --platform stringArray          Set target platform for build
      --progress string               Set type of progress output ("auto", "plain", "tty", "rawjson"). Use plain to show container output (default "auto")
      --provenance string             Shorthand for "--attest=type=provenance"
      --pull                          Always attempt to pull all referenced images
      --push                          Shorthand for "--output=type=registry"
  -q, --quiet                         Suppress the build output and print image ID on success
      --rm                            Remove intermediate containers after a successful build (default true)
      --sbom string                   Shorthand for "--attest=type=sbom"
      --secret stringArray            Secret to expose to the build (format: "id=mysecret[,src=/local/secret]")
      --shm-size bytes                Shared memory size for build containers
      --ssh stringArray               SSH agent socket or keys to expose to the build (format: "default|<id>[=<socket>|<key>[,<key>]]")
  -t, --tag stringArray               Name and optionally a tag (format: "name:tag")
      --target string                 Set the target build stage to build
      --ulimit ulimit                 Ulimit options (default [])`,
    missing: ["--add-host", "--build-context", "--builder", "--cache-from", "--cache-to", "--sbom", "--ssh", "--shm-size", "--ulimit", "--allow", "--annotation", "--attest", "--cgroup-parent", "--metadata-file"],
  }),
  commit: line("commit [OPTIONS] CONTAINER [REPOSITORY[:TAG]]", "Create a new image from a container's changes", {
    aliases: "docker container commit, docker commit",
    options: `  -a, --author string    Author (e.g., "John Hannibal Smith <hannibal@a-team.com>")
  -c, --change list      Apply Dockerfile instruction to the created image
  -m, --message string   Commit message
  -p, --pause            Pause container during commit (default true)`,
  }),
  cp: line("cp [OPTIONS] CONTAINER:SRC_PATH DEST_PATH|-\n\tdocker cp [OPTIONS] SRC_PATH|- CONTAINER:DEST_PATH", "Copy files/folders between a container and the local filesystem\n\nUse '-' as the source to read a tar archive from stdin\nand extract it to a directory destination in a container.\nUse '-' as the destination to stream a tar archive of a\ncontainer source to stdout.", {
    aliases: "docker container cp, docker cp",
    options: `  -a, --archive       Archive mode (copy all uid/gid information)
  -L, --follow-link   Always follow symbol link in SRC_PATH
  -q, --quiet         Suppress progress output during copy. Progress output is automatically suppressed if no terminal is attached`,
  }),
  create: line("create [OPTIONS] IMAGE [COMMAND] [ARG...]", "Create a new container", { aliases: "docker container create, docker create", options: CREATE, missing: CREATE_MISSING }),
  diff: line("diff CONTAINER", "Inspect changes to files or directories on a container's filesystem", { aliases: "docker container diff, docker diff" }),
  events: line("events [OPTIONS]", "Get real time events from the server", {
    aliases: "docker system events, docker events",
    options: `  -f, --filter filter   Filter output based on conditions provided
      --format string   Format output using a custom template:
                        'json':             Print in JSON format
                        'TEMPLATE':         Print output using the given Go template.
                        Refer to https://docs.docker.com/go/formatting/ for more information about formatting output with templates
      --since string    Show all events created since timestamp
      --until string    Stream events until this timestamp`,
  }),
  exec: line("exec [OPTIONS] CONTAINER COMMAND [ARG...]", "Execute a command in a running container", {
    aliases: "docker container exec, docker exec",
    options: `  -d, --detach               Detached mode: run command in the background
      --detach-keys string   Override the key sequence for detaching a container
  -e, --env list             Set environment variables
      --env-file list        Read in a file of environment variables
  -i, --interactive          Keep STDIN open even if not attached
      --privileged           Give extended privileges to the command
  -t, --tty                  Allocate a pseudo-TTY
  -u, --user string          Username or UID (format: "<name|uid>[:<group|gid>]")
  -w, --workdir string       Working directory inside the container`,
  }),
  export: line("export [OPTIONS] CONTAINER", "Export a container's filesystem as a tar archive", { aliases: "docker container export, docker export", options: "  -o, --output string   Write to a file, instead of STDOUT" }),
  history: line("history [OPTIONS] IMAGE", "Show the history of an image", {
    aliases: "docker image history, docker history",
    options: `${FORMAT}
  -H, --human           Print sizes and dates in human readable format (default true)
      --no-trunc        Don't truncate output
  -q, --quiet           Only show image IDs`,
  }),
  images: line("images [OPTIONS] [REPOSITORY[:TAG]]", "List images", {
    aliases: "docker image ls, docker image list, docker images",
    options: `  -a, --all             Show all images (default hides intermediate images)
      --digests         Show digests
  -f, --filter filter   Filter output based on conditions provided
${FORMAT}
      --no-trunc        Don't truncate output
  -q, --quiet           Only show image IDs`,
    missing: ["--tree"],
  }),
  import: line("import [OPTIONS] file|URL|- [REPOSITORY[:TAG]]", "Import the contents from a tarball to create a filesystem image", {
    aliases: "docker image import, docker import",
    options: `  -c, --change list       Apply Dockerfile instruction to the created image
  -m, --message string    Set commit message for imported image
      --platform string   Set platform if server is multi-platform capable`,
  }),
  info: line("info [OPTIONS]", "Display system-wide information", { aliases: "docker system info, docker info", options: INSPECT_FORMAT }),
  inspect: line("inspect [OPTIONS] NAME|ID [NAME|ID...]", "Return low-level information on Docker objects", {
    options: `${INSPECT_FORMAT}
  -s, --size            Display total file sizes if the type is container
      --type string     Return JSON for specified type`,
  }),
  kill: line("kill [OPTIONS] CONTAINER [CONTAINER...]", "Kill one or more running containers", { aliases: "docker container kill, docker kill", options: "  -s, --signal string   Signal to send to the container" }),
  load: line("load [OPTIONS]", "Load an image from a tar archive or STDIN", {
    aliases: "docker image load, docker load",
    options: `  -i, --input string   Read from tar archive file, instead of STDIN
  -q, --quiet          Suppress the load output`,
  }),
  login: line("login [OPTIONS] [SERVER]", "Authenticate to a registry.\nDefaults to Docker Hub if no server is specified.", {
    options: `  -p, --password string   Password
      --password-stdin    Take the password from stdin
  -u, --username string   Username`,
  }),
  logout: line("logout [SERVER]", "Log out from a registry.\nIf no server is specified, the default is defined by the daemon."),
  logs: line("logs [OPTIONS] CONTAINER", "Fetch the logs of a container", {
    aliases: "docker container logs, docker logs",
    options: `      --details        Show extra details provided to logs
  -f, --follow         Follow log output
      --since string   Show logs since timestamp (e.g. "2013-01-02T13:23:37Z") or relative (e.g. "42m" for 42 minutes)
  -n, --tail string    Number of lines to show from the end of the logs (default "all")
  -t, --timestamps     Show timestamps
      --until string   Show logs before a timestamp (e.g. "2013-01-02T13:23:37Z") or relative (e.g. "42m" for 42 minutes)`,
  }),
  pause: line("pause CONTAINER [CONTAINER...]", "Pause all processes within one or more containers", { aliases: "docker container pause, docker pause" }),
  port: line("port CONTAINER [PRIVATE_PORT[/PROTO]]", "List port mappings or a specific mapping for the container", { aliases: "docker container port, docker port" }),
  ps: line("ps [OPTIONS]", "List containers", {
    aliases: "docker container ls, docker container list, docker container ps, docker ps",
    options: `  -a, --all             Show all containers (default shows just running)
  -f, --filter filter   Filter output based on conditions provided
${FORMAT}
  -n, --last int        Show n last created containers (includes all states) (default -1)
  -l, --latest          Show the latest created container (includes all states)
      --no-trunc        Don't truncate output
  -q, --quiet           Only display container IDs
  -s, --size            Display total file sizes`,
  }),
  pull: line("pull [OPTIONS] NAME[:TAG|@DIGEST]", "Download an image from a registry", {
    aliases: "docker image pull, docker pull",
    options: `  -a, --all-tags          Download all tagged images in the repository
      --platform string   Set platform if server is multi-platform capable
  -q, --quiet             Suppress verbose output`,
    missing: ["--disable-content-trust"],
  }),
  push: line("push [OPTIONS] NAME[:TAG]", "Upload an image to a registry", {
    aliases: "docker image push, docker push",
    options: `  -a, --all-tags          Push all tags of an image to the repository
      --platform string   Push a platform-specific manifest as a single-platform image to the registry
  -q, --quiet             Suppress verbose output`,
    missing: ["--disable-content-trust"],
  }),
  rename: line("rename CONTAINER NEW_NAME", "Rename a container", { aliases: "docker container rename, docker rename" }),
  restart: line("restart [OPTIONS] CONTAINER [CONTAINER...]", "Restart one or more containers", {
    aliases: "docker container restart, docker restart",
    options: `  -s, --signal string   Signal to send to the container
  -t, --time int        Seconds to wait before killing the container`,
  }),
  rm: line("rm [OPTIONS] CONTAINER [CONTAINER...]", "Remove one or more containers", {
    aliases: "docker container rm, docker container remove, docker rm",
    options: `  -f, --force     Force the removal of a running container (uses SIGKILL)
  -l, --link      Remove the specified link
  -v, --volumes   Remove anonymous volumes associated with the container`,
  }),
  rmi: line("rmi [OPTIONS] IMAGE [IMAGE...]", "Remove one or more images", {
    aliases: "docker image rm, docker image remove, docker rmi",
    options: `  -f, --force      Force removal of the image
      --no-prune   Do not delete untagged parents`,
  }),
  run: line("run [OPTIONS] IMAGE [COMMAND] [ARG...]", "Create and run a new container from an image", {
    aliases: "docker container run, docker run",
    options: CREATE.replace(/^( {6}--device list)/m, `  -d, --detach                           Run container in background and print container ID
      --detach-keys string               Override the key sequence for detaching a container
$1`).replace(/^( {6}--stop-signal)/m, `      --sig-proxy                        Proxy received signals to the process (default true)
$1`),
    missing: CREATE_MISSING,
  }),
  save: line("save [OPTIONS] IMAGE [IMAGE...]", "Save one or more images to a tar archive (streamed to STDOUT by default)", { aliases: "docker image save, docker save", options: "  -o, --output string   Write to a file, instead of STDOUT" }),
  search: line("search [OPTIONS] TERM", "Search Docker Hub for images", {
    options: `  -f, --filter filter   Filter output based on conditions provided
      --format string   Pretty-print search using a Go template
      --limit int       Max number of search results
      --no-trunc        Don't truncate output`,
  }),
  start: line("start [OPTIONS] CONTAINER [CONTAINER...]", "Start one or more stopped containers", {
    aliases: "docker container start, docker start",
    options: `  -a, --attach               Attach STDOUT/STDERR and forward signals
      --detach-keys string   Override the key sequence for detaching a container
  -i, --interactive          Attach container's STDIN`,
  }),
  stats: line("stats [OPTIONS] [CONTAINER...]", "Display a live stream of container(s) resource usage statistics", {
    aliases: "docker container stats, docker stats",
    options: `  -a, --all             Show all containers (default shows just running)
${FORMAT}
      --no-stream       Disable streaming stats and only pull the first result
      --no-trunc        Do not truncate output`,
  }),
  stop: line("stop [OPTIONS] CONTAINER [CONTAINER...]", "Stop one or more running containers", {
    aliases: "docker container stop, docker stop",
    options: `  -s, --signal string   Signal to send to the container
  -t, --time int        Seconds to wait before killing the container`,
  }),
  tag: line("tag SOURCE_IMAGE[:TAG] TARGET_IMAGE[:TAG]", "Create a tag TARGET_IMAGE that refers to SOURCE_IMAGE", { aliases: "docker image tag, docker tag" }),
  top: line("top CONTAINER [ps OPTIONS]", "Display the running processes of a container", { aliases: "docker container top, docker top" }),
  unpause: line("unpause CONTAINER [CONTAINER...]", "Unpause all processes within one or more containers", { aliases: "docker container unpause, docker unpause" }),
  update: line("update [OPTIONS] CONTAINER [CONTAINER...]", "Update configuration of one or more containers", {
    aliases: "docker container update, docker update",
    options: `  -c, --cpu-shares int             CPU shares (relative weight)
      --cpus decimal               Number of CPUs
      --cpuset-cpus string         CPUs in which to allow execution (0-3, 0,1)
  -m, --memory bytes               Memory limit
      --memory-reservation bytes   Memory soft limit
      --memory-swap bytes          Swap limit equal to memory plus swap: -1 to enable unlimited swap
      --pids-limit int             Tune container pids limit (set -1 for unlimited)
      --restart string             Restart policy to apply when a container exits`,
    missing: ["--blkio-weight", "--cpu-period", "--cpu-quota", "--cpu-rt-period", "--cpu-rt-runtime", "--cpuset-mems"],
  }),
  version: line("version [OPTIONS]", "Show the Docker version information", { options: INSPECT_FORMAT }),
  wait: line("wait CONTAINER [CONTAINER...]", "Block until one or more containers stop, then print their exit codes", { aliases: "docker container wait, docker wait" }),

  "container prune": line("container prune [OPTIONS]", "Remove all stopped containers", { options: PRUNE("") }),
  "image prune": line("image prune [OPTIONS]", "Remove unused images", { options: `  -a, --all             Remove all unused images, not just dangling ones\n${PRUNE("")}` }),
  "image inspect": line("image inspect [OPTIONS] IMAGE [IMAGE...]", "Display detailed information on one or more images", { options: INSPECT_FORMAT }),
  "container inspect": line("container inspect [OPTIONS] CONTAINER [CONTAINER...]", "Display detailed information on one or more containers", { options: `${INSPECT_FORMAT}\n  -s, --size            Display total file sizes` }),

  "volume create": line("volume create [OPTIONS] [VOLUME]", "Create a volume", {
    options: `  -d, --driver string   Specify volume driver name (default "local")
      --label list      Set metadata for a volume
      --name string     Specify volume name
  -o, --opt map         Set driver specific options (default map[])`,
    missing: ["--availability", "--group", "--limit-bytes", "--required-bytes", "--scope", "--secret", "--sharing", "--topology-preferred", "--topology-required", "--type"],
  }),
  "volume inspect": line("volume inspect [OPTIONS] VOLUME [VOLUME...]", "Display detailed information on one or more volumes", { options: INSPECT_FORMAT }),
  "volume ls": line("volume ls [OPTIONS]", "List volumes", {
    aliases: "docker volume ls, docker volume list",
    options: `  -f, --filter filter   Provide filter values (e.g. "dangling=true")
${FORMAT}
  -q, --quiet           Only display volume names`,
  }),
  "volume prune": line("volume prune [OPTIONS]", "Remove unused local volumes", {
    options: `  -a, --all             Remove all unused volumes, not just anonymous ones
      --filter filter   Provide filter values (e.g. "label=<label>")
  -f, --force           Do not prompt for confirmation`,
  }),
  "volume rm": line("volume rm [OPTIONS] VOLUME [VOLUME...]", "Remove one or more volumes. You cannot remove a volume that is in use by a container.", { aliases: "docker volume rm, docker volume remove", options: "  -f, --force   Force the removal of one or more volumes" }),

  "network connect": line("network connect [OPTIONS] NETWORK CONTAINER", "Connect a container to a network", {
    options: `      --alias strings   Add network-scoped alias for the container
      --ip string       IPv4 address (e.g., "172.30.100.104")
      --link list       Add link to another container`,
    missing: ["--driver-opt", "--gw-priority", "--ip6", "--link-local-ip"],
  }),
  "network create": line("network create [OPTIONS] NETWORK", "Create a network", {
    options: `      --attachable           Enable manual container attachment
  -d, --driver string        Driver to manage the Network (default "bridge")
      --gateway strings      IPv4 or IPv6 Gateway for the master subnet
      --internal             Restrict external access to the network
      --ip-range strings     Allocate container ip from a sub-range
      --ipv6                 Enable or disable IPv6 networking
      --label list           Set metadata on a network
  -o, --opt map              Set driver specific options (default map[])
      --subnet strings       Subnet in CIDR format that represents a network segment`,
    missing: ["--aux-address", "--config-from", "--config-only", "--ingress", "--ipam-driver", "--ipam-opt", "--scope"],
  }),
  "network disconnect": line("network disconnect [OPTIONS] NETWORK CONTAINER", "Disconnect a container from a network", { options: "  -f, --force   Force the container to disconnect from a network" }),
  "network inspect": line("network inspect [OPTIONS] NETWORK [NETWORK...]", "Display detailed information on one or more networks", { options: `${INSPECT_FORMAT}\n  -v, --verbose         Verbose output for diagnostics` }),
  "network ls": line("network ls [OPTIONS]", "List networks", {
    aliases: "docker network ls, docker network list",
    options: `  -f, --filter filter   Provide filter values (e.g. "driver=bridge")
${FORMAT}
      --no-trunc        Do not truncate the output
  -q, --quiet           Only display network IDs`,
  }),
  "network prune": line("network prune [OPTIONS]", "Remove all unused networks", { options: PRUNE("") }),
  "network rm": line("network rm NETWORK [NETWORK...]", "Remove one or more networks", { aliases: "docker network rm, docker network remove", options: "  -f, --force   Do not error if the network does not exist" }),

  "system df": line("system df [OPTIONS]", "Show docker disk usage", { options: `${FORMAT}\n  -v, --verbose         Show detailed information on space usage` }),
  "system prune": line("system prune [OPTIONS]", "Remove unused data", {
    options: `  -a, --all             Remove all unused images not just dangling ones
      --filter filter   Provide filter values (e.g. "label=<key>=<value>")
  -f, --force           Do not prompt for confirmation
      --volumes         Prune anonymous volumes`,
  }),

  "builder prune": line("builder prune", "Remove build cache", {
    options: `  -a, --all                  Remove all unused build cache, not just dangling ones
      --filter filter        Provide filter values (e.g. "until=24h")
  -f, --force                Do not prompt for confirmation
      --keep-storage bytes   Amount of disk space to keep for cache`,
    missing: ["--keep-storage"],
  }),
  "buildx du": line("buildx du", "Disk usage", { options: `      --filter filter   Provide filter values\n      --verbose         Provide a more verbose output` }),
  "buildx inspect": line("buildx inspect [NAME]", "Inspect current builder instance", { options: "      --bootstrap   Ensure builder has booted before inspecting" }),
  "buildx ls": line("buildx ls", "List builder instances", { options: `      --format string   Format the output (default "table")\n      --no-trunc        Don't truncate output`, missing: ["--format"] }),
  "buildx use": line("buildx use [OPTIONS] NAME", "Set the current builder instance", { options: "      --default   Set builder as default for current context\n      --global    Builder persists context changes" }),
  "buildx version": line("buildx version", "Show buildx version information"),

  ...COMPOSE_USAGE,
  "context inspect": line("context inspect [OPTIONS] [CONTEXT] [CONTEXT...]", "Display detailed information on one or more contexts", { options: INSPECT_FORMAT }),
  "context ls": line("context ls [OPTIONS]", "List contexts", { aliases: "docker context ls, docker context list", options: `${FORMAT}\n  -q, --quiet           Only show context names` }),
  "context show": line("context show", "Print the name of the current context"),
  "context use": line("context use CONTEXT", "Set the current docker context"),
  "manifest inspect": line("manifest inspect [OPTIONS] [MANIFEST_LIST] MANIFEST", "Display an image manifest, or manifest list", { options: "      --insecure   Allow communication with an insecure registry\n  -v, --verbose    Output additional info including layers and platform" }),
};

/** Management commands, and what they manage. */
export const GROUPS: Record<string, string> = {
  builder: "Manage builds",
  buildx: "Extended build capabilities with BuildKit",
  container: "Manage containers",
  context: "Manage contexts",
  image: "Manage images",
  manifest: "Manage Docker image manifests and manifest lists\n\n**Experimental: this may change in a future release**",
  network: "Manage networks",
  system: "Manage Docker",
  volume: "Manage volumes",
};

/** The entry of `docker container run`, `docker image ls`...: often that of the short way to write it. */
const entry = (command: string): Usage | undefined =>
  Object.hasOwn(USAGE, command) ? USAGE[command] : Object.values(USAGE).find((u) => u.aliases?.split(", ").includes(`docker ${command}`) || u.usage.startsWith(`docker ${command} `));

/** How a command is written: "docker rm [OPTIONS] CONTAINER [CONTAINER...]". */
export const usageOf = (command: string): string => entry(command)?.usage ?? "";

/** What can follow `docker container`, `docker volume`... */
export const subcommandsOf = (group: string): string[] => {
  const all = Object.entries(USAGE).flatMap(([name, u]) => [name, ...(u.aliases?.split(", ").map((a) => a.replace("docker ", "")) ?? [])]);
  return [...new Set(all.filter((a) => a.startsWith(`${group} `)).map((a) => a.split(" ")[1]))].filter((a) => !["list", "remove", "b"].includes(a)).sort();
};

/** In one line, what a command is for. */
export const describe = (command: string): string => entry(command)?.about.split("\n")[0] ?? "";

/** What `docker COMMAND --help` prints, or null when there is no such command. */
export const usageFor = (command: string): string | null => {
  const u = entry(command);
  if (!u) return null;
  const usage = u.usage.replace(/^docker [\w-]+(?= )/, (short) => (command.includes(" ") && u.aliases?.includes(`docker ${command}`) ? `docker ${command}` : short));
  return [`Usage:  ${usage}`, u.about, u.aliases && `Aliases:\n  ${u.aliases}`, u.options && `Options:\n${u.options}`].filter(Boolean).join("\n\n");
};

const known = new Map<string, OptionSpec>();

/** The options a command takes, read from its help text: a word after the name means it takes a value. */
export const optionsOf = (command: string): OptionSpec => {
  let spec = known.get(command);
  if (!spec) {
    const u = entry(command);
    const bool: string[] = [];
    const value: string[] = [];
    for (const m of (u?.options ?? "").matchAll(/^ {2}(?:(-\w), | {4})(--[\w-]+)(?: ([\w-]+))?(?= {2,}|$)/gm)) (m[3] ? value : bool).push(...[m[1], m[2]].filter(Boolean));
    spec = { bool, value, missing: u?.missing };
    known.set(command, spec);
  }
  return spec;
};
