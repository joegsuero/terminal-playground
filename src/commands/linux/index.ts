import { apropos, help, history, man, whatis, which } from "./help";
import { clear } from "./clear";
import { pwd } from "./pwd";
import { ls } from "./ls";
import { cd } from "./cd";
import { diff } from "./diff";
import { du, find } from "./find";
import { egrep, fgrep, grep } from "./grep";
import { tail } from "./tail";
import { free, vmstat } from "./memory";
import { ps } from "./ps";
import { running } from "./running";
import { holders } from "./holders";
import { system } from "./system";
import { rsync } from "./rsync";
import { scripting } from "./openssl";
import { date } from "./date";
import { wget } from "./wget";
import { curl } from "./curl";
import { file } from "./file";
import { tar } from "./tar";
import { compressors, unzip, zip } from "./compress";
import { getent, hostname, netstat, networkTools, nslookup, ss } from "./net";
import { sshKeygen } from "./keys";
import { ping } from "./ping";
import { traceroute } from "./traceroute";
import { nano, vim } from "./editors";
import { less, more, watch } from "./pagers";
import { echo, printf, seq } from "./print";
import { cat, cut, head, nl, paste, rev, sort, tac, tee, tr, uniq, wc } from "./text";
import { env, printenv } from "./env";
import { chgrp, chmod, chown, cp, mkdir, mv, rm, rmdir, touch, umask } from "./manage";
import { groups, id, last, users, w, who, whoami } from "./users";
import { addgroup, adduser, chage, delgroup, deluser, gpasswd, groupadd, groupdel, passwd, useradd, userdel, usermod } from "./accounts";
import { crontab, runParts } from "./cron";
import { su, sudo, visudo } from "./sudo";
import { ssh, scp } from "./ssh";
import { alias, unalias } from "./alias";
import { bash, sh } from "./bash";
import { sed } from "./sed";
import { htop, kill, pgrep, pkill, top, uptime } from "./processes";
import { tree } from "./tree";
import { xargs } from "./xargs";
import { awk } from "./awk";
import { ln, readlink, realpath, unlink } from "./links";
import { basename, dirname, stat, sleep } from "./misc";
import { checksums } from "./checksums";
import { patch } from "./patch";
import { pieces } from "./pieces";
import { columns } from "./columns";
import { encoders } from "./encode";
import { fileops } from "./fileops";
import { numbers } from "./numbers";
import { jq } from "./jq";
import { bc } from "./bc";
import { journalctl, logger } from "./journal";
import { service, systemctl } from "./systemctl";
import { aptCache, aptCommand, aptGet, dpkg } from "./packages";
import { cowsay, cowthink, figlet, fortune, lolcat, sl } from "./games";
import { nginx } from "@/commands/docker/nginx";
import { Command } from "@/types/types";

import { git } from "../git";
import { gitPrompt } from "../git/prompt";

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
  free: free,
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
  groupdel,
  adduser,
  deluser,
  addgroup,
  delgroup,
  gpasswd,
  passwd,
  chage,
  visudo,
  who,
  w,
  last,
  users,
  crontab,
  "run-parts": runParts,
  rmdir: rmdir,
  wget: wget,
  curl: curl,
  history: history,
  man: man,
  which: which,
  file: file,
  tar: tar,
  ...compressors,
  zip: zip,
  unzip: unzip,
  sort: sort,
  hostname: hostname,
  getent: getent,
  nslookup: nslookup,
  ss: ss,
  netstat: netstat,
  ping: ping,
  traceroute: traceroute,
  vim: vim,
  vi: vim,
  nano: nano,
  less,
  more,
  watch,
  htop,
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
  pgrep: pgrep,
  pkill: pkill,
  sed: sed,
  uniq: uniq,
  cut: cut,
  tr: tr,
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
  ...checksums,
  patch,
  ...pieces,
  ...columns,
  ...encoders,
  ...fileops,
  ...numbers,
  jq,
  bc,
  vmstat,
  ...running,
  ...holders,
  ...system,
  rsync,
  ...scripting,
  whatis,
  apropos,
  ...networkTools,
  "ssh-keygen": sshKeygen,
  ln,
  readlink,
  realpath,
  unlink,
  nginx,
  systemctl,
  service,
  journalctl,
  logger,
  apt: aptCommand,
  "apt-get": aptGet,
  "apt-cache": aptCache,
  dpkg,
  cowsay,
  cowthink,
  figlet,
  fortune,
  lolcat,
  sl,
  egrep,
  fgrep,
  git: git,
  __git_ps1: gitPrompt,
};
