/** Reads schemaText.ts: which fields each type has, their types and what they are for. */
import { apiVersionOf, Resource, RESOURCES } from "./resources";
import { SCHEMA } from "./schemaText";
import type { Loose } from "./types";

export interface Field {
  name: string;
  /** "string", "integer", "PodSpec", "[]Container", "map[string]string"... */
  type: string;
  required: boolean;
  values?: string[];
  description: string;
}

export interface Type {
  name: string;
  description: string;
  fields: Map<string, Field>;
  /** It has more fields than the ones listed here. */
  open: boolean;
}

const COMMON: Field[] = [
  { name: "apiVersion", type: "string", required: false, description: "APIVersion defines the versioned schema of this representation of an object. Servers should convert recognized schemas to the latest internal value, and may reject unrecognized values. More info: https://git.k8s.io/community/contributors/devel/sig-architecture/api-conventions.md#resources" },
  { name: "kind", type: "string", required: false, description: "Kind is a string value representing the REST resource this object represents. Servers may infer this from the endpoint the client submits requests to. Cannot be updated. In CamelCase. More info: https://git.k8s.io/community/contributors/devel/sig-architecture/api-conventions.md#types-kinds" },
  { name: "metadata", type: "ObjectMeta", required: false, description: "Standard object's metadata. More info: https://git.k8s.io/community/contributors/devel/sig-architecture/api-conventions.md#metadata" },
];

let types: Map<string, Type> | undefined;

const load = (): Map<string, Type> => {
  const all = new Map<string, Type>();
  let type: Type;
  for (const line of SCHEMA.trim().split("\n")) {
    if (line.startsWith("@")) {
      const [, name, open, description] = line.match(/^@(\w+)(\+?) (.*)$/)!;
      type = { name, description, open: open === "+", fields: new Map() };
      all.set(name, type);
      if (RESOURCES.some((r) => r.kind === name)) COMMON.forEach((f) => type.fields.set(f.name, f));
      continue;
    }
    const [, name, required, base, values, open, description] = line.match(/^(\w+)(!?) ([^\s{+]+)(?:\{([^}]*)\})?(\+?) (.*)$/)!;
    // A type nobody describes here lets everything through.
    if (open && !all.has(base.replace(/^\[\]/, ""))) all.set(base.replace(/^\[\]/, ""), { name: base.replace(/^\[\]/, ""), description, open: true, fields: new Map() });
    type!.fields.set(name, { name, type: base, required: required === "!", values: values?.split(","), description });
  }
  return all;
};

export const typeNamed = (name: string): Type | undefined => (types ??= load()).get(name);

/** "[]Container" -> "Container". */
export const itemType = (type: string) => type.replace(/^\[\]/, "").replace(/^map\[string\]/, "");

const goType = (type: string) => ({ integer: "int32", boolean: "bool", string: "string" })[type] ?? type;
const jsonType = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "boolean" ? "bool" : typeof v);

/** What is wrong with a value that comes from a manifest, field by field. */
export interface Problems {
  /** Fields that do not exist. */
  unknown: string[];
  /** The first value of the wrong type, in the words of Go's JSON decoder. */
  mismatch?: string;
}

/**
 * Check an object against its type. Lists and maps where a single value goes,
 * numbers where text goes (the classic `value: 8080` of an environment
 * variable), and fields that do not exist.
 */
export const checkFields = (resource: Resource, object: Loose): Problems => {
  const problems: Problems = { unknown: [] };
  const wrong = (value: unknown, struct: string, path: string, type: string) => {
    problems.mismatch ??= `json: cannot unmarshal ${jsonType(value)} into Go struct field ${struct}.${path.replace(/\[\d+\]/g, "")} of type ${type}`;
  };
  const walk = (value: Loose, type: string, struct: string, path: string) => {
    if (value === null || value === undefined || type === "Any") return;
    if (type.startsWith("[]")) {
      if (!Array.isArray(value)) return wrong(value, struct, path, type === "[]string" ? type : `[]v1.${itemType(type)}`);
      value.forEach((v, i) => walk(v, itemType(type), struct, `${path}[${i}]`));
      return;
    }
    if (type.startsWith("map[string]")) {
      if (jsonType(value) !== "object") return wrong(value, struct, path, type === "map[string]string" ? type : "v1.ResourceList");
      for (const v of Object.values(value)) walk(v, itemType(type), struct, path);
      return;
    }
    if (type === "Quantity") {
      if (typeof value === "object" || typeof value === "boolean" || !/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+|[KMGTPE]i|[numkMGTPE])?$/.test(String(value))) problems.mismatch ??= "quantities must match the regular expression '^([+-]?[0-9.]+)([eEinumkKMGTP]*[-+]?[0-9]*)$'";
      return;
    }
    if (type === "IntOrString") return typeof value === "object" || typeof value === "boolean" ? wrong(value, struct, path, "intstr.IntOrString") : undefined;
    if (type === "string" || type === "integer" || type === "boolean") {
      const is = typeof value;
      if (type === "string" ? is !== "string" : type === "boolean" ? is !== "boolean" : is !== "number") wrong(value, struct, path, goType(type));
      return;
    }
    if (jsonType(value) !== "object") return wrong(value, struct, path, `v1.${type}`);
    const known = typeNamed(type);
    if (!known) return;
    for (const [name, v] of Object.entries(value)) {
      const at = path ? `${path}.${name}` : name;
      const field = known.fields.get(name);
      if (field) walk(v, field.type, known.name, at);
      else if (!known.open) problems.unknown.push(at);
    }
  };
  walk(object, resource.kind, resource.kind, "");
  return problems;
};

/** GROUP, KIND and VERSION, as `kubectl explain` starts. */
export const headerOf = (r: Resource) => (r.group ? `GROUP:      ${r.group}\n` : "") + `KIND:       ${r.kind}\nVERSION:    ${apiVersionOf(r).split("/").pop()}\n`;
