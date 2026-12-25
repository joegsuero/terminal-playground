/** The computer of an embedded SQL terminal. Only the page for iframes has it: see COMPUTERS. */
import { startServer } from "@/components/Terminal/postgres";
import { createSqlHost } from "@/lib/pg/host";
import { SqlSession } from "@/lib/SqlSession";
import { HOME } from "@/lib/vfs";
import type { Computer } from "./environments";

export const openSql = (): Computer => {
  const vfs = createSqlHost();
  const server = startServer();
  return { vfs, folder: HOME, createSession: () => new SqlSession(vfs, server), close: () => void server.close() };
};
