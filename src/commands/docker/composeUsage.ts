/** The help texts of `docker compose COMMAND`: like those of docker, its options are read from them. */
import type { Usage } from "./usage";

const line = (usage: string, about: string, options = "", missing: string[] = []): Usage => ({ usage: `docker compose ${usage}`, about, options: options.replace(/^\n/, "") || undefined, missing });

const LOOK = `
  -d, --detach                Detached mode: Run command in the background
  -e, --env stringArray       Set environment variables
      --index int             Index of the container if service has multiple replicas
  -T, --no-TTY                Disable pseudo-TTY allocation. By default docker compose exec allocates a TTY
      --privileged            Give extended privileges to the process
  -u, --user string           Run the command as this user
  -w, --workdir string        Path to workdir directory for this command`;

export const COMPOSE_USAGE: Record<string, Usage> = {
  "compose attach": line("attach [OPTIONS] SERVICE", "Attach local standard input, output, and error streams to a service's running container", `
      --index int    index of the container if service has multiple replicas
      --no-stdin     Do not attach STDIN
      --sig-proxy    Proxy all received signals to the process (default true)`),
  "compose build": line("build [OPTIONS] [SERVICE...]", "Build or rebuild services", `
      --build-arg stringArray   Set build-time variables for services
      --no-cache                Do not use cache when building the image
      --pull                    Always attempt to pull a newer version of the image
      --push                    Push service images
  -q, --quiet                   Don't print anything to STDOUT
      --with-dependencies       Also build dependencies (transitively)`, ["--builder", "--memory", "--ssh"]),
  "compose config": line("config [OPTIONS] [SERVICE...]", "Parse, resolve and render compose file in canonical format", `
      --environment       Print environment used for interpolation
      --format string     Format the output. Values: [yaml | json] (default "yaml")
      --hash string       Print the service config hash, one per line
      --images            Print the image names, one per line
  -o, --output string     Save to file (default to stdout)
      --profiles          Print the profile names, one per line
  -q, --quiet             Only validate the configuration, don't print anything
      --services          Print the service names, one per line
      --volumes           Print the volume names, one per line`, ["--no-consistency", "--no-interpolate", "--no-normalize", "--no-path-resolution", "--resolve-image-digests", "--variables"]),
  "compose cp": line("cp [OPTIONS] SERVICE:SRC_PATH DEST_PATH|-\n\tdocker compose cp [OPTIONS] SRC_PATH|- SERVICE:DEST_PATH", "Copy files/folders between a service container and the local filesystem", `
  -a, --archive       Archive mode (copy all uid/gid information)
  -L, --follow-link   Always follow symbol link in SRC_PATH
      --index int     Index of the container if service has multiple replicas`),
  "compose create": line("create [OPTIONS] [SERVICE...]", "Creates containers for a service", `
      --build            Build images before starting containers
      --force-recreate   Recreate containers even if their configuration and image haven't changed
      --no-build         Don't build an image, even if it's policy
      --no-recreate      If containers already exist, don't recreate them
      --pull string      Pull image before running ("always"|"missing"|"never"|"build") (default "policy")
      --quiet-pull       Pull without printing progress information
      --remove-orphans   Remove containers for services not defined in the Compose file
      --scale stringArray   Scale SERVICE to NUM instances. Overrides the scale setting in the Compose file if present.`),
  "compose down": line("down [OPTIONS] [SERVICES]", "Stop and remove containers, networks", `
      --remove-orphans    Remove containers for services not defined in the Compose file
      --rmi string        Remove images used by services. "local" remove only images that don't have a custom tag ("local"|"all")
  -t, --timeout int       Specify a shutdown timeout in seconds
  -v, --volumes           Remove named volumes declared in the "volumes" section of the Compose file and anonymous volumes attached to containers`),
  "compose events": line("events [OPTIONS] [SERVICE...]", "Receive real time events from containers", `
      --json   Output events as a stream of json objects`),
  "compose exec": line("exec [OPTIONS] SERVICE COMMAND [ARGS...]", "Execute a command in a running container", LOOK + "\n  -i, --interactive           Keep STDIN open even if not attached\n  -t, --tty                   Allocate a pseudo-TTY"),
  "compose images": line("images [OPTIONS] [SERVICE...]", "List images used by the created containers", `
      --format string   Format the output. Values: [table | json] (default "table")
  -q, --quiet           Only display IDs`),
  "compose kill": line("kill [OPTIONS] [SERVICE...]", "Force stop service containers", `
      --remove-orphans   Remove containers for services not defined in the Compose file
  -s, --signal string    SIGNAL to send to the container (default "SIGKILL")`),
  "compose logs": line("logs [OPTIONS] [SERVICE...]", "View output from containers", `
  -f, --follow          Follow log output
      --index int       index of the container if service has multiple replicas
      --no-color        Produce monochrome output
      --no-log-prefix   Don't print prefix in logs
      --since string    Show logs since timestamp (e.g. 2013-01-02T13:23:37Z) or relative (e.g. 42m for 42 minutes)
  -n, --tail string     Number of lines to show from the end of the logs for each container (default "all")
  -t, --timestamps      Show timestamps
      --until string    Show logs before a timestamp (e.g. 2013-01-02T13:23:37Z) or relative (e.g. 42m for 42 minutes)`),
  "compose ls": line("ls [OPTIONS]", "List running compose projects", `
  -a, --all             Show all stopped Compose projects
      --filter filter   Filter output based on conditions provided
      --format string   Format the output. Values: [table | json] (default "table")
  -q, --quiet           Only display project names`),
  "compose pause": line("pause [SERVICE...]", "Pause services"),
  "compose port": line("port [OPTIONS] SERVICE PRIVATE_PORT", "Print the public port for a port binding", `
      --index int         Index of the container if service has multiple replicas
      --protocol string   tcp or udp (default "tcp")`),
  "compose ps": line("ps [OPTIONS] [SERVICE...]", "List containers", `
  -a, --all                  Show all stopped containers (including those created by the run command)
      --filter string        Filter services by a property (supported filters: status)
      --format string        Format output using a custom template
      --no-trunc             Don't truncate output
      --orphans              Include orphaned services (not declared by project) (default true)
  -q, --quiet                Only display IDs
      --services             Display services
      --status stringArray   Filter services by status. Values: [paused | restarting | removing | running | dead | created | exited]`),
  "compose pull": line("pull [OPTIONS] [SERVICE...]", "Pull service images", `
      --ignore-buildable       Ignore images that can be built
      --ignore-pull-failures   Pull what it can and ignores images with pull failures
      --include-deps           Also pull services declared as dependencies
      --policy string          Apply pull policy ("missing"|"always")
  -q, --quiet                  Pull without printing progress information`),
  "compose push": line("push [OPTIONS] [SERVICE...]", "Push service images", `
      --ignore-push-failures   Push what it can and ignores images with push failures
      --include-deps           Also push images of services declared as dependencies
  -q, --quiet                  Push without printing progress information`),
  "compose restart": line("restart [OPTIONS] [SERVICE...]", "Restart service containers", `
      --no-deps       Don't restart dependent services
  -t, --timeout int   Specify a shutdown timeout in seconds`),
  "compose rm": line("rm [OPTIONS] [SERVICE...]", "Removes stopped service containers\n\nBy default, anonymous volumes attached to containers will not be removed. You\ncan override this with -v. To list all volumes, use \"docker volume ls\".\n\nAny data which is not in a volume will be lost.", `
  -f, --force     Don't ask to confirm removal
  -s, --stop      Stop the containers, if required, before removing
  -v, --volumes   Remove any anonymous volumes attached to containers`),
  "compose run": line("run [OPTIONS] SERVICE [COMMAND] [ARGS...]", "Run a one-off command on a service", `
      --build                 Build image before starting container
      --cap-add list          Add Linux capabilities
      --cap-drop list         Drop Linux capabilities
  -d, --detach                Run container in background and print container ID
      --entrypoint string     Override the entrypoint of the image
  -e, --env stringArray       Set environment variables
  -i, --interactive           Keep STDIN open even if not attached (default true)
  -l, --label stringArray     Add or override a label
      --name string           Assign a name to the container
  -T, --no-TTY                Disable pseudo-TTY allocation (default: auto-detected)
      --no-deps               Don't start linked services
  -p, --publish stringArray   Publish a container's port(s) to the host
      --quiet-pull            Pull without printing progress information
      --remove-orphans        Remove containers for services not defined in the Compose file
      --rm                    Automatically remove the container when it exits
  -P, --service-ports         Run command with all service's ports enabled and mapped to the host
      --use-aliases           Use the service's network useAliases in the network(s) the container connects to
  -u, --user string           Run as specified username or uid
  -v, --volume stringArray    Bind mount a volume
  -w, --workdir string        Working directory inside the container`),
  "compose scale": line("scale [SERVICE=REPLICAS...]", "Scale services", `
      --no-deps   Don't start linked services`),
  "compose start": line("start [SERVICE...]", "Start services"),
  "compose stats": line("stats [OPTIONS] [SERVICE]", "Display a live stream of container(s) resource usage statistics", `
  -a, --all             Show all containers (default shows just running)
      --format string   Format output using a custom template
      --no-stream       Disable streaming stats and only pull the first result
      --no-trunc        Do not truncate output`),
  "compose stop": line("stop [OPTIONS] [SERVICE...]", "Stop services", "\n  -t, --timeout int   Specify a shutdown timeout in seconds"),
  "compose top": line("top [SERVICES...]", "Display the running processes"),
  "compose unpause": line("unpause [SERVICE...]", "Unpause services"),
  "compose up": line("up [OPTIONS] [SERVICE...]", "Create and start containers", `
      --abort-on-container-exit      Stops all containers if any container was stopped. Incompatible with -d
      --abort-on-container-failure   Stops all containers if any container exited with failure. Incompatible with -d
      --attach stringArray           Restrict attaching to the specified services. Incompatible with --attach-dependencies.
      --build                        Build images before starting containers
  -d, --detach                       Detached mode: Run containers in the background
      --exit-code-from string        Return the exit code of the selected service container. Implies --abort-on-container-exit
      --force-recreate               Recreate containers even if their configuration and image haven't changed
      --no-attach stringArray        Do not attach (stream logs) to the specified services
      --no-build                     Don't build an image, even if it's policy
      --no-color                     Produce monochrome output
      --no-deps                      Don't start linked services
      --no-log-prefix                Don't print prefix in logs
      --no-recreate                  If containers already exist, don't recreate them. Incompatible with --force-recreate.
      --no-start                     Don't start the services after creating them
      --pull string                  Pull image before running ("always"|"missing"|"never") (default "policy")
      --quiet-pull                   Pull without printing progress information
      --remove-orphans               Remove containers for services not defined in the Compose file
  -V, --renew-anon-volumes           Recreate anonymous volumes instead of retrieving data from the previous containers
      --scale stringArray            Scale SERVICE to NUM instances. Overrides the scale setting in the Compose file if present.
  -t, --timeout int                  Use this timeout in seconds for container shutdown when attached or when containers are already running
      --timestamps                   Show timestamps
      --wait                         Wait for services to be running|healthy. Implies detached mode.
      --wait-timeout int             Maximum duration in seconds to wait for the project to be running|healthy
  -y, --yes                          Assume "yes" as answer to all prompts and run non-interactively`, ["--always-recreate-deps", "--attach-dependencies", "--menu", "--watch"]),
  "compose version": line("version [OPTIONS]", "Show the Docker Compose version information", `
  -f, --format string   Format the output. Values: [pretty | json]. (Default: pretty)
      --short           Shows only Compose's version number`),
  "compose wait": line("wait SERVICE [SERVICE...] [OPTIONS]", "Block until containers of all (or specified) services stop.", "\n      --down-project   Drops project when the first container stops"),
};

/** `docker compose --help`. The subcommands come from the texts above. */
export const COMPOSE_HELP = `Usage:  docker compose [OPTIONS] COMMAND

Define and run multi-container applications with Docker

Options:
      --all-resources              Include all resources, even those not used by services
      --ansi string                Control when to print ANSI control characters ("never"|"always"|"auto") (default "auto")
      --compatibility              Run compose in backward compatibility mode
      --dry-run                    Execute command in dry run mode
      --env-file stringArray       Specify an alternate environment file
  -f, --file stringArray           Compose configuration files
      --parallel int               Control max parallelism, -1 for unlimited (default -1)
      --profile stringArray        Specify a profile to enable
      --progress string            Set type of progress output (auto, tty, plain, json, quiet)
      --project-directory string   Specify an alternate working directory
                                   (default: the path of the, first specified, Compose file)
  -p, --project-name string        Project name

Commands:
${Object.entries(COMPOSE_USAGE).map(([name, u]) => `  ${name.slice(8).padEnd(11)} ${u.about.split("\n")[0]}`).join("\n")}

Run 'docker compose COMMAND --help' for more information on a command.`;
