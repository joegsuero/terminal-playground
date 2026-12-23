/** The text of a commit message: what is cleaned from it, and the lines at its end. */
export type Cleanup = "strip" | "whitespace" | "verbatim" | "scissors";

export const SCISSORS = "# ------------------------ >8 ------------------------";

export const cleanMessage = (text: string, how: Cleanup): string => {
  if (how === "verbatim") return text;
  if (how === "scissors" || text.includes(SCISSORS)) text = text.split(SCISSORS)[0];
  const kept = text.split("\n").filter((l) => how !== "strip" || !l.startsWith("#")).map((l) => l.trimEnd()).join("\n");
  const clean = kept.replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
  return clean ? `${clean}\n` : "";
};

/** Add "Name: value" lines after the last paragraph, or to it when it has some already. */
export const withTrailer = (message: string, trailer: string): string => {
  const text = message.replace(/\n+$/, "");
  const last = text.split("\n\n").pop()!.split("\n");
  const isBlock = text.includes("\n\n") && last.every((l) => /^[\w-]+: |^\(cherry picked from/.test(l));
  if (isBlock && last[last.length - 1] === trailer) return `${text}\n`;
  return `${text}${isBlock ? "\n" : "\n\n"}${trailer}\n`;
};
