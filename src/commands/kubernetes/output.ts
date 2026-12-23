/** Printing objects as YAML, JSON, names, paths and columns. */
import { apiVersionOf, resourceOf, shownKind } from "@/lib/k8s/resources";
import { idleFields } from "@/lib/k8s/idle";
import type { KObject, Loose } from "@/lib/k8s/types";
import { toYaml } from "@/lib/yaml";
import { applyFormat } from "@/commands/docker/template";
import { DockerError } from "@/commands/docker/util";
import { Context, fail, KubectlError } from "./context";
import { tableOf } from "./format";
import { jsonpath, valuesAt } from "./jsonpath";

/** The order Go gives to the fields: that of the alphabet. */
export const sorted = (v: Loose): Loose => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).filter((k) => v[k] !== undefined).sort((a, b) => (a < b ? -1 : 1)).map((k) => [k, sorted(v[k])])) : v);

export const yamlOf = (o: Loose) => toYaml(sorted(o), "", { go: true });
export const jsonOf = (o: Loose) => `${JSON.stringify(sorted(o), null, 4)}\n`;
export const nameOf = (o: KObject) => `${shownKind(resourceOf(o.kind))}/${o.metadata.name}`;

const KNOWN = "custom-columns, custom-columns-file, go-template, go-template-file, json, jsonpath, jsonpath-as-json, jsonpath-file, name, template, templatefile, wide, yaml";

export const listOf = (items: KObject[]): Loose => ({ apiVersion: "v1", items, kind: "List", metadata: { resourceVersion: "" } });

/** Whether an output format is a table of `get`. */
export const isTable = (output: string | undefined) => output === undefined || output === "" || output === "wide";

/** "NAME:.metadata.name,IMAGE:.spec..." */
const columns = (spec: string, items: KObject[], header: boolean): string => {
  const list = spec.split(/,(?=[^,:\]]+:)/).map((part) => {
    const at = part.indexOf(":");
    if (at < 0) fail(`unexpected custom-columns spec: ${part}, expected <header>:<json-path-expr>`);
    return { title: part.slice(0, at), path: part.slice(at + 1) };
  });
  return tableOf(header ? list.map((c) => c.title) : null, items.map((o) => list.map((c) => valuesAt(c.path, o).map((v) => (v === null ? "<nil>" : typeof v === "object" ? goText(v) : String(v))).join(",") || "<none>")));
};

/** A map or a list as Go prints it: map[a:1 b:2]. */
export const goText = (v: Loose): string => (Array.isArray(v) ? `[${v.map(goText).join(" ")}]` : v && typeof v === "object" ? `map[${Object.keys(v).sort().map((k) => `${k}:${goText(v[k])}`).join(" ")}]` : v === null || v === undefined ? "<nil>" : String(v));

/** {{"\n"}} is the usual way to end a line here. The rest is what `docker --format` reads too. */
const goTemplate = (template: string, o: Loose): string => {
  try {
    return applyFormat(template.replace(/\{\{\s*("(?:\\.|[^"\\])*")\s*\}\}/g, (_, text: string) => JSON.parse(text)), o);
  } catch (e) {
    if (!(e instanceof DockerError)) throw e;
    return fail(`error executing template "${template}": ${e.message}`, e.note);
  }
};

/** Print objects in any format but a table. `single`: one was asked for by its name, so there is no list around it. */
export const printObjects = (ctx: Context, output: string, items: KObject[], single: boolean, options: { header?: boolean } = {}): void => {
  const whole = single ? items[0] : listOf(items);
  const [format, rest] = output.split(/=(.*)/s);
  const file = () => {
    const got = ctx.session.readForRedirect(rest);
    return "error" in got ? fail(`error reading --template ${rest}, open ${rest}: ${got.error.toLowerCase()}`) : got.content.trim();
  };
  switch (format) {
    case "yaml": return ctx.raw(yamlOf(whole));
    case "json": return ctx.raw(jsonOf(whole));
    case "name": return items.forEach((o) => ctx.out(nameOf(o)));
    case "jsonpath":
    case "jsonpath-file": {
      if (!rest) fail("template format specified but no template given");
      const template = format === "jsonpath" ? rest : file();
      // A bare path works too: jsonpath=.metadata.name
      return ctx.raw(jsonpath(template.includes("{") ? template : `{${template}}`, whole));
    }
    case "jsonpath-as-json": return ctx.raw(jsonOf(valuesAt(rest, whole)));
    case "custom-columns":
    case "custom-columns-file": {
      if (!rest) fail("custom-columns format specified but no custom columns given");
      return ctx.out(columns(rest, items, options.header !== false));
    }
    case "go-template": case "go-template-file": case "template": case "templatefile": {
      const template = rest ?? ctx.flags.get("template") ?? fail("template format specified but no template given");
      return ctx.raw(goTemplate(format.endsWith("file") ? file() : template, sorted(whole)));
    }
    default: throw new KubectlError(`unable to match a printer suitable for the output format "${format}", allowed formats are: ${KNOWN}`);
  }
};

/** What `create`, `apply` and the like say of each object: "deployment.apps/web created", or the object with -o. */
export const report = (ctx: Context, o: KObject, done: string, dry?: string): void => {
  const idle = !dry && /^(created|configured|replaced|edited)$/.test(done) ? idleFields(o) : [];
  if (idle.length) ctx.note(`(this playground keeps ${idle.join(", ")}, but does nothing with ${idle.length > 1 ? "them" : "it"})`);
  const output = ctx.flags.get("output");
  if (output) return printObjects(ctx, output, [o], true);
  ctx.out(`${nameOf(o)} ${done}${dry ? ` (${dry === "server" ? "server " : ""}dry run)` : ""}`);
};

export const typeMeta = (kind: string) => ({ apiVersion: apiVersionOf(resourceOf(kind)), kind });
