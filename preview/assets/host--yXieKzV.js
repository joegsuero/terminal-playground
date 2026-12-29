import{a as n,b as i}from"./accounts-BquuVNUJ.js";import{c as d,a as l,n as a,H as s,V as c}from"./ansi-Cc2pHwcp.js";import{S as p}from"./shop-DstbFMZR.js";import"./access-B8CMNNvz.js";import"./process-CYi8NCX9.js";const m="sql-playground",t="/var/lib/postgresql",S=`# ~/.bashrc: executed by bash(1) for non-login shells.

# Where psql, createdb and pg_dump go when they are not told.
export PGUSER=postgres
export PGDATABASE=${p}
# Wide tables are not folded: move with the arrows, and leave with q.
export PSQL_PAGER="less -S"
`,h=`name,country,since
Finca El Mirador,Colombia,2019-03-01
Sidama Growers,Ethiopia,2020-07-15
Santos Trading,Brazil,2018-11-20
Uji Tea House,Japan,2021-02-10
Nordic Steel,Sweden,2022-05-05
`,P=()=>{const o=d(m);o[s]=[l("data"),a(".bashrc",S)],o[`${s}/data`]=[a("suppliers.csv",h)];for(const r of["Documents","Downloads"])delete o[`${s}/${r}`];const e=new c(o);return n(e,"postgres",116),i(e,{name:"postgres",uid:113,gid:116,comment:"PostgreSQL administrator,,,",home:t,shell:"/bin/bash"}),e.mkdir(t,!0),e.chown(t,"postgres","postgres"),e};export{m as SQL_HOSTNAME,P as createSqlHost};
