/** The computer of the SQL terminal: a small Linux beside a PostgreSQL server. */
import { createInitialData, FileSystemData, HOME, newDirectory, newFile, VirtualFileSystem } from "../vfs";
import { SHOP } from "./shop";

export const SQL_HOSTNAME = "sql-playground";

const BASHRC = `# ~/.bashrc: executed by bash(1) for non-login shells.

# Where psql, createdb and pg_dump go when they are not told.
export PGUSER=postgres
export PGDATABASE=${SHOP}
# Wide tables are not folded: move with the arrows, and leave with q.
export PSQL_PAGER="less -S"
`;

/** Something to import: suppliers of the shop. */
const SUPPLIERS = `name,country,since
Finca El Mirador,Colombia,2019-03-01
Sidama Growers,Ethiopia,2020-07-15
Santos Trading,Brazil,2018-11-20
Uji Tea House,Japan,2021-02-10
Nordic Steel,Sweden,2022-05-05
`;

export const createSqlHost = (): VirtualFileSystem => {
  const data: FileSystemData = createInitialData(SQL_HOSTNAME);
  data[HOME] = [newDirectory("data"), newFile(".bashrc", BASHRC)];
  data[`${HOME}/data`] = [newFile("suppliers.csv", SUPPLIERS)];
  for (const dir of ["Documents", "Downloads"]) delete data[`${HOME}/${dir}`];
  return new VirtualFileSystem(data);
};
