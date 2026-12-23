/** The files of /dev: what they give when they are read and do with what they get. */
import { fromBytes, zeros } from "./bytes";

/** What each is, as `ls -l` shows it: its kind and the numbers of its driver. */
export const DEVICES: Record<string, { mode: string; numbers: string; group?: string }> = {
  null: { mode: "crw-rw-rw-", numbers: "1, 3" },
  zero: { mode: "crw-rw-rw-", numbers: "1, 5" },
  full: { mode: "crw-rw-rw-", numbers: "1, 7" },
  random: { mode: "crw-rw-rw-", numbers: "1, 8" },
  urandom: { mode: "crw-rw-rw-", numbers: "1, 9" },
  tty: { mode: "crw-rw-rw-", numbers: "5, 0", group: "tty" },
  console: { mode: "crw--w----", numbers: "5, 1", group: "tty" },
  ptmx: { mode: "crw-rw-rw-", numbers: "5, 2", group: "tty" },
  sda: { mode: "brw-rw----", numbers: "8, 0", group: "disk" },
  sda1: { mode: "brw-rw----", numbers: "8, 1", group: "disk" },
  sda2: { mode: "brw-rw----", numbers: "8, 2", group: "disk" },
};

/** Those that never end: a reader takes as much as it wants. */
export const isEndless = (device: string) => ["zero", "full", "random", "urandom"].includes(device);

/** "1, 3": which driver it is for, and which of its devices. */
export const deviceNumbers = (device: string): string => DEVICES[device]?.numbers ?? `136, ${device.replace("pts/", "")}`;

export const isTerminal = (device: string) => device === "tty" || device === "console" || device.startsWith("pts/");

/** What a reader that wants everything gets of a device that never ends. */
const ENOUGH = 1 << 18;

const random = (bytes: number): string => {
  const list = new Uint8Array(bytes);
  // The generator gives at most 64 KiB at a time.
  for (let i = 0; i < bytes; i += 65_536) crypto.getRandomValues(list.subarray(i, Math.min(bytes, i + 65_536)));
  return fromBytes(list);
};

/** What comes out of a device that is not a terminal. */
export const readDevice = (device: string, bytes = ENOUGH): string => {
  if (device === "zero" || device === "full") return zeros(bytes);
  if (device === "random" || device === "urandom") return random(bytes);
  return "";
};
