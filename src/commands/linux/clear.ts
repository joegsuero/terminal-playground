import { Command } from "@/types/types";
import { text } from "./util";

export const clear: Command = {
  name: "clear",
  description: "Clear the screen",
  // Move to the top left corner, erase everything.
  execute: () => text("\x1b[H\x1b[2J\x1b[3J"),
};
