import { describe, expect, it } from "vitest";
import { planNode, planPython } from "./appSource";

describe("reading a node program", () => {
  it("prints what runs at the start, and not what is inside functions", () => {
    const plan = planNode('const name = "Ana";\n// console.log("no")\nconsole.log("hi", name);\nconsole.log(`bye ${name}`);\nfunction f() { console.log("later"); }', {});
    expect(plan.prints).toEqual(["hi Ana", "bye Ana"]);
    expect(plan.port).toBeUndefined();
  });

  it("adds numbers and joins text, and says when there is more to it", () => {
    const prints = (code: string) => planNode(`console.log(${code})`, { HOSTNAME: "f00" });
    expect(prints("1 + 1").prints).toEqual(["2"]);
    expect(prints("2 * (3 + 4) / 7 - 0.5").prints).toEqual(["1.5"]);
    expect(prints('"1" + 1').prints).toEqual(["11"]);
    expect(prints("`${2 ** 3} on ${require('os').hostname()}`").prints).toEqual(["8 on f00"]);
    expect(planNode("const a = 2;\nconst b = a * 3;\nconsole.log(a + b);", {}).prints).toEqual(["8"]);
    expect(prints("[1, 2].map((x) => x * 2)")).toMatchObject({ prints: [], unclear: true });
    expect(prints("nobody")).toMatchObject({ prints: [], unclear: true });
    expect(planPython("import socket\nprint(7 % 4, socket.gethostname())", { HOSTNAME: "f00" }).prints).toEqual(["3 f00"]);
  });

  it("finds the port, from the environment or its default", () => {
    const source = 'const PORT = process.env.PORT || 3000;\nrequire("http").createServer((q, r) => r.end("ok " + PORT)).listen(PORT, () => {\n  console.log(`on ${PORT}`);\n});';
    expect(planNode(source, {})).toMatchObject({ port: 3000, ready: ["on 3000"], routes: [{ path: "*", body: "ok 3000" }] });
    expect(planNode(source, { PORT: "8080" })).toMatchObject({ port: 8080, ready: ["on 8080"] });
    expect(planNode('http.createServer(f).listen(80, "127.0.0.1")', {}).local).toBe(true);
  });

  it("reads the routes of an express app and what it needs", () => {
    const plan = planNode(`const express = require("express");
const app = express();
app.get("/", (req, res) => res.send("Hello, (world)"));
app.get("/health", (req, res) => { res.json({ ok: true, name: 'shop' }); });
app.listen(4000);`, {});
    expect(plan.needs).toEqual(["express"]);
    expect(plan.routes).toEqual([
      { method: "GET", path: "/", type: "text/html", body: "Hello, (world)" },
      { method: "GET", path: "/health", type: "application/json", body: '{"ok":true,"name":"shop"}' },
    ]);
    expect(plan.port).toBe(4000);
  });
});

describe("reading a python program", () => {
  it("prints and needs", () => {
    const plan = planPython('import os, sys\nname = os.environ.get("NAME", "world")\nprint(f"hello {name}")\nprint("a", "b")\ndef f():\n    print("no")\n', { NAME: "Ana" });
    expect(plan.prints).toEqual(["hello Ana", "a b"]);
    expect(plan.needs).toEqual([]);
  });

  it("reads a flask app, which only listens inside unless it is told otherwise", () => {
    const app = (run: string) => `from flask import Flask, jsonify\napp = Flask(__name__)\n\n@app.route("/")\ndef index():\n    return "Hello"\n\n@app.route("/api")\ndef api():\n    return jsonify({"ok": True})\n\nif __name__ == "__main__":\n    app.run(${run})\n`;
    expect(planPython(app(""), {})).toMatchObject({ needs: ["flask"], port: 5000, local: true });
    const plan = planPython(app('host="0.0.0.0", port=8000'), {});
    expect(plan).toMatchObject({ port: 8000, local: false });
    expect(plan.routes[0]).toMatchObject({ path: "/", body: "Hello" });
    expect(plan.routes[1].path).toBe("/api");
  });
});
