/** Manual pages: JSON and calculations. */
import type { Manual } from "../manual";

export const dataPages: Record<string, Manual> = {
  jq: {
    synopsis: "jq [OPTION]... FILTER [FILE]...",
    options: [
      [".name, .[0], .[]", "a field, an element, every element"], ["A | B, A, B", "one after another; both"], ["select(COND)", "only what meets a condition"], ["map(F), sort_by(F), group_by(F)", "about whole lists"],
      ["length, keys, add, unique, to_entries", "and many more"], ["{name, n: .age}, [ ... ]", "build objects and lists"], ['"\\(.a) and \\(.b)"', "values inside a text"], ["A // B", "B when A is missing"], [".a = 1, .a |= F, del(.a)", "change it"],
      ["-r", "texts without quotes"], ["-c", "each result in one line"], ["-s", "read all the inputs into one list"], ["-n", "do not read any input"], ["-S", "sort the keys"], ["-e", "exit status 1 if the result is false or null"],
      ["-R", "the input is plain text, line by line"], ["-j", "like -r, with no line breaks"], ["--arg NAME TEXT", "make $NAME, a text"], ["--argjson NAME JSON", "make $NAME, any value"], ["--slurpfile NAME FILE", "make $NAME with what a file holds"], ["-f FILE", "read the filter from a file"], ["--tab, --indent N", "how to indent"],
    ],
    examples: [
      ["curl -s http://httpbin.org/json | jq .", "make JSON readable"], ["jq '.users[].name' users.json", "one field of every element"], ["jq -r '.[] | [.id, .name] | @csv' list.json", "a table"],
      ["jq '.version = \"2.0\"' package.json > new.json", "change a value; it never writes over the file"], ["jq -s 'map(.ms) | add / length' log.json", "an average"],
    ],
  },
  bc: {
    synopsis: "bc [-l] [-q] [FILE]...",
    options: [["-l", "20 decimals, and s, c, a, l, e: sine, cosine, arctangent, logarithm, e^x"], ["-q", "without the welcome"], ["scale=N", "how many decimals a division gives (0)"], ["ibase=N, obase=N", "base of the numbers you type, and of the results"], ["sqrt(X), length(X)", "functions"], ["if, while, for, define", "it is a whole language"]],
    examples: [["echo '10 / 3' | bc", "3: whole numbers unless you set scale"], ["echo 'scale=2; 10 / 3' | bc", "3.33"], ["echo 'obase=2; 10' | bc", "1010"], ["bc -l", "type operations; quit or Ctrl+D leaves"]],
  },
};
