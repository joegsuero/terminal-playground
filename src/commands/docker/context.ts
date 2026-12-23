/** `docker context …`: there is one daemon to talk to, the one in this browser. */
import { applyFormat, formatRows } from "./template";
import { fail, group, notSimulated, readOptions, requireArgs, stableId } from "./util";

const SOCKET = "unix:///var/run/docker.sock";
const DEFAULT = { Name: "default", Metadata: {}, Endpoints: { docker: { Host: SOCKET, SkipTLSVerify: false } }, TLSMaterial: {}, Storage: { MetadataPath: "<IN MEMORY>", TLSPath: "<IN MEMORY>" } };

/** Stops when it names a context there is not. */
export const checkContext = (name: string): void => {
  if (name !== "default") fail(`context "${name}": context not found: open /home/user/.docker/contexts/meta/${stableId(name)}/meta.json: no such file or directory`);
};

export const context = group(
  "context",
  {
    ls: (args) => {
      const o = readOptions("context ls", args);
      const format = o.get("--format");
      if (o.has("-q", "--quiet") && !format) return "default";
      const row = { Name: "default", Description: "Current DOCKER_HOST based configuration", DockerEndpoint: SOCKET, Current: true, Error: "", ContextType: "moby" };
      const usual = "table {{.Name}}{{if .Current}} *{{end}}\t{{.Description}}\t{{.DockerEndpoint}}\t{{.Error}}";
      return formatRows(format === undefined || format === "table" ? usual : format, [row], { Name: "NAME", Description: "DESCRIPTION", DockerEndpoint: "DOCKER ENDPOINT", Current: "CURRENT", Error: "ERROR", ContextType: "TYPE" }, "*formatter.clientContextContext");
    },
    show: () => "default",
    inspect: (args) => {
      const o = readOptions("context inspect", args);
      const names = o.positional.length > 0 ? o.positional : ["default"];
      names.forEach(checkContext);
      const format = o.get("-f", "--format");
      return format ? names.map(() => applyFormat(format, DEFAULT, true)).join("\n") : JSON.stringify(names.map(() => DEFAULT), null, 4);
    },
    use: (args) => {
      const o = readOptions("context use", args);
      requireArgs("context use", o.positional, 1, "docker context use CONTEXT", true);
      checkContext(o.positional[0]);
      return 'default\nCurrent context is now "default"';
    },
    create: () => notSimulated("creating a context to talk to another computer"),
    rm: (args) => {
      requireArgs("context rm", args, 1, "docker context rm CONTEXT [CONTEXT...]");
      for (const name of args.filter((a) => !a.startsWith("-"))) checkContext(name);
      return fail('context "default" cannot be removed');
    },
  },
  { list: "ls", remove: "rm" }
);
