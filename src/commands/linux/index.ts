import { help, history, man, which } from "./help";
import { clear } from "./clear";
import { pwd } from "./pwd";
import { ls } from "./ls";
import { cd } from "./cd";
import { diff } from "./diff";
import { du, find } from "./find";
import { grep } from "./grep";
import { tail } from "./tail";
import { ps } from "./ps";
import { top } from "./top";
import { df } from "./df";
import { free } from "./free";
import { uname } from "./uname";
import { date } from "./date";
import { uptime } from "./uptime";
import { wget } from "./wget";
import { curl } from "./curl";
import { file } from "./file";
import { tar } from "./tar";
import { gunzip, gzip, unzip, zip } from "./compress";
import { ping } from "./ping";
import { traceroute } from "./traceroute";
import { nano, vim } from "./editors";
import { echo, printf, seq } from "./print";
import { cat, cut, head, nl, paste, rev, sort, tac, tee, tr, uniq, wc } from "./text";
import { env, printenv } from "./env";
import { chgrp, chmod, chown, cp, mkdir, mv, rm, rmdir, touch, umask } from "./manage";
import { groupadd, groups, id, su, sudo, useradd, userdel, usermod, whoami } from "./users";
import { ssh, scp } from "./ssh";
import { alias, unalias } from "./alias";
import { bash, sh } from "./bash";
import { kill } from "./kill";
import { sed } from "./sed";
import { jobList } from "./jobs";
import { tree } from "./tree";
import { xargs } from "./xargs";
import { awk } from "./awk";
import { basename, dirname, stat, sleep } from "./misc";
import { Command } from "@/types/types";

export const commands: Record<string, Command> = {
  help: help,
  clear: clear,
  pwd: pwd,
  ls: ls,
  cd: cd,
  mkdir: mkdir,
  touch: touch,
  cat: cat,
  rm: rm,
  cp: cp,
  mv: mv,
  find: find,
  grep: grep,
  head: head,
  tail: tail,
  wc: wc,
  ps: ps,
  top: top,
  df: df,
  free: free,
  uname: uname,
  whoami: whoami,
  date: date,
  uptime: uptime,
  echo: echo,
  printf: printf,
  chmod: chmod,
  chown: chown,
  chgrp: chgrp,
  umask: umask,
  sudo: sudo,
  su: su,
  id: id,
  groups: groups,
  useradd: useradd,
  userdel: userdel,
  usermod: usermod,
  groupadd: groupadd,
  rmdir: rmdir,
  wget: wget,
  curl: curl,
  history: history,
  man: man,
  which: which,
  file: file,
  tar: tar,
  gzip: gzip,
  gunzip: gunzip,
  zip: zip,
  unzip: unzip,
  sort: sort,
  ping: ping,
  traceroute: traceroute,
  vim: vim,
  vi: vim,
  nano: nano,
  env: env,
  printenv: printenv,
  ssh: ssh,
  scp: scp,
  bash: bash,
  sh: sh,
  alias: alias,
  unalias: unalias,
  du: du,
  kill: kill,
  sed: sed,
  uniq: uniq,
  cut: cut,
  tr: tr,
  jobs: jobList,
  seq: seq,
  tree: tree,
  tee: tee,
  tac: tac,
  rev: rev,
  nl: nl,
  paste: paste,
  xargs: xargs,
  awk: awk,
  basename: basename,
  dirname: dirname,
  stat: stat,
  diff: diff,
  sleep: sleep,
};
