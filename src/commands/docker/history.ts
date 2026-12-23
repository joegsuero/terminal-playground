/** `docker history`: the steps an image was made with. */
import { detailsOf, historyOf } from "./files";
import { formatRows } from "./template";
import { ago, DockerCommandFunction, fail, findImage, formatSize, parseRef, readOptions, refString, requireArgs, shortId } from "./util";

export const history: DockerCommandFunction = (args, engine) => {
  const o = readOptions("history", args);
  requireArgs("history", o.positional, 1, "docker history [OPTIONS] IMAGE", true);
  const [ref] = o.positional;
  const image = findImage(engine, ref) ?? fail(`Error response from daemon: No such image: ${refString(parseRef(ref))}`);
  const full = o.has("--no-trunc");
  const human = !o.off("--human") && !o.off("-H");
  const layers = [...historyOf(engine, detailsOf(engine, image.id, ref), image.id)].reverse();
  const cut = (text: string) => (full || text.length <= 45 ? text : `${text.slice(0, 44)}…`);
  const rows = layers.map((l, i) => ({
    ID: i > 0 ? "<missing>" : full ? image.id : shortId(image.id),
    CreatedSince: human ? ago(l.created ?? image.created) : l.created ?? image.created,
    CreatedAt: l.created ?? image.created,
    CreatedBy: cut(l.command),
    Size: human ? formatSize(l.size) : String(l.size),
    Comment: l.comment ?? "",
  }));
  const format = o.get("--format");
  if (o.has("-q", "--quiet") && !format) return rows.map((r) => r.ID).join("\n");
  return formatRows(format === undefined || format === "table" ? "table {{.ID}}\t{{.CreatedSince}}\t{{.CreatedBy}}\t{{.Size}}\t{{.Comment}}" : format, rows, { ID: "IMAGE", CreatedSince: "CREATED", CreatedAt: "CREATED AT", CreatedBy: "CREATED BY", Size: "SIZE", Comment: "COMMENT" }, "*formatter.historyContext");
};
