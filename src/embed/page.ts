/** The page an iframe loads: one terminal, as its address asks (url.ts). */
import { COMPUTERS } from "./environments";
import { mountTerminal } from "./terminal";
import { readAddress } from "./url";

const root = document.getElementById("root")!;
const asked = readAddress(location.search, location.hash);

if ("problem" in asked) {
  // For whoever is writing the page: with another terminal they might not notice.
  const text = root.appendChild(document.createElement("p"));
  text.className = "problem";
  text.textContent = asked.problem;
} else {
  const open = { ...COMPUTERS, sql: () => import("./sql").then((m) => m.openSql()) }[asked.env];
  mountTerminal(root, { ...asked, open, link: { text: "Terminal Playground", href: import.meta.env.BASE_URL } });
}

// What is after the # can change without the page loading again.
window.addEventListener("hashchange", () => location.reload());
