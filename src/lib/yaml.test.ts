import { describe, expect, it } from "vitest";
import { parseYaml, toYaml } from "./yaml";

describe("YAML", () => {
  it("reads maps, lists and values", () => {
    expect(
      parseYaml(`# an app
services:
  web:
    image: nginx:1.25   # the tag
    ports:
      - "8080:80"
      - 443:443
    environment:
    - A=1
    - B=two words
    command: ["nginx", '-g', "daemon off;"]
    labels: { app: shop, "tier": 1 }
    read_only: true
    restart: "no"
  db:
volumes: {}
`)
    ).toEqual({
      services: {
        web: {
          image: "nginx:1.25",
          ports: ["8080:80", "443:443"],
          environment: ["A=1", "B=two words"],
          command: ["nginx", "-g", "daemon off;"],
          labels: { app: "shop", tier: 1 },
          read_only: true,
          restart: "no",
        },
        db: null,
      },
      volumes: {},
    });
  });

  it("reads lists of maps, text blocks, anchors and values over several lines", () => {
    expect(
      parseYaml(`x-env: &env
  LOG: debug
  PORT: 80
ports:
  - target: 80
    published: 8080
  -
    target: 81
script: |
  echo one
    two

  # not a comment
folded: >-
  a long
  sentence
service:
  <<: *env
  PORT: 90
command:
  [
    "a",
    "b"
  ]
url: http://x/#y
`)
    ).toEqual({
      "x-env": { LOG: "debug", PORT: 80 },
      ports: [{ target: 80, published: 8080 }, { target: 81 }],
      script: "echo one\n  two\n\n# not a comment\n",
      folded: "a long sentence",
      service: { LOG: "debug", PORT: 90 },
      command: ["a", "b"],
      url: "http://x/#y",
    });
  });

  it("says where it stopped understanding", () => {
    const problem = (text: string) => {
      try {
        parseYaml(text);
      } catch (e) {
        return (e as Error).message;
      }
      return "";
    };
    expect(problem("a:\n\tb: 1")).toBe("yaml: line 2: found character that cannot start any token");
    expect(problem("a:\n  b: 1\n   c: 2")).toBe("yaml: line 3: mapping values are not allowed in this context");
    expect(problem("a:\n  b: 1\n c: 2")).toContain("line 3");
    expect(problem("a: 1\na: 2")).toBe('yaml: line 2: mapping key "a" already defined at line 1');
    expect(problem("a: [1, 2")).toContain("did not find expected ',' or ']'");
    expect(problem("a: b: c")).toContain("mapping values are not allowed");
  });

  it("writes what it can read back", () => {
    const value = { name: "app", ports: ["80:80", { target: 80 }], empty: [], text: "a: b", number: "3", on: true, nothing: null };
    expect(parseYaml(toYaml(value))).toEqual(value);
  });
});
