/** The files a page puts in an embedded terminal before anyone types. */
import { HOME, newFile, VirtualFileSystem } from "@/lib/vfs";

/** Where each file goes, from the folder the terminal opens in or from "/", and what it says. */
export type StartFile = [path: string, content: string];

/** The path without `.` and `..`: "../a" from /home/user is /home/a. */
const absolute = (path: string, folder: string): string => {
  const parts: string[] = [];
  const from = path.startsWith("~/") ? HOME + path.slice(1) : path.startsWith("/") ? path : `${folder}/${path}`;
  for (const part of from.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`;
};

/**
 * Put them there, and take away what the playground leaves in that folder for
 * its own visitors: `ls` shows what the author of the page wrote and nothing
 * else. Hidden files stay, since programs need theirs (~/.kube, ~/.bashrc).
 */
export const placeFiles = (vfs: VirtualFileSystem, folder: string, files: StartFile[]): void => {
  if (files.length === 0) return;
  for (const { name } of vfs.list(folder)) if (!name.startsWith(".")) vfs.remove(`${folder}/${name}`, true);
  for (const [path, content] of files) {
    const at = absolute(path, folder);
    if (path.endsWith("/")) {
      vfs.mkdir(at, true);
      continue;
    }
    const slash = at.lastIndexOf("/");
    const above = at.slice(0, slash) || "/";
    // Nothing goes over a folder, nor inside of a file.
    if (vfs.isDir(at) || !(vfs.isDir(above) || vfs.mkdir(above, true))) continue;
    vfs.put(at, newFile(at.slice(slash + 1), content, "user", content.startsWith("#!") ? "-rwxr-xr-x" : "-rw-r--r--"));
  }
};
