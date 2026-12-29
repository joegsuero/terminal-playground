var Tt=Object.defineProperty;var Rt=(n,e,t)=>e in n?Tt(n,e,{enumerable:!0,configurable:!0,writable:!0,value:t}):n[e]=t;var f=(n,e,t)=>Rt(n,typeof e!="symbol"?e+"":e,t);import{D as pt,I as mt,S as At,E as Je}from"./ShellSession-BmNqPp9e.js";import{p as dt,c as St,a as Nt}from"./lazy-C2-uScrD.js";import{P as Se,C as ke,L as ut}from"./server-CLGkiz3p.js";import{C as fn,r as x,k as he,I as en,s as V,g as Be,S as Ot,l as It,w as _t}from"./process-CYi8NCX9.js";import{f as Lt,o as hn,c as Cn}from"./regex-CsDBemYb.js";import{w as Dn,h as gt,a as nn}from"./frame-DmijvqYP.js";import{p as ft,S as tn,I as ht}from"./syntax-JRXbc75d.js";import{A as M}from"./ansi-Cc2pHwcp.js";import{SQL_HOSTNAME as Ct}from"./host--yXieKzV.js";import"./access-B8CMNNvz.js";import"./accounts-BquuVNUJ.js";import"./shop-DstbFMZR.js";const Un=n=>{const e=`'${n.replace(/'/g,"''").replace(/\\/g,"\\\\")}'`;return n.includes("\\")?` E${e}`:e},be=n=>`"${n.replace(/"/g,'""')}"`,je=/^:(?:\{\?([\w\u0080-\uffff]+)\}|(['"]?)([\w\u0080-\uffff]+)\2)/,Ye=(n,e)=>{const t=n.match(je);if(!t)return null;const[a,o,i,r]=t;if(o)return{name:o,length:a.length,value:e(o)===void 0?"FALSE":"TRUE",quoted:!1};const s=e(r);return s===void 0?null:{name:r,length:a.length,value:i==="'"?Un(s):i?be(s):s,quoted:i!==""}},Dt=/^[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*/,an=/^\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/;class Ut{constructor(){f(this,"state","sql");f(this,"tag","");f(this,"depth",0);f(this,"parens",0);f(this,"begins",0);f(this,"words",[])}reset(){this.state="sql",this.parens=this.begins=this.depth=0,this.words=[]}get inQuote(){return this.state!=="sql"}prompt(e){return this.state!=="sql"?this.state==="e'"?"'":this.state:this.parens>0?"(":this.begins>0||!e?"-":"="}scan(e,t,a,o){var E,l,c;let i=t,r;const s=T=>{a.text+=e.slice(i,i+T),i+=T};for(;i<e.length;){const T=e.slice(i);if(this.state==="*"){const m=T.search(/\/\*|\*\//);m===-1?s(T.length):(this.depth+=T[m]==="/"?1:-1,s(m+2),this.depth===0&&(this.state="sql"));continue}if(this.state==="$"){const m=T.indexOf(this.tag);s(m===-1?T.length:m+this.tag.length),m!==-1&&(this.state="sql");continue}if(this.state!=="sql"){const m=this.state==='"'?/^(?:[^"]|"")*/:this.state==="'"?/^(?:[^']|'')*/:/^(?:[^'\\]|''|\\[^]|\\$)*/;s(T.match(m)[0].length),i<e.length&&(s(1),this.state="sql");continue}const R=T[0],p=(E=T.match(/^(?:\s+|--.*)/))==null?void 0:E[0];if(p)a.text?s(p.length):i+=p.length;else if(T.startsWith("/*"))this.state="*",this.depth=1,s(2);else if(R==="'"||R==='"'){const m=R==="'"&&/(?:^|[^\w$])[eE]$/.test(a.text);this.state=m?"e'":R,s(1)}else if(R==="$"&&an.test(T))this.tag=T.match(an)[0],this.state="$",s(this.tag.length);else if(R==="("||R===")")this.parens=Math.max(0,this.parens+(R==="("?1:-1)),s(1);else{if(R===";"&&this.parens===0&&this.begins===0)return this.words=[],s(1),{stop:"semicolon",at:i,line:e};if(R==="\\"){if(T[1]!==";"&&T[1]!==":")return{stop:"backslash",at:i+1,line:e};a.text+=T[1],i+=2}else if(T.startsWith("::")||T.startsWith(":="))s(2);else if(R===":"){const m=Ye(T,N=>(r==null?void 0:r.name)===N&&e.length-i>r.left?void 0:o(N));m?m.quoted?(a.text+=m.value,i+=m.length):(e=e.slice(0,i)+m.value+e.slice(i+m.length),r={name:m.name,left:e.length-i-m.value.length}):s(((l=T.match(je))==null?void 0:l[0].length)??1)}else{const m=(c=T.match(Dt))==null?void 0:c[0];m&&this.countWord(m.toLowerCase()),s((m==null?void 0:m.length)??T.match(/^(?:\d[\w.]*|[^])/)[0].length)}}}return{stop:"end",at:i,line:e}}countWord(e){this.words.push(e);const[t,a,o,i]=this.words,r=s=>s==="function"||s==="procedure";t!=="create"||!(r(a)||a==="or"&&o==="replace"&&r(i))||this.parens>0||(e==="begin"?this.begins++:e==="case"&&this.begins>0?this.begins++:e==="end"&&this.begins>0&&this.begins--)}}const bt=(n,e)=>{const t=n.slice(e).match(/^[^\s\\]*/)[0];return{name:t,at:e+t.length}},yt={n:`
`,t:"	",b:"\b",r:"\r",f:"\f"},Pt=n=>n.replace(/''|\\(?:([0-7]{1,3})|x([0-9A-Fa-f]{1,2})|([^]))/g,(e,t,a,o)=>e==="''"?"'":t?String.fromCharCode(parseInt(t,8)):a?String.fromCharCode(parseInt(a,16)):yt[o]??o);class wt{constructor(e,t,a,o,i){f(this,"broken",!1);this.line=e,this.at=t,this.lookup=a,this.shell=o,this.complain=i}skipSpace(){for(;/\s/.test(this.line[this.at]??"");)this.at++}next(e="plain"){var o;if(this.skipSpace(),this.at>=this.line.length||this.line[this.at]==="\\")return null;let t="",a=!1;for(;this.at<this.line.length;){const i=this.line.slice(this.at),r=i[0];if(/[\s\\]/.test(r))break;if(r==="'"||r==="`"){const s=i.match(r==="'"?/^'((?:[^'\\]|''|\\[^])*)'/:/^`([^`]*)`/);if(!s)return this.unterminated();t+=r==="'"?Pt(s[1]):this.shell(this.variables(s[1])).replace(/\n$/,""),a=!0,this.at+=s[0].length}else if(r==='"'){const s=i.match(/^"((?:[^"]|"")*)"/);if(!s)return this.unterminated();t+=e==="name"?s[1].replace(/""/g,'"'):s[0],a=!0,this.at+=s[0].length}else if(r===":"){const s=Ye(i,this.lookup),E=(s==null?void 0:s.length)??((o=i.match(je))==null?void 0:o[0].length)??1;t+=s?s.value:i.slice(0,E),this.at+=E}else{const s=i.match(/^[^\s\\'"`:]+/)[0];t+=e==="name"?s.toLowerCase():s,this.at+=s.length}}return{text:t,quoted:a}}unterminated(){return this.broken=!0,this.complain("unterminated quoted string"),this.at=this.line.length,null}variables(e){return e.replace(/:(?:'[\w]+'|"[\w]+"|[\w]+)/g,t=>{var a;return((a=Ye(t,this.lookup))==null?void 0:a.value)??t})}text(e="plain"){var t;return(t=this.next(e))==null?void 0:t.text}all(e="plain"){const t=[];for(let a=this.text(e);a!==void 0;a=this.text(e))t.push(a);return t}whole(e=!1){this.skipSpace();const t=this.line.slice(this.at).trimEnd();return this.at=this.line.length,e?this.variables(t):t}file(){return this.skipSpace(),this.line[this.at]==="|"?this.whole():this.text()}finish(){const e=this.all();return this.line.startsWith("\\\\",this.at)&&(this.at+=2),e}}const Mt=n=>{const e=n.match(/^\s*((?:binary\s+)?(?:\((?:[^()']|'(?:[^']|'')*'|\((?:[^()']|'(?:[^']|'')*'|\([^()]*\))*\))*\)|(?:"(?:[^"]|"")*"|[^\s("]+)(?:\s*\([^)]*\))?))\s+(from|to)\s+(?:(program)\s+)?('(?:[^']|'')*'|\S+)\s*([^]*)$/i);if(!e)return null;const[,t,a,o,i,r]=e,s=i.startsWith("'");return{what:t,from:a.toLowerCase()==="from",file:s?i.slice(1,-1).replace(/''/g,"'"):i,quoted:s,program:o!==void 0,rest:r.replace(/;\s*$/,"")}};function*Ft(n,e){if(!e)return n.fail("\\copy: arguments required");const t=Mt(e.replace(/;\s*$/,""));if(!t){const N=e.trim().split(/\s+/).pop();return n.fail(/\s(?:from|to)\s*$/i.test(e)||!/\s/.test(e.trim())?"\\copy: parse error at end of line":`\\copy: parse error at "${N}"`)}const{what:a,from:o,file:i,quoted:r,program:s,rest:E}=t,{shell:l}=n,c=!r&&!s&&/^p?std(?:in|out)$/i.test(i),T=`COPY ${a} ${o?"FROM STDIN":"TO STDOUT"}${E?` ${E}`:""}`;if(c)return yield*n.send(T);if(!o){const N=s?null:l.openForWrite(i,!1);if(N)return n.fail(`${i}: ${N}`);const _=yield*n.exec(T);if(!_)return!1;const[I]=_.results;return I.error?(n.report(I.error,T),!1):(s||l.append(l.resolvePath(i),I.copied??""),n.tell(I.tag),s&&(yield*n.runShell(i,I.copied??"")),!0)}let R;if(s){const N=new fn(n.io.out);yield*n.runShell(i,"",N),R=N.text}else{const N=l.readForRedirect(i);if("error"in N)return n.fail(N.error==="Is a directory"?`${i}: cannot copy from/to a directory`:`${i}: ${N.error}`);R=N.content}const p=yield*n.exec(T,R);if(!p)return!1;const[m]=p.results;for(const N of m.notices)n.report(N,T);return m.error?n.report(m.error,T):n.tell(m.tag),m.error===void 0}const vt=`
SELECT 'relation', n.nspname, c.relname, c.relkind::text, pg_catalog.pg_table_is_visible(c.oid)::text,
  (SELECT string_agg(a.attname, E'\\n' ORDER BY a.attnum) FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped)
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'v', 'm', 'i', 'S', 'p', 'f') AND n.nspname !~ '^pg_toast' AND n.nspname <> 'information_schema'
UNION ALL SELECT 'database', NULL, datname, NULL, NULL, NULL FROM pg_catalog.pg_database WHERE datallowconn
UNION ALL SELECT 'role', NULL, rolname, NULL, NULL, NULL FROM pg_catalog.pg_roles
UNION ALL SELECT 'schema', NULL, nspname, NULL, NULL, NULL FROM pg_catalog.pg_namespace WHERE nspname !~ '^pg_(toast|temp)'
UNION ALL SELECT DISTINCT 'function', n.nspname, p.proname, NULL, NULL, NULL FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
ORDER BY 1, 3`;class $t{constructor(){f(this,"relations",[]);f(this,"names",{database:[],role:[],schema:[],function:[]})}async refresh(e){const t=await e.rows(vt).catch(()=>null);if(t){this.relations=t.filter(a=>a[0]==="relation").map(([,a,o,i,r,s])=>({schema:a,name:o,kind:i,visible:r==="true",columns:(s==null?void 0:s.split(`
`))??[]}));for(const a of Object.keys(this.names))this.names[a]=t.filter(o=>o[0]===a).map(o=>o[2])}}}const fe=["aligned","csv","html","unaligned","wrapped"],Ht=["asciidoc","latex","latex-longtable","troff-ms"],xt={format:"aligned",border:1,expanded:"off",linestyle:"ascii",null:"",fieldsep:"|",recordsep:`
`,csvFieldsep:",",tuplesOnly:!1,footer:!0,columns:0},Gt=/^[\x20-\x7e]*$/,Wt=/[\p{Mn}\p{Me}\u200b-\u200d\u2060\ufeff]/u,bn=n=>Wt.test(n)?0:Dn(n),pe=n=>n.split(`
`).map(e=>{if(Gt.test(e))return{text:e,width:e.length};let t="",a=0;for(const o of e){const i=o.codePointAt(0);if(o==="	"){const r=8-a%8;t+=" ".repeat(r),a+=r}else if(i<32||i>=127&&i<160){const r=o==="\r"?"\\r":i<128?`\\x${i.toString(16).toUpperCase().padStart(2,"0")}`:`\\u${i.toString(16).toUpperCase().padStart(4,"0")}`;t+=r,a+=r.length}else t+=o,a+=bn(o)}return{text:t,width:a}}),me=n=>n.reduce((e,t)=>Math.max(e,t.width),0),yn=(n,e,t)=>{if(e===0&&n.width<=t)return n;let a=0,o="";for(const i of n.text.slice(e)){const r=bn(i);if(o&&a+r>t)break;o+=i,a+=r}return{text:o,width:a}},Z=["-","+","+","+"],Pn={ascii:{top:Z,middle:Z,bottom:Z,bar:"|",barNewline:"|",barWrap:"|",barBlank:"|",headerLeft:" ",headerRight:"+",newline:"+",wrapLeft:".",wrapRight:".",marksRight:!0},"old-ascii":{top:Z,middle:Z,bottom:Z,bar:"|",barNewline:":",barWrap:";",barBlank:" ",headerLeft:"+",headerRight:" ",newline:" ",wrapLeft:" ",wrapRight:" ",marksRight:!1},unicode:{top:["─","┌","┬","┐"],middle:["─","├","┼","┤"],bottom:["─","└","┴","┘"],bar:"│",barNewline:"│",barWrap:"│",barBlank:"│",headerLeft:" ",headerRight:"↵",newline:"↵",wrapLeft:"…",wrapRight:"…",marksRight:!0}},Y=n=>" ".repeat(Math.max(0,n)),we=n=>n.reduce((e,t)=>e+t,0),oe=(n,e)=>n.footers??(e.footer?[`(${n.rows.length} row${n.rows.length===1?"":"s"})`]:[]),Bt=(n,e,t)=>{const a=Pn[e.linestyle],o=Math.min(2,e.border),i=n.headers.length,r=n.headers.map(pe),s=n.rows.map(I=>I.map(A=>pe(A??e.null))),E=r.map(me),l=s.map(I=>I.map(me)),c=E.map((I,A)=>l.reduce((d,u)=>Math.max(d,u[A]),I)),T=[...c],R=o===0?i:o===1?i*3-(i>0?1:0):i*3+1;let p=R+we(T);const m=R+we(E);if(e.format==="wrapped"&&t>0&&t>=m){const I=c.map((A,d)=>s.length?Math.floor(we(l.map(u=>u[d]))/s.length):0);for(;p>t;){let A=-1,d=0;for(let u=0;u<i;u++){const O=I[u]&&T[u]>E[u]?T[u]/I[u]+c[u]*.01:0;O>d&&([A,d]=[u,O])}if(A===-1)break;T[A]--,p--}}if(e.expanded==="auto"&&t>0&&(t<m||t<p))return wn(n,e,t);const N=([I,A,d,u])=>(o===2?A+I:o===1?I:"")+T.map(O=>I.repeat(O)).join(o===0?" ":I+d+I)+(o===2?I+u:o===1?I:""),_=[];if(!e.tuplesOnly){n.title&&_.push(Y(Math.floor((p-me(pe(n.title)))/2))+n.title),o===2&&_.push(N(a.top));const I=Math.max(0,...r.map(A=>A.length));for(let A=0;A<I;A++){let d=o===2?a.bar:"";r.forEach((u,O)=>{var S;(o!==0||!a.marksRight&&O>0)&&(d+=A?a.headerLeft:" ");const L=T[O]-(((S=u[A])==null?void 0:S.width)??0);d+=u[A]?Y(Math.floor(L/2))+u[A].text+Y(Math.ceil(L/2)):Y(T[O]),(o!==0||a.marksRight)&&(d+=A+1<u.length?a.headerRight:" "),o!==0&&O<i-1&&(d+=a.bar)}),_.push(d+(o===2?a.bar:""))}_.push(N(a.middle))}for(const I of i>0?s:[]){const A=I.map(()=>({line:0,from:0,mark:""}));for(let d=!0;d;){d=!1;let u=o===2?a.bar:"";I.forEach((O,L)=>{const S=A[L],w=L===i-1,P=o===2||!w;o!==0&&(u+=S.mark==="wrap"?a.wrapLeft:" ");const y=O[S.line];let v=T[L];if(!y)P&&(u+=Y(T[L]));else{const $=yn(y,S.from,T[L]);v=Math.min($.width,T[L]),u+=(n.right[L]?Y(T[L]-v):"")+$.text,S.from+=$.text.length,S.from>=y.text.length&&(S.line++,S.from=0),O[S.line]&&(d=!0)}if(S.mark=O[S.line]?S.from?"wrap":S.line?"newline":"":"",!n.right[L]&&(P||S.mark)&&(u+=Y(T[L]-v)),S.mark?u+=S.mark==="wrap"?a.wrapRight:a.newline:P&&(u+=" "),o!==0&&!w){const $=A[L+1];u+=$.mark==="wrap"?a.barWrap:$.mark==="newline"?a.barNewline:I[L+1][$.line]?a.bar:a.barBlank}}),_.push(u+(o===2?a.bar:""))}}return o===2&&_.push(N(a.bottom)),e.tuplesOnly||_.push(...oe(n,e)),{text:_.map(I=>`${I}
`).join("")+`
`,width:p}},wn=(n,e,t)=>{var I;const a=Pn[e.linestyle],o=Math.min(2,e.border),i=e.linestyle==="old-ascii";if(n.rows.length===0)return{text:(e.tuplesOnly?[]:oe(n,e)).map(A=>`${A}
`).join("")+`
`,width:0};const r=n.headers.map(pe),s=n.rows.map(A=>A.map(d=>pe(d??e.null))),E=Math.max(0,...r.map(me)),l=r.some(A=>A.length>1);let c=s.reduce((A,d)=>Math.max(A,...d.map(me)),0),T=s.some(A=>A.some(d=>d.length>1)),R=o===0?1:o===1?3:7;o<2&&l&&i&&R++,o===0&&l&&!i&&R++;const p=o<2&&!i;T&&p&&R++;const m=e.tuplesOnly?0:[9,12,15][o]+String(s.length).length;for(;;){let A=Math.max(E+R+c,m);e.format==="wrapped"&&t>0&&(A=Math.min(A,Math.max(t,E+R+3,m)));const d=A-E-R;if(d>=c||T||!p){T||(T=d<c),c=d;break}T=!0,R++}const N=([A,d,u,O],L)=>{let S=o===2?d+A:o===1?A:"";const w=L?o===0?`* Record ${L}`:`[ RECORD ${L} ]`:"";S+=w;let P=w.length+(o===2?0:1);const y=o>0?A:" ",v=E+(o<2&&l&&i?1:0);return S+=y.repeat(Math.max(0,v-P)),P-=v,o>0?(P--<=0&&(S+=A),P--<=0&&(S+=u),P--<=0&&(S+=A)):P--<=0&&(S+=" "),S+=y.repeat(Math.max(0,c-Math.max(0,P))),S+(o===2?A+O:"")},_=[];return n.title&&!e.tuplesOnly&&_.push(n.title),s.forEach((A,d)=>{e.tuplesOnly?(d||o===2)&&_.push(N(d?a.middle:a.top,0)):_.push(N(d?a.middle:a.top,d+1)),A.forEach((u,O)=>{const L=r[O];let S=0,w=0,P=0;for(;S<L.length||w<u.length;){let y=o===2?a.bar:"";if(S<L.length?((o===2||l&&i)&&(y+=S?a.headerLeft:" "),y+=L[S].text+Y(E-L[S].width),S++,(o>0||l&&!i)&&(y+=S<L.length?a.headerRight:" ")):y+=Y(E+o+(o<2&&l&&i?1:0)+(o===0&&l&&!i?1:0)),o>0&&(y+=P?a.barWrap:w===0?a.bar:a.barNewline),w<u.length){y+=P?a.wrapLeft:" ";const v=yn(u[w],P,c);y+=v.text,P+=v.text.length;const $=o>1||T&&!i,Q=Y(c-v.width);P<u[w].text.length?$&&(y+=Q+a.wrapRight):(P=0,w++,w<u.length?y+=$?Q+a.newline:"":o>1&&(y+=`${Q} `)),o===2&&(y+=a.bar)}else o===2&&(y+=`${Y(c)}  ${a.bar}`);_.push(y)}})}),o===2&&_.push(N(a.bottom,0)),!e.tuplesOnly&&((I=n.footers)!=null&&I.length)&&_.push("",...n.footers),{text:_.map(A=>`${A}
`).join("")+`
`,width:E+R+c}},Yt=(n,e)=>{var r;const[t,a]=[e.fieldsep,e.recordsep],o=s=>s??e.null;if(e.expanded==="on"){const s=[];n.title&&!e.tuplesOnly&&s.push(n.title),n.rows.length===0&&!e.tuplesOnly&&s.push(...oe(n,e));const E=n.rows.map(l=>l.map((c,T)=>n.headers[T]+t+o(c)).join(a));return E.length>0&&s.push(E.join(a+a)),n.rows.length>0&&!e.tuplesOnly&&((r=n.footers)!=null&&r.length)&&s.push("",...n.footers),s.length===0?"":s.join(a)+`
`}const i=[...e.tuplesOnly?[]:[...n.title?[n.title]:[],n.headers.join(t)],...n.rows.map(s=>s.map(o).join(t)),...e.tuplesOnly?[]:oe(n,e)];return i.length===0?"":i.join(a)+`
`},Vt=(n,e)=>{const t=o=>{const i=o??e.null;return i.includes(e.csvFieldsep)||/["\r\n]/.test(i)||i==="\\."?`"${i.replace(/"/g,'""')}"`:i},a=o=>o.map(t).join(e.csvFieldsep)+`
`;return e.expanded==="on"?n.rows.map(o=>o.map((i,r)=>a([n.headers[r],i])).join("")).join(""):(e.tuplesOnly?"":a(n.headers))+n.rows.map(a).join("")},qt=(n,e)=>{const t=E=>E.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/\n/g,`<br />
`).replace(/^ +/gm,l=>"&nbsp;".repeat(l.length)),a=(E,l)=>`    <td align="${n.right[l]?"right":"left"}">${/^\s*$/.test(E??e.null)?"&nbsp; ":t(E??e.null)}</td>
`,o=`<table border="${e.border}"${e.tableattr?` ${e.tableattr}`:""}>
`,i=n.title&&!e.tuplesOnly?`  <caption>${t(n.title)}</caption>
`:"",r=E=>e.tuplesOnly||E.length===0?"":`<p>${E.map(l=>`${t(l)}<br />
`).join("")}</p>`;if(e.expanded==="on"){const E=n.rows.map((l,c)=>(e.tuplesOnly?`
  <tr><td colspan="2">&nbsp;</td></tr>
`:`
  <tr><td colspan="2" align="center">Record ${c+1}</td></tr>
`)+l.map((R,p)=>`  <tr valign="top">
    <th>${t(n.headers[p])}</th>
${a(R,p)}  </tr>
`).join(""));return`${o}${i}${E.join("")}</table>
${n.rows.length===0?r(oe(n,e)):r(n.footers??[])}
`}const s=e.tuplesOnly?"":`  <tr>
${n.headers.map(E=>`    <th align="center">${t(E)}</th>
`).join("")}  </tr>
`;return`${o}${i}${s}${n.rows.map(E=>`  <tr valign="top">
${E.map(a).join("")}  </tr>
`).join("")}</table>
${r(oe(n,e))}
`},Xt=(n,e,t=0)=>{const a=e.columns||t;return e.format==="unaligned"?{text:Yt(n,e),width:0}:e.format==="csv"?{text:Vt(n,e),width:0}:e.format==="html"?{text:qt(n,e),width:0}:e.expanded==="on"?wn(n,e,a):Bt(n,e,a)},_e=60,on=10,rn=(n,e)=>{const t=[...n],a=e-1;if(a<0||a>t.length)return"";let o=1,i=0,r=t.length;for(let T=0;T<t.length;T++)if(!(t[T]!==`
`&&t[T]!=="\r")){if(T>=a){r=T;break}(t[T]==="\r"||t[T-1]!=="\r")&&o++,i=T+1}const s=(T,R)=>t.slice(T,R).reduce((p,m)=>p+Dn(m),0);let[E,l]=[!1,!1];if(s(i,r)>_e)if(s(i,a)+on<=_e){for(;s(i,r)>_e;)r--;l=!0}else{for(;s(a,r)>on;)r--,l=!0;for(;s(i,r)>_e;)i++,E=!0}const c=`LINE ${o}: ${E?"...":""}`;return`${c}${t.slice(i,r).join("").replace(/\t/g," ")}${l?"...":""}
${" ".repeat(c.length+s(i,a))}^
`},Ce=(n,e,t="default",a="errors")=>{if(t==="sqlstate")return`${n.severity}:  ${n.code}
`;let o=`${n.severity}:  ${t==="verbose"?`${n.code}: `:""}${n.message}`;if(t==="terse")return`${o}${n.position?` at character ${n.position}`:n.internalPosition?` at character ${n.internalPosition}`:""}
`;o+=`
`,n.position?o+=rn(e,n.position):n.internalPosition&&n.internalQuery&&(o+=rn(n.internalQuery,n.internalPosition)),n.detail&&(o+=`DETAIL:  ${n.detail}
`),n.hint&&(o+=`HINT:  ${n.hint}
`),n.internalQuery&&(o+=`QUERY:  ${n.internalQuery}
`);const i=["ERROR","FATAL","PANIC"].includes(n.severity);if(n.where&&(a==="always"||a==="errors"&&i)&&(o+=`CONTEXT:  ${n.where}
`),t!=="verbose")return o;for(const[r,s]of[["SCHEMA NAME",n.schema],["TABLE NAME",n.table],["COLUMN NAME",n.column],["DATATYPE NAME",n.dataType],["CONSTRAINT NAME",n.constraint]])s&&(o+=`${r}:  ${s}
`);return n.file||n.routine?`${o}LOCATION:  ${n.routine}, ${n.file}:${n.line}
`:o},De="16.16",Mn=n=>{const[e,t]=n.split(".");return String(Number(e)*1e4+(Number(t)||0))},kt=[["true",!0],["false",!1],["yes",!0],["no",!1],["on",!0],["off",!1],["1",!0],["0",!1]],ie=n=>{var t;const e=n.toLowerCase();return e===""||e==="o"||(t=kt.find(([a])=>a.startsWith(e)))==null?void 0:t[1]},j=n=>n?"on":"off",sn=(...n)=>[...n,"on","off"],se={AUTOCOMMIT:{kind:"bool",initial:"on"},COMP_KEYWORD_CASE:{kind:["lower","upper","preserve-lower","preserve-upper"],initial:"preserve-upper"},ECHO:{kind:["none","errors","queries","all"],initial:"none"},ECHO_HIDDEN:{kind:sn("noexec"),initial:"off"},FETCH_COUNT:{kind:"number",initial:"0"},HIDE_TABLEAM:{kind:"bool",initial:"off"},HIDE_TOAST_COMPRESSION:{kind:"bool",initial:"off"},HISTCONTROL:{kind:["none","ignorespace","ignoredups","ignoreboth"],initial:"none"},HISTSIZE:{kind:"number",initial:"500"},IGNOREEOF:{kind:"number",initial:"0"},ON_ERROR_ROLLBACK:{kind:sn("interactive"),initial:"off"},ON_ERROR_STOP:{kind:"bool",initial:"off"},QUIET:{kind:"bool",initial:"off"},SHOW_ALL_RESULTS:{kind:"bool",initial:"on"},SHOW_CONTEXT:{kind:["never","errors","always"],initial:"errors"},SINGLELINE:{kind:"bool",initial:"off"},SINGLESTEP:{kind:"bool",initial:"off"},VERBOSITY:{kind:["default","verbose","terse","sqlstate"],initial:"default"}},jt={ECHO_HIDDEN:["on","off","noexec"],ON_ERROR_ROLLBACK:["on","off","interactive"]};class Kt{constructor(){f(this,"values",new Map([...Object.entries(se).map(([e,{initial:t}])=>[e,t]),["PROMPT1","%/%R%x%# "],["PROMPT2","%/%R%x%# "],["PROMPT3",">> "],["VERSION_NAME",De],["VERSION_NUM",Mn(De)],["LAST_ERROR_MESSAGE",""],["LAST_ERROR_SQLSTATE","00000"]]));f(this,"get",e=>this.values.get(e))}is(e){return this.values.get(e)==="on"}set(e,t){if(!/^[\w\u0080-\uffff]+$/.test(e))return`invalid variable name: "${e}"`;const a=se[e];if(a){const{kind:o}=a;if(o==="number"){if(!/^-?\d+$/.test(t))return`invalid value "${t}" for "${e}": integer expected`}else{const i=o==="bool"?void 0:o.find(s=>s===t.toLowerCase()),r=o==="bool"||o.includes("on")?ie(t||"on"):void 0;if(i===void 0&&r===void 0)return`unrecognized value "${t}" for "${e}"${o==="bool"?": Boolean expected":`
Available values are: ${(jt[e]??o).join(", ")}.`}`;t=i??j(r)}}return this.values.set(e,t),null}unset(e){return/^[\w\u0080-\uffff]+$/.test(e)?(se[e]?this.values.set(e,se[e].kind==="bool"?"off":se[e].initial):this.values.delete(e),null):`invalid variable name: "${e}"`}names(){return[...this.values.keys()].sort((e,t)=>e<t?-1:1)}list(){return this.names().map(e=>`${e} = '${this.values.get(e)}'
`).join("")}}const Qt=()=>({...xt,pager:"on",pagerMinLines:0,fieldsepZero:!1,recordsepZero:!1,numericlocale:!1}),En=n=>({...n,fieldsep:n.fieldsepZero?"\0":n.fieldsep,recordsep:n.recordsepZero?"\0":n.recordsep}),J=n=>`'${n.replace(/\n/g,"\\n").replace(/'/g,"\\'")}'`,Ee=(n,e,t)=>({silent:!/Zero/.test(n),set:(a,o)=>{const i=o===void 0?/Zero/.test(n)?!0:!a[n]:ie(o);if(i===void 0)return`unrecognized value "${o}" for "${e}": Boolean expected`;a[n]=i},say:a=>t(a[n],a),show:a=>j(a[n])}),Me=n=>parseInt(n??"0",10)||0,ln=n=>n.fieldsepZero?"Field separator is zero byte.":`Field separator is "${n.fieldsep}".`,cn=n=>n.recordsepZero?"Record separator is zero byte.":n.recordsep===`
`?"Record separator is <newline>.":`Record separator is "${n.recordsep}".`,Ke={border:{set:(n,e)=>void(e!==void 0&&(n.border=Math.max(0,Me(e)))),say:n=>`Border style is ${n.border}.`,show:n=>String(n.border)},columns:{set:(n,e)=>void(e!==void 0&&(n.columns=Me(e))),say:n=>n.columns?`Target width is ${n.columns}.`:"Target width is unset.",show:n=>String(n.columns)},csv_fieldsep:{set:(n,e)=>{if(e!==void 0){if(e.length!==1)return"\\pset: csv_fieldsep must be a single one-byte character";if(/["\n\r]/.test(e))return"\\pset: csv_fieldsep cannot be a double quote, a newline, or a carriage return";n.csvFieldsep=e}},say:n=>`Field separator for CSV is "${n.csvFieldsep}".`,show:n=>J(n.csvFieldsep)},expanded:{set:(n,e)=>{const t=e===void 0?n.expanded==="off":e.toLowerCase()==="auto"?"auto":ie(e);if(t===void 0)return`unrecognized value "${e}" for "expanded"
Available values are: on, off, auto.`;n.expanded=t==="auto"?t:j(t)},say:n=>n.expanded==="auto"?"Expanded display is used automatically.":`Expanded display is ${n.expanded}.`,show:n=>n.expanded},fieldsep:{set:(n,e)=>void(e!==void 0&&Object.assign(n,{fieldsep:e,fieldsepZero:!1})),say:ln,show:n=>J(n.fieldsep)},fieldsep_zero:{...Ee("fieldsepZero","fieldsep_zero",(n,e)=>ln(e))},footer:Ee("footer","footer",n=>`Default footer is ${j(n)}.`),format:{set:(n,e)=>{if(e===void 0)return;const t=[...fe,...Ht].sort(),a=t.filter(i=>i.startsWith(e.toLowerCase())||i==="aligned"&&e==="a"),o=t.find(i=>i===e.toLowerCase())??(e==="a"?"aligned":a[0]);if(!o)return`\\pset: allowed formats are ${t.join(", ")}`;if(!fe.includes(o))return`\\pset: the format ${o} is not in this playground: use ${fe.join(", ")}`;n.format=o},say:n=>`Output format is ${n.format}.`,show:n=>n.format},linestyle:{set:(n,e)=>{if(e===void 0)return;const t=["ascii","old-ascii","unicode"].find(a=>a.startsWith(e.toLowerCase()));if(!t)return"\\pset: allowed line styles are ascii, old-ascii, unicode";n.linestyle=t},say:n=>`Line style is ${n.linestyle}.`,show:n=>n.linestyle},null:{set:(n,e)=>void(e!==void 0&&(n.null=e)),say:n=>`Null display is "${n.null}".`,show:n=>J(n.null)},numericlocale:Ee("numericlocale","numericlocale",n=>`Locale-adjusted numeric output is ${j(n)}.`),pager:{set:(n,e)=>{const t=e===void 0?n.pager==="off":e.toLowerCase()==="always"?"always":ie(e);if(t===void 0)return`unrecognized value "${e}" for "\\pset pager"
Available values are: on, off, always.`;n.pager=t==="always"?t:j(t)},say:n=>n.pager==="on"?"Pager is used for long output.":n.pager==="off"?"Pager usage is off.":"Pager is always used.",show:n=>String(["off","on","always"].indexOf(n.pager))},pager_min_lines:{set:(n,e)=>void(e!==void 0&&(n.pagerMinLines=Me(e))),say:n=>`Pager won't be used for less than ${n.pagerMinLines} line${n.pagerMinLines===1?"":"s"}.`,show:n=>String(n.pagerMinLines)},recordsep:{set:(n,e)=>void(e!==void 0&&Object.assign(n,{recordsep:e,recordsepZero:!1})),say:cn,show:n=>J(n.recordsep)},recordsep_zero:{...Ee("recordsepZero","recordsep_zero",(n,e)=>cn(e))},tableattr:{set:(n,e)=>void(n.tableattr=e),say:n=>n.tableattr?`Table attributes are "${n.tableattr}".`:"Table attributes unset.",show:n=>n.tableattr?J(n.tableattr):""},title:{set:(n,e)=>void(n.title=e),say:n=>n.title?`Title is "${n.title}".`:"Title is unset.",show:n=>n.title?J(n.title):""},tuples_only:Ee("tuplesOnly","tuples_only",n=>`Tuples only is ${j(n)}.`)},zt={x:"expanded",vertical:"expanded",t:"tuples_only",T:"tableattr",C:"title"},Fn=[["unicode_border_linestyle","single"],["unicode_column_linestyle","single"],["unicode_header_linestyle","single"],["xheader_width","full"]],vn=(n,e,t)=>{const a=Ke[zt[e]??e];if(Fn.some(([i])=>i===e))return{problem:`\\pset: ${e} cannot be changed in this playground`};if(!a)return{problem:`\\pset: unknown option: ${e}`};const o=a.set(n,t);return o?{problem:o}:{say:a.silent&&t!==void 0?"":a.say(n)}},$n=Object.keys(Ke),Zt=n=>[...$n.map(e=>[e,Ke[e].show(n)]),...Fn].map(([e,t])=>`${e.padEnd(24)} ${t}
`).join(""),K="/var/run/postgresql",Jt=`${K}/.s.PGSQL.5432`,ye=n=>`connection to server on socket "${Jt}" failed: ${n}`,ea=new Set([20,21,23,26,28,29,700,701,790,1700,5069]),Qe=n=>ea.has(n.type),na=/^\s*copy\s(?:[^;'"]|'[^']*'|"[^"]*")*?\sfrom\s+(?:stdin|stdout|pstdin)\b/i,ta=/^\s*(?:abort|begin|start|commit|end|rollback|prepare\s+transaction|vacuum|cluster|(?:create|drop)\s+(?:database|tablespace)|alter\s+system|reindex\s+(?:database|system)|discard\s+all)\b/i;class Ne{constructor(e,t,a=!1){f(this,"scanner",new Ut);f(this,"buffer",{text:""});f(this,"previous","");f(this,"lineNumber",0);f(this,"ifs",[]);this.next=e,this.file=t,this.interactive=a}get active(){var t;const e=(t=this.ifs[this.ifs.length-1])==null?void 0:t.state;return e===void 0||e==="true"||e==="else-true"}reset(){this.previous=this.buffer.text||this.previous,this.buffer.text="",this.scanner.reset()}}class aa{constructor(e,t,a){f(this,"variables",new Kt);f(this,"print",Qt());f(this,"timing",!1);f(this,"session");f(this,"catalog",new $t);f(this,"target");f(this,"feed");f(this,"lastError");f(this,"history",[]);f(this,"capture",e=>{const t=new fn(this.io.out),a=this.runShell(e,"",t);return a.next().done||(a.return(0),this.note("Between backquotes only commands that end at once work here.")),t.text});f(this,"killed",!1);f(this,"status","I");this.shell=e,this.io=t,this.server=a}say(e){e&&this.io.write([x(e)])}write(e){this.target?this.target.text+=e:this.say(e)}note(e){this.io.write([he(e)])}tell(e){this.variables.is("QUIET")||this.say(`${e}
`)}where(){var e;return(e=this.feed)!=null&&e.file?`psql:${this.feed.file}:${this.feed.lineNumber}: `:""}fail(e){var t;return this.io.write([x(`${this.where()}${(t=this.feed)!=null&&t.file?"error: ":""}${e}
`,"error")]),!1}warn(e){var t;this.stderr(`${this.where()}${(t=this.feed)!=null&&t.file?"warning: ":""}${e}
`)}stderr(e){this.io.write([{...x(e,"error"),info:!0}])}get onScreen(){return gt(this.io)&&this.io.in===null}*show(e,t=En(this.print)){const a=!this.target&&this.onScreen,{columns:o}=nn(this.shell),{text:i,width:r}=Xt(e,t,a?o:0);yield*this.page(i,r)}*page(e,t=0){const{rows:a,columns:o}=nn(this.shell),i=e.split(`
`).length-1,r=i>=a&&i>=this.print.pagerMinLines;if(this.target||!this.onScreen||this.print.pager==="off"||!(r||t>o||this.print.pager==="always"))return this.write(e);const s=this.shell.envVars.PSQL_PAGER??this.shell.envVars.PAGER??"less";yield*Lt(e,this.shell,{chop:/-\w*S|--chop/.test(s)})}open(e){if(!e)return;if(e.startsWith("|"))return{name:e,text:""};const t=this.shell.openForWrite(e,!1);return t?`${e}: ${t}`:{name:e,file:this.shell.resolvePath(e),text:""}}*finish(e){e.file?this.shell.append(e.file,e.text):yield*this.runShell(e.name.slice(1),e.text)}*redirect(e){const t=this.open(e);return yield*this.closeTarget(),typeof t=="string"?this.fail(t):(this.target=t,!0)}*closeTarget(){const e=this.target;this.target=void 0,e&&(yield*this.finish(e))}*runShell(e,t,a=this.io.out){try{const o={...this.io,out:a,in:t===void 0?this.io.in:new en(t)},i=yield*this.io.interpreter.list(ft(e),o);return this.shell.lastExit=i,i}catch(o){if(!(o instanceof tn)&&!(o instanceof ht))throw o;return this.stderr(`sh: 1: ${o instanceof tn?o.message:"Syntax error: unterminated quoted string"}
`),2}}*wait(e,t){let a=!1;for(;;)try{return yield*V(e)}catch(o){if(!(o instanceof Be)||o.signal!=="INT")throw o;t!=null&&t.giveUp?(this.stderr(`Cancel request sent
`),t.giveUp()):this.server.canKill?a?(this.server.kill(),this.killed=!0):this.note("This PostgreSQL cannot stop a query half way. Wait for it, or press Ctrl+C again to restart the server as it was last saved, a moment ago."):this.note("This PostgreSQL cannot stop a query half way: wait for it to end."),a=!0}}sayBlocked(){this.note("Waiting: another pane has a transaction open, and this PostgreSQL has one connection for all. End it there with COMMIT or ROLLBACK, or press Ctrl+C here.")}*connect(e,t){try{const o={};this.server.holder&&this.server.holder!==this.session&&this.sayBlocked();const i=this.session,r=yield*this.wait(this.server.connect(e,t,o),o);this.session=r,i&&(yield*V(i.close()))}catch(o){if(!(o instanceof Se))throw o;return`${ye(Ce(o.report,"")).trimEnd()}`}const a=(yield*V(this.session.rows("SELECT current_setting('server_version'), version()")))[0];for(const[o,i]of[["DBNAME",t],["USER",e],["HOST",K],["PORT","5432"],["ENCODING","UTF8"],["SERVER_VERSION_NAME",a[0]],["SERVER_VERSION_NUM",Mn(a[0])],["VERSION",`PostgreSQL ${De}`]])this.variables.set(o,i);return yield*V(this.catalog.refresh(this.session)),null}*end(){yield*this.closeTarget(),this.session&&(yield*V(this.session.close()))}*lookUp(e,t=!1){if(this.variables.get("ECHO_HIDDEN")!=="off"&&this.say(`********* QUERY **********
${e}
**************************

`),this.variables.get("ECHO_HIDDEN")==="noexec")return null;const a=yield*this.exec(e);if(!a)return null;const[o]=a.results;return o.error?(t?this.fail(`${o.error.severity}:  ${o.error.message}`):this.report(o.error,e),null):o}*exec(e,t,a=!1){const{session:o}=this;if(!o)return this.fail("You are currently not connected to a database."),null;o.blocked&&this.sayBlocked();try{const i=yield*this.wait(a?o.describe(e):o.query(e,t),o);return this.status=i.status,!a&&/\bpg_sleep(_for|_until)?\s*\(/i.test(e)&&this.note("This PostgreSQL runs inside the page, where pg_sleep comes back at once instead of waiting."),i}catch(i){if(i instanceof Se)return this.report(i.report,e),null;if(!(i instanceof ke))throw i;return this.status="I",this.fail(`server closed the connection unexpectedly
	This probably means the server terminated abnormally
	before or while processing the request.`),this.stderr(`The connection to the server was lost. Attempting reset: Succeeded.
`),this.killed&&this.note("The databases are as they were last saved: check your last change."),this.killed=!1,null}}report(e,t){const a=e.severity!=="NOTICE"&&e.severity!=="WARNING"&&e.severity!=="INFO"&&e.severity!=="LOG";a&&(this.lastError={report:e,query:t},this.variables.set("LAST_ERROR_MESSAGE",e.message),this.variables.set("LAST_ERROR_SQLSTATE",e.code));const o=this.variables.get("VERBOSITY"),i=this.where()+Ce(e,t,o,this.variables.get("SHOW_CONTEXT"));a?this.io.write([x(i,"error")]):this.stderr(i)}setResult(e,t){this.variables.set("ERROR",e==="00000"?"false":"true"),this.variables.set("SQLSTATE",e),this.variables.set("ROW_COUNT",t)}*send(e,t={}){var R,p,m,N;const{variables:a}=this;if(a.is("SINGLESTEP")&&this.onScreen){if(this.say(`***(Single step mode: verify command)*******************************************
${e}
***(press return to proceed or enter x and return to cancel)********************
`),(R=yield{ask:{prompt:""}})!=null&&R.startsWith("x"))return!1}else a.get("ECHO")==="queries"&&this.say(`${e}
`);if(!a.is("AUTOCOMMIT")&&this.status==="I"&&this.session&&!ta.test(e.replace(/^(?:\s|--.*\n|\/\*[^]*?\*\/)+/,""))&&!(yield*this.exec("BEGIN")))return!1;const o=a.get("ON_ERROR_ROLLBACK"),i=this.status==="T"&&(o==="on"||o==="interactive"&&((p=this.feed)==null?void 0:p.interactive)===!0);i&&(yield*this.exec("SAVEPOINT pg_psql_temporary_savepoint"));let r,s=!1;if(na.test(e)){const _=yield*this.copyReady(e);if(_===null)return!1;_?r=yield*this.copyLines():(m=this.feed)!=null&&m.interactive||(s=!0)}const E=performance.now(),l=yield*this.exec(e,r,t.gdesc),c=performance.now()-E;if(!l)return this.setResult("XX000","0"),!1;let T=yield*this.answer(l,e,t);s&&(yield*this.copyLines()),this.timing&&this.say(oa(c));for(const _ of l.notifications)this.write(`Asynchronous notification "${_.channel}"${_.payload?` with payload "${_.payload}"`:""} received from server process with PID ${_.pid}.
`);if(i&&(this.status==="E"?yield*this.exec("ROLLBACK TO pg_psql_temporary_savepoint"):this.status==="T"&&!/^\s*(?:savepoint|release|rollback)\b/i.test(e)&&(yield*this.exec("RELEASE pg_psql_temporary_savepoint"))),l.results.some(_=>/^(?:CREATE|ALTER|DROP|SELECT INTO|SET|RESET|ROLLBACK)/.test(_.tag??""))&&this.status!=="E"&&this.session&&(yield*V(this.catalog.refresh(this.session))),t.gexec&&T)for(const _ of((N=l.results.at(-1))==null?void 0:N.rows)??[])for(const I of _)I!==null&&(T=(yield*this.send(I))||T&&!a.is("ON_ERROR_STOP"));return T}*answer({results:e},t,a){var r,s,E;if(a.gdesc&&!e.some(l=>{var c;return l.error||((c=l.fields)==null?void 0:c.length)}))return this.write(`The command has no result, or the result has no columns.
`),!0;const o=this.target;if(a.to!==void 0){const l=this.open(a.to);if(typeof l=="string")return this.fail(l);this.target=l}let i=!0;for(const[l,c]of e.entries()){for(const T of[...l===0?c.notices:[],...((r=e[l+1])==null?void 0:r.notices)??[]])this.report(T,t);if(c.error){this.report(c.error,t),this.variables.get("ECHO")==="errors"&&this.stderr(`${this.where()}STATEMENT:  ${t}
`),this.setResult(c.error.code,"0"),i=!1;continue}c.fields===void 0&&c.tag===void 0||(this.setResult("00000",((E=(s=c.tag)==null?void 0:s.match(/ (\d+)$/))==null?void 0:E[1])??"0"),!(l<e.length-1&&!this.variables.is("SHOW_ALL_RESULTS"))&&(i=(yield*this.result(c,a))&&i))}if(a.to!==void 0){const l=this.target;this.target=o,l&&l!==o&&(yield*this.finish(l))}return i}*result(e,t){const{fields:a,rows:o,tag:i,copied:r}=e;if(r!==void 0)return this.write(r),this.target&&!t.to&&this.tag(i),!0;if(!a)return this.tag(i),!0;if(t.gdesc)return yield*this.describeColumns(a);if(t.gexec)return!0;if(t.gset!==void 0){if(o.length!==1)return this.fail(o.length===0?"no rows returned for \\gset":"more than one row returned for \\gset");for(const[E,l]of a.entries()){const c=o[0][E];(c===null?this.variables.unset(t.gset+l.name):this.variables.set(t.gset+l.name,c))&&this.warn(`attempt to \\gset into specially treated variable "${t.gset+l.name}" ignored`)}return!0}const s={title:t.title??this.print.title,headers:a.map(E=>E.name),right:a.map(Qe),rows:o};return yield*this.show(s,En(t.print??this.print)),/^(?:INSERT|UPDATE|DELETE|MERGE)/.test(i??"")&&this.tag(i),!0}tag(e){this.variables.is("QUIET")||this.write(this.print.format==="html"&&!this.print.tuplesOnly?`<p>${e}</p>
`:`${e}
`)}*describeColumns(e){const t=i=>`'${i.replace(/'/g,"''")}'`,a=e.map(i=>`(${t(i.name)}, ${i.type}::oid, ${i.modifier})`).join(", "),o=yield*this.lookUp(`SELECT name AS "Column", pg_catalog.format_type(tp, tpm) AS "Type"
FROM (VALUES ${a}) s(name, tp, tpm)`);return o&&(yield*this.show({headers:["Column","Type"],right:[!1,!1],rows:o.rows})),o!==null}*copyReady(e){var o,i;const t=this.status==="T";t&&(yield*this.exec("SAVEPOINT pg_psql_copy"));const a=yield*this.exec(e);return t&&(yield*this.exec("ROLLBACK TO pg_psql_copy; RELEASE pg_psql_copy")),a?((i=(o=a.results[0])==null?void 0:o.error)==null?void 0:i.code)==="57014":null}*copyLines(){var t,a;(t=this.feed)!=null&&t.interactive&&this.say(`Enter data to be copied followed by a newline.
End with a backslash and a period on a line by itself, or an EOF signal.
`);let e="";for(;;){const o=(a=this.feed)!=null&&a.interactive?yield{ask:{prompt:this.variables.get("PROMPT3")??""}}:yield*this.feed.next();if(o==null||(this.feed&&this.feed.lineNumber++,o==="\\."))return e;e+=`${o}
`}}get stops(){return this.variables.is("ON_ERROR_STOP")}*line(e,t){const a=this.feed;this.feed=t;try{return yield*this.readLine(e,t)}finally{this.feed=a}}*readLine(e,t){t.lineNumber++;let a=e;if(a===""&&!t.scanner.inQuote)return"ok";if(t.interactive){const E=yield*this.plainWord(a,t);if(E)return E}else this.variables.get("ECHO")==="all"&&this.say(`${a}
`);const{buffer:o,scanner:i}=t;let r=o.text?o.text.length+1:-1;o.text&&(o.text+=`
`);let s=!0;for(let E=0;;){const l=i.scan(a,E,o,this.variables.get);({line:a,at:E}=l);const{stop:c}=l;if(o.text.length===r&&c!=="semicolon"&&(o.text=o.text.slice(0,-1)),r=-1,c==="semicolon"||c==="end"&&this.variables.is("SINGLELINE")&&o.text&&i.prompt(!1)==="-"){const T=o.text;t.reset(),t.active?s=yield*this.send(T):t.interactive&&this.fail("query ignored; use \\endif or Ctrl-C to exit current \\if block")}else if(c==="backslash"){const T=yield*mo(this,t,a,E);if(E=T.at,s=T.result!=="error",T.result==="quit")return"quit";if(T.result==="send"){const R=o.text;t.reset(),s=yield*this.send(R,T.how)}else if(T.result==="edited"){a=o.text,E=0,o.text="",i.reset();const R=a.replace(/\n$/,"").split(`
`);for(const p of R.slice(0,-1))if((yield*this.readLine(p,t))==="quit")return"quit";a=R[R.length-1],o.text&&(o.text+=`
`)}}if(!s&&this.stops&&!t.interactive)return"error";if(c==="end")return s?"ok":"error"}}*plainWord(e,t){const a=e.trim().replace(/;$/,"").trim().toLowerCase();return["help","exit","quit"].includes(a)?t.buffer.text?(t.scanner.inQuote?this.say(a==="help"?"":`Use control-D to quit.
`):this.say(a==="help"?`Use \\? for help or press control-C to clear the input buffer.
`:`Use \\q to quit.
`),null):a!=="help"?"quit":(this.say(`You are using psql, the command-line interface to PostgreSQL.
Type:  \\copyright for distribution terms
       \\h for help with SQL commands
       \\? for help with psql commands
       \\g or terminate with semicolon to execute query
       \\q to quit
`),"ok"):null}*run(e,t){const a=new en(e),o=new Ne(function*(){return a.line()},t);for(let i=a.line();i!==null;i=a.line()){const r=yield*this.line(i,o);if(r==="quit")return Ve;if(r==="error"&&this.stops)return 3}return yield*this.finishFeed(o)}*finishFeed(e){const t=this.feed;this.feed=e;try{let a=!0;return e.buffer.text&&e.active&&(a=yield*this.send(e.buffer.text)),e.ifs.length>0&&(this.fail("reached EOF without finding closing \\endif(s)"),this.stops)||!a&&this.stops?3:0}finally{this.feed=t}}*include(e){const t=this.shell.readForRedirect(e);if("error"in t)return this.fail(`${e}: ${t.error}`);const a=yield*this.run(t.content,e);return a===Ve?!0:a===0}setPrint(e,t){const a=vn(this.print,e,t);return"problem"in a?this.fail(a.problem):(a.say&&this.tell(a.say),!0)}boolean(e,t){const a=ie(e);return a===void 0&&this.fail(`unrecognized value "${e}" for "${t}": Boolean expected`),a}prompt(e){var E;const t=e.scanner.prompt(e.buffer.text===""),a=this.variables.get(t==="="?"PROMPT1":"PROMPT2")??"",{variables:o}=this,i=(E=this.session)!=null&&E.superuser?"#":">",r=o.get("DBNAME")??"",s={"/":()=>r,"~":()=>r===o.get("USER")?"~":r,n:()=>{var l;return((l=this.session)==null?void 0:l.user)??""},m:()=>"[local]",M:()=>"[local]",">":()=>"5432","#":()=>i,p:()=>"",R:()=>e.active?t!=="="?t:o.is("SINGLELINE")?"^":this.session?"=":"!":"@",x:()=>this.session?{I:"",T:"*",E:"!"}[this.status]:"?",l:()=>String(e.lineNumber+1),w:()=>"","%":()=>"%"};return a.replace(/%(?:\[|\]|([0-7]{3})|:([\w]+):|`([^`]*)`|([^]))/g,(l,c,T,R,p)=>{var m;return c?String.fromCharCode(parseInt(c,8)):T?o.get(T)??"":R?this.capture(R).trim():((m=s[p])==null?void 0:m.call(s))??""})}}const Ve=-1,Hn=n=>n===Ve?0:n,oa=n=>{const e=`Time: ${n.toFixed(3)} ms`;if(n<1e3)return`${e}
`;const t=n/1e3,a=[Math.floor(t/60)%60,t%60],o=`${String(a[0]).padStart(2,"0")}:${a[1].toFixed(3).padStart(6,"0")}`;return t<3600?`${e} (${o})
`:`${e} (${String(Math.floor(t/3600)).padStart(2,"0")}:${o})
`},xn=n=>n.includes("\\")?`E'${n.replace(/\\/g,"\\\\").replace(/'/g,"''")}'`:`'${n.replace(/'/g,"''")}'`,Gn=n=>{const e=[""];let t=!1;for(let a=0;a<n.length;a++){const o=n[a];if(o==='"')t&&n[a+1]==='"'?e[e.length-1]+=n[a++]:t=!t;else if(o==="."&&!t)e.push("");else{const i=t?/[|*+?()[\]{}.^$\\]/.test(o):o==="$";e[e.length-1]+=i?`\\${o}`:t?o:o==="*"?".*":o==="?"?".":o.toLowerCase()}}return e.map(a=>`^(${a})$`)},Oe=(n,e)=>{const t=n===void 0?[]:Gn(n),a=t.pop(),o=t.pop(),i=(s,E)=>`${s} OPERATOR(pg_catalog.~) ${xn(E)} COLLATE pg_catalog.default`,r=[];return a&&a!=="^(.*)$"&&r.push(e.other?`(${i(e.name,a)}
        OR ${i(e.other,a)})`:i(e.name,a)),o&&e.schema&&o!=="^(.*)$"&&r.push(i(e.schema,o)),!o&&e.visible&&r.push(e.visible),r},qe=["n.nspname <> 'pg_catalog'","n.nspname <> 'information_schema'"],Ie=n=>n.length>0?`WHERE ${n.join(`
  AND `)}
`:"",q=n=>`pg_catalog.array_to_string(${n}, E'\\n') AS "Access privileges"`,X=n=>`pg_catalog.pg_get_userbyid(${n}) AS "Owner"`,B=n=>`     LEFT JOIN pg_catalog.pg_namespace n ON n.oid = ${n}`,Tn={a:"p.prokind = 'a'",w:"p.prokind = 'w'",p:"p.prokind = 'p'",t:"p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype"},ue={df:{title:"List of functions",select:({verbose:n})=>['n.nspname as "Schema"','p.proname as "Name"','pg_catalog.pg_get_function_result(p.oid) as "Result data type"','pg_catalog.pg_get_function_arguments(p.oid) as "Argument data types"',`CASE p.prokind
  WHEN 'a' THEN 'agg'
  WHEN 'w' THEN 'window'
  WHEN 'p' THEN 'proc'
  ELSE 'func'
 END as "Type"`,...n?[`CASE
  WHEN p.provolatile = 'i' THEN 'immutable'
  WHEN p.provolatile = 's' THEN 'stable'
  WHEN p.provolatile = 'v' THEN 'volatile'
 END as "Volatility"`,`CASE
  WHEN p.proparallel = 'r' THEN 'restricted'
  WHEN p.proparallel = 's' THEN 'safe'
  WHEN p.proparallel = 'u' THEN 'unsafe'
 END as "Parallel"`,X("p.proowner"),`CASE WHEN prosecdef THEN 'definer' ELSE 'invoker' END AS "Security"`,q("p.proacl"),'l.lanname as "Language"',`CASE WHEN l.lanname IN ('internal', 'c') THEN p.prosrc END as "Internal name"`,`pg_catalog.obj_description(p.oid, 'pg_proc') as "Description"`]:[]],from:({verbose:n})=>`pg_catalog.pg_proc p
${B("p.pronamespace")}${n?`
     LEFT JOIN pg_catalog.pg_language l ON l.oid = p.prolang`:""}`,where:({kinds:n})=>{if(!n)return[];const e=Object.entries(Tn).filter(([t])=>!n.includes(t)).map(([,t])=>`NOT ${t}`);return n.includes("n")?e:[`(${[...n].map(t=>Tn[t]).join(`
       OR `)})`]},names:{name:"p.proname",schema:"n.nspname",visible:"pg_catalog.pg_function_is_visible(p.oid)"},order:"1, 2, 4",hides:!0},da:{title:"List of aggregate functions",select:()=>['n.nspname as "Schema"','p.proname AS "Name"','pg_catalog.format_type(p.prorettype, NULL) AS "Result data type"',`CASE WHEN p.pronargs = 0
    THEN CAST('*' AS pg_catalog.text)
    ELSE pg_catalog.pg_get_function_arguments(p.oid)
  END AS "Argument data types"`,`pg_catalog.obj_description(p.oid, 'pg_proc') as "Description"`],from:()=>`pg_catalog.pg_proc p
${B("p.pronamespace")}`,where:()=>["p.prokind = 'a'"],names:{name:"p.proname",schema:"n.nspname",visible:"pg_catalog.pg_function_is_visible(p.oid)"},order:"1, 2, 4",hides:!0},do:{title:"List of operators",select:({verbose:n})=>['n.nspname as "Schema"','o.oprname AS "Name"',`CASE WHEN o.oprkind='l' THEN NULL ELSE pg_catalog.format_type(o.oprleft, NULL) END AS "Left arg type"`,`CASE WHEN o.oprkind='r' THEN NULL ELSE pg_catalog.format_type(o.oprright, NULL) END AS "Right arg type"`,'pg_catalog.format_type(o.oprresult, NULL) AS "Result type"',...n?['o.oprcode AS "Function"']:[],`coalesce(pg_catalog.obj_description(o.oid, 'pg_operator'),
           pg_catalog.obj_description(o.oprcode, 'pg_proc')) AS "Description"`],from:()=>`pg_catalog.pg_operator o
${B("o.oprnamespace")}`,names:{name:"o.oprname",schema:"n.nspname",visible:"pg_catalog.pg_operator_is_visible(o.oid)"},order:"1, 2, 3, 4",hides:!0},dn:{title:"List of schemas",select:({verbose:n})=>['n.nspname AS "Name"',X("n.nspowner"),...n?[q("n.nspacl"),`pg_catalog.obj_description(n.oid, 'pg_namespace') AS "Description"`]:[]],from:()=>"pg_catalog.pg_namespace n",names:{name:"n.nspname"}},dT:{title:"List of data types",select:({verbose:n})=>['n.nspname as "Schema"','pg_catalog.format_type(t.oid, NULL) AS "Name"',...n?['t.typname AS "Internal name"',`CASE WHEN t.typrelid != 0
      THEN CAST('tuple' AS pg_catalog.text)
    WHEN t.typlen < 0
      THEN CAST('var' AS pg_catalog.text)
    ELSE CAST(t.typlen AS pg_catalog.text)
  END AS "Size"`,`pg_catalog.array_to_string(
      ARRAY(
          SELECT e.enumlabel
          FROM pg_catalog.pg_enum e
          WHERE e.enumtypid = t.oid
          ORDER BY e.enumsortorder
      ),
      E'\\n'
  ) AS "Elements"`,X("t.typowner"),q("t.typacl")]:[],`pg_catalog.obj_description(t.oid, 'pg_type') as "Description"`],from:()=>`pg_catalog.pg_type t
${B("t.typnamespace")}`,where:()=>["(t.typrelid = 0 OR (SELECT c.relkind = 'c' FROM pg_catalog.pg_class c WHERE c.oid = t.typrelid))","NOT EXISTS(SELECT 1 FROM pg_catalog.pg_type el WHERE el.oid = t.typelem AND el.typarray = t.oid)"],names:{name:"t.typname",other:"pg_catalog.format_type(t.oid, NULL)",schema:"n.nspname",visible:"pg_catalog.pg_type_is_visible(t.oid)"},order:"1, 2",hides:!0},dD:{title:"List of domains",select:({verbose:n})=>['n.nspname as "Schema"','t.typname as "Name"','pg_catalog.format_type(t.typbasetype, t.typtypmod) as "Type"',`(SELECT c.collname FROM pg_catalog.pg_collation c, pg_catalog.pg_type bt
        WHERE c.oid = t.typcollation AND bt.oid = t.typbasetype AND t.typcollation <> bt.typcollation) as "Collation"`,`CASE WHEN t.typnotnull THEN 'not null' END as "Nullable"`,'t.typdefault as "Default"',`pg_catalog.array_to_string(ARRAY(
         SELECT pg_catalog.pg_get_constraintdef(r.oid, true) FROM pg_catalog.pg_constraint r WHERE t.oid = r.contypid AND r.contype = 'c'
       ), ' ') as "Check"`,...n?[q("t.typacl"),`pg_catalog.obj_description(t.oid, 'pg_type') as "Description"`]:[]],from:()=>`pg_catalog.pg_type t
${B("t.typnamespace")}`,where:()=>["t.typtype = 'd'"],names:{name:"t.typname",schema:"n.nspname",visible:"pg_catalog.pg_type_is_visible(t.oid)"},order:"1, 2",hides:!0},dp:{title:"Access privileges",select:()=>['n.nspname as "Schema"','c.relname as "Name"',`CASE c.relkind WHEN 'r' THEN 'table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'S' THEN 'sequence' WHEN 'f' THEN 'foreign table' WHEN 'p' THEN 'partitioned table' END as "Type"`,q("c.relacl"),`pg_catalog.array_to_string(ARRAY(
    SELECT attname || E':\\n  ' || pg_catalog.array_to_string(attacl, E'\\n  ')
    FROM pg_catalog.pg_attribute a
    WHERE attrelid = c.oid AND NOT attisdropped AND attacl IS NOT NULL
  ), E'\\n') AS "Column privileges"`,`pg_catalog.array_to_string(ARRAY(
    SELECT polname
    || CASE WHEN NOT polpermissive THEN E' (RESTRICTIVE)' ELSE '' END
    || CASE WHEN polcmd != '*' THEN E' (' || polcmd::pg_catalog.text || E'):' ELSE E':' END
    || CASE WHEN polqual IS NOT NULL THEN E'\\n  (u): ' || pg_catalog.pg_get_expr(polqual, polrelid) ELSE E'' END
    || CASE WHEN polwithcheck IS NOT NULL THEN E'\\n  (c): ' || pg_catalog.pg_get_expr(polwithcheck, polrelid) ELSE E'' END
    || CASE WHEN polroles <> '{0}' THEN E'\\n  to: ' || pg_catalog.array_to_string(ARRAY(SELECT rolname FROM pg_catalog.pg_roles WHERE oid = ANY (polroles) ORDER BY 1), E', ') ELSE E'' END
    FROM pg_catalog.pg_policy pol
    WHERE polrelid = c.oid), E'\\n')
    AS "Policies"`],from:()=>`pg_catalog.pg_class c
${B("c.relnamespace")}`,where:()=>["c.relkind IN ('r','v','m','S','f','p')"],names:{name:"c.relname",schema:"n.nspname",visible:"pg_catalog.pg_table_is_visible(c.oid)"},order:"1, 2",hides:!0},ddp:{title:"Default access privileges",select:()=>[X("d.defaclrole"),'n.nspname AS "Schema"',`CASE d.defaclobjtype WHEN 'r' THEN 'table' WHEN 'S' THEN 'sequence' WHEN 'f' THEN 'function' WHEN 'T' THEN 'type' WHEN 'n' THEN 'schema' END AS "Type"`,q("d.defaclacl")],from:()=>`pg_catalog.pg_default_acl d
${B("d.defaclnamespace")}`,names:{name:"pg_catalog.pg_get_userbyid(d.defaclrole)",schema:"n.nspname"},order:"1, 2, 3"},drg:{title:"List of role grants",select:()=>['m.rolname AS "Role name"','r.rolname AS "Member of"',`pg_catalog.concat_ws(', ',
    CASE WHEN pam.admin_option THEN 'ADMIN' END,
    CASE WHEN pam.inherit_option THEN 'INHERIT' END,
    CASE WHEN pam.set_option THEN 'SET' END
  ) AS "Options"`,'g.rolname AS "Grantor"'],from:()=>`pg_catalog.pg_roles m
     JOIN pg_catalog.pg_auth_members pam ON (pam.member = m.oid)
     LEFT JOIN pg_catalog.pg_roles r ON (pam.roleid = r.oid)
     LEFT JOIN pg_catalog.pg_roles g ON (pam.grantor = g.oid)`,names:{name:"m.rolname"},order:"1, 2, 4"},dx:{title:"List of installed extensions",select:()=>['e.extname AS "Name"','e.extversion AS "Version"','n.nspname AS "Schema"','c.description AS "Description"'],from:()=>"pg_catalog.pg_extension e LEFT JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace LEFT JOIN pg_catalog.pg_description c ON c.objoid = e.oid AND c.classoid = 'pg_catalog.pg_extension'::pg_catalog.regclass",names:{name:"e.extname"}},db:{title:"List of tablespaces",select:({verbose:n})=>['spcname AS "Name"',X("spcowner"),'pg_catalog.pg_tablespace_location(oid) AS "Location"',...n?[q("spcacl"),'spcoptions AS "Options"','pg_catalog.pg_size_pretty(pg_catalog.pg_tablespace_size(oid)) AS "Size"',`pg_catalog.shobj_description(oid, 'pg_tablespace') AS "Description"`]:[]],from:()=>"pg_catalog.pg_tablespace",names:{name:"spcname"}},dL:{title:"List of languages",select:({verbose:n})=>['l.lanname AS "Name"',X("l.lanowner"),'l.lanpltrusted AS "Trusted"',...n?['NOT l.lanispl AS "Internal language"','l.lanplcallfoid::pg_catalog.regprocedure AS "Call handler"','l.lanvalidator::pg_catalog.regprocedure AS "Validator"','l.laninline::pg_catalog.regprocedure AS "Inline handler"',q("l.lanacl")]:[],'d.description AS "Description"'],from:()=>`pg_catalog.pg_language l
LEFT JOIN pg_catalog.pg_description d
  ON d.classoid = l.tableoid AND d.objoid = l.oid
  AND d.objsubid = 0`,where:({system:n})=>n?[]:["l.lanplcallfoid != 0"],names:{name:"l.lanname"}},dA:{title:"List of access methods",select:({verbose:n})=>['amname AS "Name"',`CASE amtype WHEN 'i' THEN 'Index' WHEN 't' THEN 'Table' END AS "Type"`,...n?['amhandler AS "Handler"',`pg_catalog.obj_description(oid, 'pg_am') AS "Description"`]:[]],from:()=>"pg_catalog.pg_am",names:{name:"amname"}},dO:{title:"List of collations",select:({verbose:n})=>['n.nspname AS "Schema"','c.collname AS "Name"',`CASE c.collprovider WHEN 'd' THEN 'default' WHEN 'b' THEN 'builtin' WHEN 'c' THEN 'libc' WHEN 'i' THEN 'icu' END AS "Provider"`,'c.collcollate AS "Collate"','c.collctype AS "Ctype"','c.colllocale AS "Locale"','c.collicurules AS "ICU Rules"',`CASE WHEN c.collisdeterministic THEN 'yes' ELSE 'no' END AS "Deterministic?"`,...n?[`pg_catalog.obj_description(c.oid, 'pg_collation') AS "Description"`]:[]],from:()=>`pg_catalog.pg_collation c
${B("c.collnamespace")}`,where:()=>["c.collencoding IN (-1, pg_catalog.pg_char_to_encoding(pg_catalog.getdatabaseencoding()))"],names:{name:"c.collname",schema:"n.nspname",visible:"pg_catalog.pg_collation_is_visible(c.oid)"},order:"1, 2",hides:!0},dF:{title:"List of text search configurations",select:()=>['n.nspname as "Schema"','c.cfgname as "Name"',`pg_catalog.obj_description(c.oid, 'pg_ts_config') as "Description"`],from:()=>`pg_catalog.pg_ts_config c
${B("c.cfgnamespace")}`,names:{name:"c.cfgname",schema:"n.nspname",visible:"pg_catalog.pg_ts_config_is_visible(c.oid)"},order:"1, 2"},dy:{title:"List of event triggers",select:({verbose:n})=>['evtname as "Name"','evtevent as "Event"',X("e.evtowner"),`case evtenabled when 'O' then 'enabled'  when 'R' then 'replica'  when 'A' then 'always'  when 'D' then 'disabled' end as "Enabled"`,'e.evtfoid::pg_catalog.regproc as "Function"',`pg_catalog.array_to_string(array(select x from pg_catalog.unnest(evttags) as t(x)), ', ') as "Tags"`,...n?[`pg_catalog.obj_description(e.oid, 'pg_event_trigger') as "Description"`]:[]],from:()=>"pg_catalog.pg_event_trigger e",names:{name:"evtname"}},l:{title:"List of databases",select:({verbose:n})=>['d.datname as "Name"',X("d.datdba"),'pg_catalog.pg_encoding_to_char(d.encoding) as "Encoding"',`CASE d.datlocprovider WHEN 'b' THEN 'builtin' WHEN 'c' THEN 'libc' WHEN 'i' THEN 'icu' END AS "Locale Provider"`,'d.datcollate as "Collate"','d.datctype as "Ctype"','d.datlocale as "Locale"','d.daticurules as "ICU Rules"',q("d.datacl"),...n?[`CASE WHEN pg_catalog.has_database_privilege(d.datname, 'CONNECT')
       THEN pg_catalog.pg_size_pretty(pg_catalog.pg_database_size(d.datname))
       ELSE 'No Access'
  END as "Size"`,'t.spcname as "Tablespace"',`pg_catalog.shobj_description(d.oid, 'pg_database') as "Description"`]:[]],from:({verbose:n})=>`pg_catalog.pg_database d${n?`
  JOIN pg_catalog.pg_tablespace t on d.dattablespace = t.oid`:""}`,names:{name:"d.datname"}}},Wn={d:"tables, views and sequences, or one in detail",dt:"tables",di:"indexes",dv:"views",dm:"materialized views",ds:"sequences",dE:"foreign tables",du:"roles",dg:"roles",dconfig:"configuration parameters",...Object.fromEntries(Object.entries(ue).map(([n,e])=>[n,e.title.replace(/^List of /,"").toLowerCase()]))};function*Fe(n,e,t,a,o=""){const i=e.text("pattern"),r=i===void 0?[]:Gn(i);if(r.length>3)return n.fail(`improper qualified name (too many dotted names): ${i}`);if(r.length===3&&r[0]!==`^(${n.session.database})$`)return n.fail(`cross-database references are not implemented: ${i}`);const s=n.print.expanded;t.includes("x")&&(n.print.expanded="on");try{return yield*a(i,{system:t.includes("S"),verbose:t.includes("+"),kinds:o})}finally{n.print.expanded=s}}const ia={t:"rp",i:"iI",v:"v",m:"m",s:"S",E:"f"},ra=n=>{const e=n.match(/^d([tivmsE]+)([S+x]*)$/);if(e)return(r,s)=>Fe(r,s,e[2],(E,l)=>pn(r,[...e[1]].map(c=>ia[c]).join(""),E,l));const t=n.match(/^df([anptw]+)([S+x]*)$/);if(t)return(r,s)=>Fe(r,s,t[2],(E,l)=>Rn(r,ue.df,E,l),t[1]);const a=n.replace(/^z/,"dp").replace(/^list/,"l"),o=Object.keys(Wn).filter(r=>a.startsWith(r)&&/^[S+x]*$/.test(a.slice(r.length))).sort((r,s)=>s.length-r.length)[0];if(o===void 0)return;const i=a.slice(o.length);return(r,s)=>Fe(r,s,i,(E,l)=>o==="d"?E===void 0?pn(r,"rpvmSf",E,l):ca(r,E,l):o==="du"||o==="dg"?la(r,E,l):o==="dconfig"?sa(r,E,l):Rn(r,ue[o],E,l))};function*Bn(n,e,t){const a=yield*n.lookUp(e);if(!a)return!1;const o=a.fields;return yield*n.show({title:t,headers:o.map(i=>i.name),right:o.map(Qe),rows:a.rows}),!0}function*Rn(n,e,t,a){var E;const o=e.hides&&!a.system&&t===void 0?qe:[],i=e===ue.dn&&!a.system&&t===void 0?["n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'"]:[],r=e===ue.drg&&!a.system&&t===void 0?["m.rolname !~ '^pg_'"]:[],s=[...((E=e.where)==null?void 0:E.call(e,a))??[],...o,...i,...r,...Oe(t,e.names)];return yield*Bn(n,`SELECT ${e.select(a).join(`,
  `)}
FROM ${e.from(a)}
${Ie(s)}ORDER BY ${e.order??"1"};`,e.title)}function*sa(n,e,{verbose:t}){const a=e==null?void 0:e.toLowerCase(),o=e===void 0?[`s.source <> 'default' AND
      s.setting IS DISTINCT FROM s.boot_val`]:Oe(a,{name:"pg_catalog.lower(s.name)"}),i=t?`, s.vartype AS "Type", s.context AS "Context", ${q("p.paracl")}`:"";return yield*Bn(n,`SELECT s.name AS "Parameter", pg_catalog.current_setting(s.name) AS "Value"${i}
FROM pg_catalog.pg_settings s${t?`
  LEFT JOIN pg_catalog.pg_parameter_acl p
  ON pg_catalog.lower(s.name) = p.parname`:""}
${Ie(o)}ORDER BY 1;`,e===void 0?"List of non-default configuration parameters":"List of configuration parameters")}const Ea="CASE c.relkind WHEN 'r' THEN 'table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'i' THEN 'index' WHEN 'S' THEN 'sequence' WHEN 't' THEN 'TOAST table' WHEN 'f' THEN 'foreign table' WHEN 'p' THEN 'partitioned table' WHEN 'I' THEN 'partitioned index' END",Yn={name:"c.relname",schema:"n.nspname",visible:"pg_catalog.pg_table_is_visible(c.oid)"};function*pn(n,e,t,{verbose:a,system:o}){const i=e.includes("i"),r=!n.variables.is("HIDE_TABLEAM")&&/[rmi]/.test(e),s=[...e,...o||t!==void 0?[...e.includes("r")?["t"]:[],.../[rS]/.test(e)?["s"]:[]]:[]],E=['n.nspname as "Schema"','c.relname as "Name"',`${Ea} as "Type"`,'pg_catalog.pg_get_userbyid(c.relowner) as "Owner"',...i?['c2.relname as "Table"']:[],...a?[`CASE c.relpersistence WHEN 'p' THEN 'permanent' WHEN 't' THEN 'temporary' WHEN 'u' THEN 'unlogged' END as "Persistence"`,...r?['am.amname as "Access method"']:[],'pg_catalog.pg_size_pretty(pg_catalog.pg_table_size(c.oid)) as "Size"',`pg_catalog.obj_description(c.oid, 'pg_class') as "Description"`]:[]],l=["pg_catalog.pg_class c",B("c.relnamespace"),...r?["     LEFT JOIN pg_catalog.pg_am am ON am.oid = c.relam"]:[],...i?["     LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = c.oid","     LEFT JOIN pg_catalog.pg_class c2 ON i.indrelid = c2.oid"]:[]],c=o||t!==void 0?[]:[qe[0],"n.nspname !~ '^pg_toast'",qe[1]],T=[`c.relkind IN (${s.map(p=>`'${p}',`).join("")}'')`,...c,...Oe(t,Yn)],R=yield*n.lookUp(`SELECT ${E.join(`,
  `)}
FROM ${l.join(`
`)}
${Ie(T)}ORDER BY 1,2;`);return R?R.rows.length===0&&!n.variables.is("QUIET")?(n.fail(t===void 0?"Did not find any relations.":`Did not find any relation named "${t}".`),!0):(yield*n.show({title:"List of relations",headers:R.fields.map(p=>p.name),right:R.fields.map(Qe),rows:R.rows}),!0):!1}function*la(n,e,{verbose:t,system:a}){const o=[...!a&&e===void 0?["r.rolname !~ '^pg_'"]:[],...Oe(e,{name:"r.rolname"})],i=yield*n.lookUp(`SELECT r.rolname, r.rolsuper, r.rolinherit,
  r.rolcreaterole, r.rolcreatedb, r.rolcanlogin,
  r.rolconnlimit, r.rolvaliduntil,
  r.rolreplication, r.rolbypassrls${t?", pg_catalog.shobj_description(r.oid, 'pg_authid') AS description":""}
FROM pg_catalog.pg_roles r
${Ie(o)}ORDER BY 1;`);return i?(yield*n.show({title:"List of roles",headers:["Role name","Attributes",...t?["Description"]:[]],right:[!1,!1,!1],footers:[],rows:i.rows.map(([r,s,E,l,c,T,R,p,m,N,_])=>{const I=[s==="t"&&"Superuser",E!=="t"&&"No inheritance",l==="t"&&"Create role",c==="t"&&"Create DB",T!=="t"&&"Cannot login",m==="t"&&"Replication",N==="t"&&"Bypass RLS"].filter(Boolean).join(", "),A=Number(R),d=[I,...A===0?["No connections"]:A>0?[`${A} connection${A===1?"":"s"}`]:[],...p?[`Password valid until ${p}`]:[]];return[r,d.join(`
`).replace(/^\n/,`
`),...t?[_]:[]]})}),!0):!1}function*ca(n,e,t){const a=Oe(e,Yn),o=yield*n.lookUp(`SELECT c.oid,
  n.nspname,
  c.relname
FROM pg_catalog.pg_class c
${B("c.relnamespace")}
${Ie(a)}ORDER BY 2, 3;`);if(!o)return!1;if(o.rows.length===0)return n.fail(`Did not find any relation named "${e}".`);for(const[i,r,s]of o.rows)if(!(yield*pa(n,i,`${r}.${s}`,t.verbose)))return!1;return!0}const ve={r:"Table",v:"View",m:"Materialized view",S:"Sequence",i:"Index",I:"Partitioned index",t:"TOAST table",c:"Composite type",f:"Foreign table",p:"Partitioned table"},Ta={p:"plain",m:"main",x:"extended",e:"external"},Ra={p:"pglz",l:"lz4"};function*pa(n,e,t,a){let o=!1;function*i(h){const C=o?null:yield*n.lookUp(h);return C||(o=!0),(C==null?void 0:C.rows)??[]}const r=`'${e}'`,[s]=yield*i(`SELECT c.relchecks, c.relkind, c.relhasindex, c.relhasrules, c.relhastriggers, c.relrowsecurity, c.relforcerowsecurity, c.relispartition, ${a?"pg_catalog.array_to_string(c.reloptions || array(select 'toast.' || x from pg_catalog.unnest(tc.reloptions) x), ', ')":"''"}, c.reltablespace, CASE WHEN c.reloftype = 0 THEN '' ELSE c.reloftype::pg_catalog.regtype::pg_catalog.text END, c.relpersistence, c.relreplident, am.amname
FROM pg_catalog.pg_class c
 LEFT JOIN pg_catalog.pg_class tc ON (c.reltoastrelid = tc.oid)
LEFT JOIN pg_catalog.pg_am am ON (c.relam = am.oid)
WHERE c.oid = ${r};`);if(!s)return n.fail(`Did not find any relation with OID ${e}.`);const[E,l,c,T,R,p,m,N,_,,I,A,d,u]=s,O=h=>h==="t",L=`${A==="u"?`Unlogged ${ve[l][0].toLowerCase()}${ve[l].slice(1)}`:ve[l]} "${t}"`,S=[];if(l==="S"){const[h]=yield*i(`SELECT pg_catalog.format_type(seqtypid, NULL) AS "Type",
       seqstart AS "Start",
       seqmin AS "Minimum",
       seqmax AS "Maximum",
       seqincrement AS "Increment",
       CASE WHEN seqcycle THEN 'yes' ELSE 'no' END AS "Cycles?",
       seqcache AS "Cache"
FROM pg_catalog.pg_sequence
WHERE seqrelid = ${r};`),[C]=yield*i(`SELECT pg_catalog.quote_ident(nspname) || '.' ||
   pg_catalog.quote_ident(relname) || '.' ||
   pg_catalog.quote_ident(attname),
   d.deptype
FROM pg_catalog.pg_class c
INNER JOIN pg_catalog.pg_depend d ON c.oid=d.refobjid
INNER JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
INNER JOIN pg_catalog.pg_attribute a ON (
 a.attrelid=c.oid AND
 a.attnum=d.refobjsubid)
WHERE d.classid='pg_catalog.pg_class'::pg_catalog.regclass
 AND d.refclassid='pg_catalog.pg_class'::pg_catalog.regclass
 AND d.objid=${r}
 AND d.deptype IN ('a', 'i')`);return o?!1:(C&&S.push(C[1]==="a"?`Owned by: ${C[0]}`:`Sequence for identity column: ${C[0]}`),yield*n.show({title:L,headers:["Type","Start","Minimum","Maximum","Increment","Cycles?","Cache"],right:[!1,!0,!0,!0,!0,!1,!0],rows:[h],footers:S}),!0)}const w=l==="i"||l==="I",P="rpmvfc".includes(l),y=a&&"rpm".includes(l)&&!n.variables.is("HIDE_TOAST_COMPRESSION"),v=a&&"riImfp".includes(l),$=yield*i(`SELECT a.attname,
  pg_catalog.format_type(a.atttypid, a.atttypmod),
  ${w?`CASE WHEN a.attnum <= (SELECT i.indnkeyatts FROM pg_catalog.pg_index i WHERE i.indexrelid = ${r}) THEN 'yes' ELSE 'no' END AS is_key,
  pg_catalog.pg_get_indexdef(a.attrelid, a.attnum, TRUE) AS indexdef, NULL, NULL, NULL`:`(SELECT pg_catalog.pg_get_expr(d.adbin, d.adrelid, true)
   FROM pg_catalog.pg_attrdef d
   WHERE d.adrelid = a.attrelid AND d.adnum = a.attnum AND a.atthasdef),
  a.attnotnull,
  (SELECT c.collname FROM pg_catalog.pg_collation c, pg_catalog.pg_type t
   WHERE c.oid = a.attcollation AND t.oid = a.atttypid AND a.attcollation <> t.typcollation) AS attcollation,
  a.attidentity,
  a.attgenerated`},
  a.attstorage, a.attcompression, a.attstattarget, pg_catalog.col_description(a.attrelid, a.attnum)
FROM pg_catalog.pg_attribute a
WHERE a.attrelid = ${r} AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum;`);if(o)return!1;const Q=["Column","Type",...w?["Key?","Definition"]:P?["Collation","Nullable","Default"]:[],...a?["Storage",...y?["Compression"]:[],...v?["Stats target"]:[],..."rvmfcp".includes(l)?["Description"]:[]]:[]],et=Q.map(h=>h==="Stats target"),nt=$.map(([h,C,D,g,b,U,F,G,W,z,re])=>{const k=U==="a"?"generated always as identity":U==="d"?"generated by default as identity":F==="s"?`generated always as (${D}) stored`:F==="v"?`generated always as (${D})`:D;return[h,C,...w?[D,g]:P?[b,O(g)?"not null":null,k]:[],...a?[Ta[G]??"???",...y?[Ra[W]??null]:[],...v?[z==="-1"?null:z]:[],..."rvmfcp".includes(l)?[re]:[]]:[]]}),tt={title:L,headers:Q,right:et,rows:nt.map(h=>h.map(C=>C??"")),footers:S};if(w){const[h]=yield*i(`SELECT i.indisunique, i.indisprimary, i.indisclustered, i.indisvalid,
  (NOT i.indimmediate) AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = i.indrelid AND conindid = i.indexrelid AND contype IN ('p','u','x') AND condeferrable) AS condeferrable,
  (NOT i.indimmediate) AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = i.indrelid AND conindid = i.indexrelid AND contype IN ('p','u','x') AND condeferred) AS condeferred,
i.indisreplident,
i.indnullsnotdistinct,
  a.amname, c2.relname, pg_catalog.pg_get_expr(i.indpred, i.indrelid, true), n.nspname
FROM pg_catalog.pg_index i, pg_catalog.pg_class c, pg_catalog.pg_class c2, pg_catalog.pg_am a, pg_catalog.pg_namespace n
WHERE i.indexrelid = c.oid AND c.oid = ${r} AND c.relam = a.oid
AND i.indrelid = c2.oid AND n.oid = c2.relnamespace;`);if(!h)return!1;const[C,D,g,b,U,F,G,W,z,re,k,Pe]=h;S.push(`${O(D)?"primary key, ":O(C)?`unique${O(W)?" nulls not distinct":""}, `:""}${z}, for table "${Pe}.${re}"${k?`, predicate (${k})`:""}${O(g)?", clustered":""}${O(b)?"":", invalid"}${O(U)?", deferrable":""}${O(F)?", initially deferred":""}${O(G)?", replica identity":""}`)}else if((l==="v"||l==="m")&&a){const[[h]=[""]]=yield*i(`SELECT pg_catalog.pg_get_viewdef('${e}'::pg_catalog.oid, true);`);S.push("View definition:",...h.split(`
`))}if("rmfpIt".includes(l)?yield*at():l==="v"&&(yield*Ze("r.rulename != '_RETURN'")),O(R)&&(yield*rt()),"rmfp".includes(l)&&(yield*st()),a&&_&&S.push(`Options: ${_}`),o)return!1;return yield*n.show(tt),!0;function*at(){if(O(N)){const[g]=yield*i(`SELECT inhparent::pg_catalog.regclass,
  pg_catalog.pg_get_expr(c.relpartbound, c.oid),
  inhdetachpending, ${a?"pg_catalog.pg_get_partition_constraintdef(c.oid)":"NULL"}
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_inherits i ON c.oid = inhrelid
WHERE c.oid = ${r};`);g&&S.push(`Partition of: ${g[0]} ${g[1]}${O(g[2])?" DETACH PENDING":""}`,...a?[g[3]?`Partition constraint: ${g[3]}`:"No partition constraint"]:[])}if(l==="p"){const[g]=yield*i(`SELECT pg_catalog.pg_get_partkeydef('${e}'::pg_catalog.oid);`);g&&S.push(`Partition key: ${g[0]}`)}if(O(c)){const g=yield*i(`SELECT c2.relname, i.indisprimary, i.indisunique, i.indisclustered, i.indisvalid, pg_catalog.pg_get_indexdef(i.indexrelid, 0, true),
  pg_catalog.pg_get_constraintdef(con.oid, true), contype, condeferrable, condeferred, i.indisreplident, c2.reltablespace
FROM pg_catalog.pg_class c, pg_catalog.pg_class c2, pg_catalog.pg_index i
  LEFT JOIN pg_catalog.pg_constraint con ON (conrelid = i.indrelid AND conindid = i.indexrelid AND contype IN ('p','u','x'))
WHERE c.oid = ${r} AND c.oid = i.indrelid AND i.indexrelid = c2.oid
ORDER BY i.indisprimary DESC, c2.relname;`);g.length>0&&S.push("Indexes:");for(const[b,U,F,G,W,z,re,k,Pe,Et,lt]of g){const ct=k==="x"?` ${re}`:`${O(U)?" PRIMARY KEY,":O(F)?k==="u"?" UNIQUE CONSTRAINT,":" UNIQUE,":""} ${z.replace(/^.*? USING /s,"")}${O(Pe)?" DEFERRABLE":""}${O(Et)?" INITIALLY DEFERRED":""}`;S.push(`    "${b}"${ct}${O(G)?" CLUSTER":""}${O(W)?"":" INVALID"}${O(lt)?" REPLICA IDENTITY":""}`)}}if(Number(E)>0){const g=yield*i(`SELECT r.conname, pg_catalog.pg_get_constraintdef(r.oid, true)
FROM pg_catalog.pg_constraint r
WHERE r.conrelid = ${r} AND r.contype = 'c'
ORDER BY 1;`);g.length>0&&S.push("Check constraints:",...g.map(([b,U])=>`    "${b}" ${U}`))}const h=O(N)||l==="p",C=yield*i(h?`SELECT conrelid = ${r}::pg_catalog.regclass AS sametable,
       conname,
       pg_catalog.pg_get_constraintdef(oid, true) AS condef,
       conrelid::pg_catalog.regclass AS ontable
  FROM pg_catalog.pg_constraint,
       pg_catalog.pg_partition_ancestors(${r})
 WHERE conrelid = relid AND contype = 'f' AND conparentid = 0
ORDER BY sametable DESC, conname;`:`SELECT true as sametable, conname,
  pg_catalog.pg_get_constraintdef(r.oid, true) as condef,
  conrelid::pg_catalog.regclass AS ontable
FROM pg_catalog.pg_constraint r
WHERE r.conrelid = ${r} AND r.contype = 'f'
     AND conparentid = 0
ORDER BY conname`);C.length>0&&S.push("Foreign-key constraints:",...C.map(([g,b,U,F])=>O(g)?`    "${b}" ${U}`:`    TABLE "${F}" CONSTRAINT "${b}" ${U}`));const D=yield*i(`SELECT conname, conrelid::pg_catalog.regclass AS ontable,
       pg_catalog.pg_get_constraintdef(oid, true) AS condef
  FROM pg_catalog.pg_constraint c
 WHERE confrelid IN (SELECT pg_catalog.pg_partition_ancestors(${r})
                     UNION ALL VALUES (${r}::pg_catalog.regclass))
       AND contype = 'f' AND conparentid = 0
ORDER BY conname;`);D.length>0&&S.push("Referenced by:",...D.map(([g,b,U])=>`    TABLE "${b}" CONSTRAINT "${g}" ${U}`)),yield*ot(),yield*it(),O(T)&&l!=="m"&&(yield*Ze())}function*ot(){const h=yield*i(`SELECT pol.polname, pol.polpermissive,
  CASE WHEN pol.polroles = '{0}' THEN NULL ELSE pg_catalog.array_to_string(array(select rolname from pg_catalog.pg_roles where oid = any (pol.polroles) order by 1),',') END,
  pg_catalog.pg_get_expr(pol.polqual, pol.polrelid),
  pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid),
  CASE pol.polcmd
    WHEN 'r' THEN 'SELECT'
    WHEN 'a' THEN 'INSERT'
    WHEN 'w' THEN 'UPDATE'
    WHEN 'd' THEN 'DELETE'
    END AS cmd
FROM pg_catalog.pg_policy pol
WHERE pol.polrelid = ${r} ORDER BY 1;`);O(p)?S.push(`Policies${O(m)?" (forced row security enabled)":h.length===0?" (row security enabled)":""}:${h.length===0?" (none)":""}`):h.length>0&&S.push("Policies (row security disabled):");for(const[C,D,g,b,U,F]of h){const G=[`    POLICY "${C}"${O(D)?"":" AS RESTRICTIVE"}${F?` FOR ${F}`:""}`,...g?[`      TO ${g}`]:[],...b?[`      USING (${b})`]:[],...U?[`      WITH CHECK (${U})`]:[]];S.push(...G)}}function*it(){const h=yield*i(`SELECT oid, stxrelid::pg_catalog.regclass, stxnamespace::pg_catalog.regnamespace::pg_catalog.text AS nsp, stxname,
pg_catalog.pg_get_statisticsobjdef_columns(oid) AS columns,
  'd' = any(stxkind) AS ndist_enabled,
  'f' = any(stxkind) AS deps_enabled,
  'm' = any(stxkind) AS mcv_enabled
FROM pg_catalog.pg_statistic_ext
WHERE stxrelid = ${r}
ORDER BY nsp, stxname;`);h.length>0&&S.push("Statistics objects:");for(const[,C,D,g,b,U,F,G]of h){const W=[O(U)&&"ndistinct",O(F)&&"dependencies",O(G)&&"mcv"].filter(Boolean);S.push(`    "${D}.${g}"${W.length<3?` (${W.join(", ")})`:""} ON ${b} FROM ${C}`)}}function*Ze(h=""){if(!O(T))return;const C=yield*i(`SELECT r.rulename, trim(trailing ';' from pg_catalog.pg_get_ruledef(r.oid, true)), ev_enabled
FROM pg_catalog.pg_rewrite r
WHERE r.ev_class = ${r}${h?` AND ${h}`:""} ORDER BY 1;`);for(const[D,g]of[["O","Rules:"],["D","Disabled rules:"],["A","Rules firing always:"],["R","Rules firing on replica only:"]]){const b=C.filter(([,,U])=>U===D);b.length>0&&S.push(g,...b.map(([,U])=>`    ${U.replace(/^CREATE RULE /,"")}`))}}function*rt(){const h=yield*i(`SELECT t.tgname, pg_catalog.pg_get_triggerdef(t.oid, true), t.tgenabled, t.tgisinternal,
  CASE WHEN t.tgparentid != 0 THEN
    (SELECT u.tgrelid::pg_catalog.regclass
     FROM pg_catalog.pg_trigger AS u,
          pg_catalog.pg_partition_ancestors(t.tgrelid) WITH ORDINALITY AS a(relid, depth)
     WHERE u.tgname = t.tgname AND u.tgrelid = a.relid
           AND u.tgparentid = 0
     ORDER BY a.depth LIMIT 1)
  END AS parent
FROM pg_catalog.pg_trigger t
WHERE t.tgrelid = ${r} AND (NOT t.tgisinternal OR (t.tgisinternal AND t.tgenabled = 'D'))
ORDER BY 1;`),C=[["Triggers:",D=>D==="O"],["Disabled user triggers:",(D,g)=>D==="D"&&!g],["Disabled internal triggers:",(D,g)=>D==="D"&&g],["Triggers firing always:",D=>D==="A"],["Triggers firing on replica only:",D=>D==="R"]];for(const[D,g]of C){const b=h.filter(([,,U,F])=>g(U,O(F)));b.length>0&&S.push(D,...b.map(([,U,,,F])=>`    ${U.slice(U.indexOf(" TRIGGER ")+9)}${F?`, ON TABLE ${F}`:""}`))}}function*st(){const h=yield*i(`SELECT c.oid::pg_catalog.regclass
FROM pg_catalog.pg_class c, pg_catalog.pg_inherits i
WHERE c.oid = i.inhparent AND i.inhrelid = ${r}
  AND c.relkind != 'p' AND c.relkind != 'I'
ORDER BY inhseqno;`);h.length>0&&S.push(...h.map(([g],b)=>`${b===0?"Inherits: ":" ".repeat(10)}${g}${b<h.length-1?",":""}`));const C=yield*i(`SELECT c.oid::pg_catalog.regclass, c.relkind, inhdetachpending, pg_catalog.pg_get_expr(c.relpartbound, c.oid)
FROM pg_catalog.pg_class c, pg_catalog.pg_inherits i
WHERE c.oid = i.inhrelid AND i.inhparent = ${r}
ORDER BY pg_catalog.pg_get_expr(c.relpartbound, c.oid) = 'DEFAULT', c.oid::pg_catalog.regclass::pg_catalog.text;`),D=l==="p";if(D&&C.length===0)S.push("Number of partitions: 0");else if(C.length>0&&!a)S.push(`Number of ${D?"partitions":"child tables"}: ${C.length} (Use \\d+ to list them.)`);else if(C.length>0){const g=D?"Partitions":"Child tables";S.push(...C.map(([b,U,F,G],W)=>`${W===0?`${g}: `:" ".repeat(g.length+2)}${b}${D?` ${G}`:""}${U==="p"||U==="I"?", PARTITIONED":U==="f"?", FOREIGN":""}${O(F)?" (DETACH PENDING)":""}${W<C.length-1?",":""}`))}I&&S.push(`Typed table of type: ${I}`),a&&"rm".includes(l)&&d!=="d"&&d!=="i"&&S.push(`Replica Identity: ${d==="f"?"FULL":d==="n"?"NOTHING":"???"}`),a&&"rmp".includes(l)&&u&&!n.variables.is("HIDE_TABLEAM")&&S.push(`Access method: ${u}`)}}function*mn(n,e,t,a=!1){const o=e.startsWith("sv");if(!t)return a?o?`CREATE VIEW  AS
 SELECT 
  -- something...
`:`CREATE FUNCTION  ( )
 RETURNS 
 LANGUAGE 
 -- common options:  IMMUTABLE  STABLE  STRICT  SECURITY DEFINER
AS $function$

$function$
`:n.fail(o?"view name is required":"function name is required");const i=yield*n.lookUp(`SELECT ${xn(t)}::pg_catalog.${o?"regclass":t.includes("(")?"regprocedure":"regproc"}::pg_catalog.oid`,!0);if(!i)return!1;const r=i.rows[0][0],s=yield*n.lookUp(o?`SELECT 'CREATE OR REPLACE VIEW ' || pg_catalog.quote_ident(nspname) || '.' || pg_catalog.quote_ident(relname) || E' AS\\n' || pg_catalog.pg_get_viewdef(c.oid, true), relkind, nspname || '.' || relname FROM pg_catalog.pg_class c LEFT JOIN pg_catalog.pg_namespace n ON c.relnamespace = n.oid WHERE c.oid = ${r}`:`SELECT pg_catalog.pg_get_functiondef(${r})`);if(!s)return!1;if(o&&s.rows[0][1]!=="v")return n.fail(`"${s.rows[0][2]}" is not a view`);const E=s.rows[0][0].replace(/;?\n?$/,`
`);if(a)return E;let l=o?1:0;const c=E.replace(/\n$/,"").split(`
`).map(T=>(!o&&l===0&&/^(?:AS |BEGIN |RETURN )/.test(T)&&(l=1),l===0?`        ${T}
`:`${String(l++).padEnd(7)} ${T}
`));return yield*n.page(e.endsWith("+")?c.join(""):E),!0}const ma=["abort the current transaction","ABORT [ WORK | TRANSACTION ] [ AND [ NO ] CHAIN ]","sql-abort.html"],Aa=["collect statistics about a database",`ANALYZE [ ( option [, ...] ) ] [ table_and_columns [, ...] ]
ANALYZE [ VERBOSE ] [ table_and_columns [, ...] ]

where option can be one of:

    VERBOSE [ boolean ]
    SKIP_LOCKED [ boolean ]
    BUFFER_USAGE_LIMIT size

and table_and_columns is:

    table_name [ ( column_name [, ...] ) ]`,"sql-analyze.html"],da=["start a transaction block",`BEGIN [ WORK | TRANSACTION ] [ transaction_mode [, ...] ]

where transaction_mode is one of:

    ISOLATION LEVEL { SERIALIZABLE | REPEATABLE READ | READ COMMITTED | READ UNCOMMITTED }
    READ WRITE | READ ONLY
    [ NOT ] DEFERRABLE`,"sql-begin.html"],Sa=["invoke a procedure","CALL name ( [ argument ] [, ...] )","sql-call.html"],Na=["force a write-ahead log checkpoint","CHECKPOINT","sql-checkpoint.html"],ua=["close a cursor","CLOSE { name | ALL }","sql-close.html"],Oa=["cluster a table according to an index",`CLUSTER [VERBOSE] table_name [ USING index_name ]
CLUSTER ( option [, ...] ) table_name [ USING index_name ]
CLUSTER [VERBOSE]

where option can be one of:

    VERBOSE [ boolean ]`,"sql-cluster.html"],Ia=["define or change the comment of an object",`COMMENT ON
{
  ACCESS METHOD object_name |
  AGGREGATE aggregate_name ( aggregate_signature ) |
  CAST (source_type AS target_type) |
  COLLATION object_name |
  COLUMN relation_name.column_name |
  CONSTRAINT constraint_name ON table_name |
  CONSTRAINT constraint_name ON DOMAIN domain_name |
  CONVERSION object_name |
  DATABASE object_name |
  DOMAIN object_name |
  EXTENSION object_name |
  EVENT TRIGGER object_name |
  FOREIGN DATA WRAPPER object_name |
  FOREIGN TABLE object_name |
  FUNCTION function_name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ] |
  INDEX object_name |
  LARGE OBJECT large_object_oid |
  MATERIALIZED VIEW object_name |
  OPERATOR operator_name (left_type, right_type) |
  OPERATOR CLASS object_name USING index_method |
  OPERATOR FAMILY object_name USING index_method |
  POLICY policy_name ON table_name |
  [ PROCEDURAL ] LANGUAGE object_name |
  PROCEDURE procedure_name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ] |
  PUBLICATION object_name |
  ROLE object_name |
  ROUTINE routine_name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ] |
  RULE rule_name ON table_name |
  SCHEMA object_name |
  SEQUENCE object_name |
  SERVER object_name |
  STATISTICS object_name |
  SUBSCRIPTION object_name |
  TABLE object_name |
  TABLESPACE object_name |
  TEXT SEARCH CONFIGURATION object_name |
  TEXT SEARCH DICTIONARY object_name |
  TEXT SEARCH PARSER object_name |
  TEXT SEARCH TEMPLATE object_name |
  TRANSFORM FOR type_name LANGUAGE lang_name |
  TRIGGER trigger_name ON table_name |
  TYPE object_name |
  VIEW object_name
} IS { string_literal | NULL }

where aggregate_signature is:

* |
[ argmode ] [ argname ] argtype [ , ... ] |
[ [ argmode ] [ argname ] argtype [ , ... ] ] ORDER BY [ argmode ] [ argname ] argtype [ , ... ]`,"sql-comment.html"],_a=["commit the current transaction","COMMIT [ WORK | TRANSACTION ] [ AND [ NO ] CHAIN ]","sql-commit.html"],La=["copy data between a file and a table",`COPY table_name [ ( column_name [, ...] ) ]
    FROM { 'filename' | PROGRAM 'command' | STDIN }
    [ [ WITH ] ( option [, ...] ) ]
    [ WHERE condition ]

COPY { table_name [ ( column_name [, ...] ) ] | ( query ) }
    TO { 'filename' | PROGRAM 'command' | STDOUT }
    [ [ WITH ] ( option [, ...] ) ]

where option can be one of:

    FORMAT format_name
    FREEZE [ boolean ]
    DELIMITER 'delimiter_character'
    NULL 'null_string'
    DEFAULT 'default_string'
    HEADER [ boolean | MATCH ]
    QUOTE 'quote_character'
    ESCAPE 'escape_character'
    FORCE_QUOTE { ( column_name [, ...] ) | * }
    FORCE_NOT_NULL ( column_name [, ...] )
    FORCE_NULL ( column_name [, ...] )
    ENCODING 'encoding_name'`,"sql-copy.html"],ga=["deallocate a prepared statement","DEALLOCATE [ PREPARE ] { name | ALL }","sql-deallocate.html"],fa=["define a cursor",`DECLARE name [ BINARY ] [ ASENSITIVE | INSENSITIVE ] [ [ NO ] SCROLL ]
    CURSOR [ { WITH | WITHOUT } HOLD ] FOR query`,"sql-declare.html"],ha=["delete rows of a table",`[ WITH [ RECURSIVE ] with_query [, ...] ]
DELETE FROM [ ONLY ] table_name [ * ] [ [ AS ] alias ]
    [ USING from_item [, ...] ]
    [ WHERE condition | WHERE CURRENT OF cursor_name ]
    [ RETURNING { * | output_expression [ [ AS ] output_name ] } [, ...] ]`,"sql-delete.html"],Ca=["discard session state","DISCARD { ALL | PLANS | SEQUENCES | TEMPORARY | TEMP }","sql-discard.html"],Da=["execute an anonymous code block","DO [ LANGUAGE lang_name ] code","sql-do.html"],Ua=["commit the current transaction","END [ WORK | TRANSACTION ] [ AND [ NO ] CHAIN ]","sql-end.html"],ba=["execute a prepared statement","EXECUTE name [ ( parameter [, ...] ) ]","sql-execute.html"],ya=["show the execution plan of a statement",`EXPLAIN [ ( option [, ...] ) ] statement
EXPLAIN [ ANALYZE ] [ VERBOSE ] statement

where option can be one of:

    ANALYZE [ boolean ]
    VERBOSE [ boolean ]
    COSTS [ boolean ]
    SETTINGS [ boolean ]
    GENERIC_PLAN [ boolean ]
    BUFFERS [ boolean ]
    WAL [ boolean ]
    TIMING [ boolean ]
    SUMMARY [ boolean ]
    FORMAT { TEXT | XML | JSON | YAML }`,"sql-explain.html"],Pa=["retrieve rows from a query using a cursor",`FETCH [ direction ] [ FROM | IN ] cursor_name

where direction can be one of:

    NEXT
    PRIOR
    FIRST
    LAST
    ABSOLUTE count
    RELATIVE count
    count
    ALL
    FORWARD
    FORWARD count
    FORWARD ALL
    BACKWARD
    BACKWARD count
    BACKWARD ALL`,"sql-fetch.html"],wa=["define access privileges",`GRANT { { SELECT | INSERT | UPDATE | DELETE | TRUNCATE | REFERENCES | TRIGGER }
    [, ...] | ALL [ PRIVILEGES ] }
    ON { [ TABLE ] table_name [, ...]
         | ALL TABLES IN SCHEMA schema_name [, ...] }
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { { SELECT | INSERT | UPDATE | REFERENCES } ( column_name [, ...] )
    [, ...] | ALL [ PRIVILEGES ] ( column_name [, ...] ) }
    ON [ TABLE ] table_name [, ...]
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { { USAGE | SELECT | UPDATE }
    [, ...] | ALL [ PRIVILEGES ] }
    ON { SEQUENCE sequence_name [, ...]
         | ALL SEQUENCES IN SCHEMA schema_name [, ...] }
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { { CREATE | CONNECT | TEMPORARY | TEMP } [, ...] | ALL [ PRIVILEGES ] }
    ON DATABASE database_name [, ...]
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { USAGE | ALL [ PRIVILEGES ] }
    ON DOMAIN domain_name [, ...]
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { USAGE | ALL [ PRIVILEGES ] }
    ON FOREIGN DATA WRAPPER fdw_name [, ...]
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { USAGE | ALL [ PRIVILEGES ] }
    ON FOREIGN SERVER server_name [, ...]
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { EXECUTE | ALL [ PRIVILEGES ] }
    ON { { FUNCTION | PROCEDURE | ROUTINE } routine_name [ ( [ [ argmode ] [ arg_name ] arg_type [, ...] ] ) ] [, ...]
         | ALL { FUNCTIONS | PROCEDURES | ROUTINES } IN SCHEMA schema_name [, ...] }
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { USAGE | ALL [ PRIVILEGES ] }
    ON LANGUAGE lang_name [, ...]
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { { SELECT | UPDATE } [, ...] | ALL [ PRIVILEGES ] }
    ON LARGE OBJECT loid [, ...]
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { { SET | ALTER SYSTEM } [, ... ] | ALL [ PRIVILEGES ] }
    ON PARAMETER configuration_parameter [, ...]
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { { CREATE | USAGE } [, ...] | ALL [ PRIVILEGES ] }
    ON SCHEMA schema_name [, ...]
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { CREATE | ALL [ PRIVILEGES ] }
    ON TABLESPACE tablespace_name [, ...]
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT { USAGE | ALL [ PRIVILEGES ] }
    ON TYPE type_name [, ...]
    TO role_specification [, ...] [ WITH GRANT OPTION ]
    [ GRANTED BY role_specification ]

GRANT role_name [, ...] TO role_specification [, ...]
    [ WITH { ADMIN | INHERIT | SET } { OPTION | TRUE | FALSE } ]
    [ GRANTED BY role_specification ]

where role_specification can be:

    [ GROUP ] role_name
  | PUBLIC
  | CURRENT_ROLE
  | CURRENT_USER
  | SESSION_USER`,"sql-grant.html"],Ma=["create new rows in a table",`[ WITH [ RECURSIVE ] with_query [, ...] ]
INSERT INTO table_name [ AS alias ] [ ( column_name [, ...] ) ]
    [ OVERRIDING { SYSTEM | USER } VALUE ]
    { DEFAULT VALUES | VALUES ( { expression | DEFAULT } [, ...] ) [, ...] | query }
    [ ON CONFLICT [ conflict_target ] conflict_action ]
    [ RETURNING { * | output_expression [ [ AS ] output_name ] } [, ...] ]

where conflict_target can be one of:

    ( { index_column_name | ( index_expression ) } [ COLLATE collation ] [ opclass ] [, ...] ) [ WHERE index_predicate ]
    ON CONSTRAINT constraint_name

and conflict_action is one of:

    DO NOTHING
    DO UPDATE SET { column_name = { expression | DEFAULT } |
                    ( column_name [, ...] ) = [ ROW ] ( { expression | DEFAULT } [, ...] ) |
                    ( column_name [, ...] ) = ( sub-SELECT )
                  } [, ...]
              [ WHERE condition ]`,"sql-insert.html"],Fa=["listen for a notification","LISTEN channel","sql-listen.html"],va=["load a shared library file","LOAD 'filename'","sql-load.html"],$a=["lock a table",`LOCK [ TABLE ] [ ONLY ] name [ * ] [, ...] [ IN lockmode MODE ] [ NOWAIT ]

where lockmode is one of:

    ACCESS SHARE | ROW SHARE | ROW EXCLUSIVE | SHARE UPDATE EXCLUSIVE
    | SHARE | SHARE ROW EXCLUSIVE | EXCLUSIVE | ACCESS EXCLUSIVE`,"sql-lock.html"],Ha=["conditionally insert, update, or delete rows of a table",`[ WITH with_query [, ...] ]
MERGE INTO [ ONLY ] target_table_name [ * ] [ [ AS ] target_alias ]
    USING data_source ON join_condition
    when_clause [...]

where data_source is:

    { [ ONLY ] source_table_name [ * ] | ( source_query ) } [ [ AS ] source_alias ]

and when_clause is:

    { WHEN MATCHED [ AND condition ] THEN { merge_update | merge_delete | DO NOTHING } |
      WHEN NOT MATCHED [ AND condition ] THEN { merge_insert | DO NOTHING } }

and merge_insert is:

    INSERT [( column_name [, ...] )]
        [ OVERRIDING { SYSTEM | USER } VALUE ]
        { VALUES ( { expression | DEFAULT } [, ...] ) | DEFAULT VALUES }

and merge_update is:

    UPDATE SET { column_name = { expression | DEFAULT } |
                 ( column_name [, ...] ) = [ ROW ] ( { expression | DEFAULT } [, ...] ) |
                 ( column_name [, ...] ) = ( sub-SELECT )
               } [, ...]

and merge_delete is:

    DELETE`,"sql-merge.html"],xa=["position a cursor",`MOVE [ direction ] [ FROM | IN ] cursor_name

where direction can be one of:

    NEXT
    PRIOR
    FIRST
    LAST
    ABSOLUTE count
    RELATIVE count
    count
    ALL
    FORWARD
    FORWARD count
    FORWARD ALL
    BACKWARD
    BACKWARD count
    BACKWARD ALL`,"sql-move.html"],Ga=["generate a notification","NOTIFY channel [ , payload ]","sql-notify.html"],Wa=["prepare a statement for execution","PREPARE name [ ( data_type [, ...] ) ] AS statement","sql-prepare.html"],Ba=["rebuild indexes",`REINDEX [ ( option [, ...] ) ] { INDEX | TABLE | SCHEMA } [ CONCURRENTLY ] name
REINDEX [ ( option [, ...] ) ] { DATABASE | SYSTEM } [ CONCURRENTLY ] [ name ]

where option can be one of:

    CONCURRENTLY [ boolean ]
    TABLESPACE new_tablespace
    VERBOSE [ boolean ]`,"sql-reindex.html"],Ya=["restore the value of a run-time parameter to the default value",`RESET configuration_parameter
RESET ALL`,"sql-reset.html"],Va=["remove access privileges",`REVOKE [ GRANT OPTION FOR ]
    { { SELECT | INSERT | UPDATE | DELETE | TRUNCATE | REFERENCES | TRIGGER }
    [, ...] | ALL [ PRIVILEGES ] }
    ON { [ TABLE ] table_name [, ...]
         | ALL TABLES IN SCHEMA schema_name [, ...] }
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { { SELECT | INSERT | UPDATE | REFERENCES } ( column_name [, ...] )
    [, ...] | ALL [ PRIVILEGES ] ( column_name [, ...] ) }
    ON [ TABLE ] table_name [, ...]
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { { USAGE | SELECT | UPDATE }
    [, ...] | ALL [ PRIVILEGES ] }
    ON { SEQUENCE sequence_name [, ...]
         | ALL SEQUENCES IN SCHEMA schema_name [, ...] }
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { { CREATE | CONNECT | TEMPORARY | TEMP } [, ...] | ALL [ PRIVILEGES ] }
    ON DATABASE database_name [, ...]
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { USAGE | ALL [ PRIVILEGES ] }
    ON DOMAIN domain_name [, ...]
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { USAGE | ALL [ PRIVILEGES ] }
    ON FOREIGN DATA WRAPPER fdw_name [, ...]
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { USAGE | ALL [ PRIVILEGES ] }
    ON FOREIGN SERVER server_name [, ...]
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { EXECUTE | ALL [ PRIVILEGES ] }
    ON { { FUNCTION | PROCEDURE | ROUTINE } function_name [ ( [ [ argmode ] [ arg_name ] arg_type [, ...] ] ) ] [, ...]
         | ALL { FUNCTIONS | PROCEDURES | ROUTINES } IN SCHEMA schema_name [, ...] }
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { USAGE | ALL [ PRIVILEGES ] }
    ON LANGUAGE lang_name [, ...]
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { { SELECT | UPDATE } [, ...] | ALL [ PRIVILEGES ] }
    ON LARGE OBJECT loid [, ...]
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { { SET | ALTER SYSTEM } [, ...] | ALL [ PRIVILEGES ] }
    ON PARAMETER configuration_parameter [, ...]
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { { CREATE | USAGE } [, ...] | ALL [ PRIVILEGES ] }
    ON SCHEMA schema_name [, ...]
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { CREATE | ALL [ PRIVILEGES ] }
    ON TABLESPACE tablespace_name [, ...]
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { USAGE | ALL [ PRIVILEGES ] }
    ON TYPE type_name [, ...]
    FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

REVOKE [ { ADMIN | INHERIT | SET } OPTION FOR ]
    role_name [, ...] FROM role_specification [, ...]
    [ GRANTED BY role_specification ]
    [ CASCADE | RESTRICT ]

where role_specification can be:

    [ GROUP ] role_name
  | PUBLIC
  | CURRENT_ROLE
  | CURRENT_USER
  | SESSION_USER`,"sql-revoke.html"],qa=["abort the current transaction","ROLLBACK [ WORK | TRANSACTION ] [ AND [ NO ] CHAIN ]","sql-rollback.html"],Xa=["define a new savepoint within the current transaction","SAVEPOINT savepoint_name","sql-savepoint.html"],ka=["retrieve rows from a table or view",`[ WITH [ RECURSIVE ] with_query [, ...] ]
SELECT [ ALL | DISTINCT [ ON ( expression [, ...] ) ] ]
    [ { * | expression [ [ AS ] output_name ] } [, ...] ]
    [ FROM from_item [, ...] ]
    [ WHERE condition ]
    [ GROUP BY [ ALL | DISTINCT ] grouping_element [, ...] ]
    [ HAVING condition ]
    [ WINDOW window_name AS ( window_definition ) [, ...] ]
    [ { UNION | INTERSECT | EXCEPT } [ ALL | DISTINCT ] select ]
    [ ORDER BY expression [ ASC | DESC | USING operator ] [ NULLS { FIRST | LAST } ] [, ...] ]
    [ LIMIT { count | ALL } ]
    [ OFFSET start [ ROW | ROWS ] ]
    [ FETCH { FIRST | NEXT } [ count ] { ROW | ROWS } { ONLY | WITH TIES } ]
    [ FOR { UPDATE | NO KEY UPDATE | SHARE | KEY SHARE } [ OF table_name [, ...] ] [ NOWAIT | SKIP LOCKED ] [...] ]

where from_item can be one of:

    [ ONLY ] table_name [ * ] [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
                [ TABLESAMPLE sampling_method ( argument [, ...] ) [ REPEATABLE ( seed ) ] ]
    [ LATERAL ] ( select ) [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
    with_query_name [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
    [ LATERAL ] function_name ( [ argument [, ...] ] )
                [ WITH ORDINALITY ] [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
    [ LATERAL ] function_name ( [ argument [, ...] ] ) [ AS ] alias ( column_definition [, ...] )
    [ LATERAL ] function_name ( [ argument [, ...] ] ) AS ( column_definition [, ...] )
    [ LATERAL ] ROWS FROM( function_name ( [ argument [, ...] ] ) [ AS ( column_definition [, ...] ) ] [, ...] )
                [ WITH ORDINALITY ] [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
    from_item join_type from_item { ON join_condition | USING ( join_column [, ...] ) [ AS join_using_alias ] }
    from_item NATURAL join_type from_item
    from_item CROSS JOIN from_item

and grouping_element can be one of:

    ( )
    expression
    ( expression [, ...] )
    ROLLUP ( { expression | ( expression [, ...] ) } [, ...] )
    CUBE ( { expression | ( expression [, ...] ) } [, ...] )
    GROUPING SETS ( grouping_element [, ...] )

and with_query is:

    with_query_name [ ( column_name [, ...] ) ] AS [ [ NOT ] MATERIALIZED ] ( select | values | insert | update | delete )
        [ SEARCH { BREADTH | DEPTH } FIRST BY column_name [, ...] SET search_seq_col_name ]
        [ CYCLE column_name [, ...] SET cycle_mark_col_name [ TO cycle_mark_value DEFAULT cycle_mark_default ] USING cycle_path_col_name ]

TABLE [ ONLY ] table_name [ * ]`,"sql-select.html"],ja=["change a run-time parameter",`SET [ SESSION | LOCAL ] configuration_parameter { TO | = } { value | 'value' | DEFAULT }
SET [ SESSION | LOCAL ] TIME ZONE { value | 'value' | LOCAL | DEFAULT }`,"sql-set.html"],Ka=["show the value of a run-time parameter",`SHOW name
SHOW ALL`,"sql-show.html"],Qa=["retrieve rows from a table or view",`[ WITH [ RECURSIVE ] with_query [, ...] ]
SELECT [ ALL | DISTINCT [ ON ( expression [, ...] ) ] ]
    [ { * | expression [ [ AS ] output_name ] } [, ...] ]
    [ FROM from_item [, ...] ]
    [ WHERE condition ]
    [ GROUP BY [ ALL | DISTINCT ] grouping_element [, ...] ]
    [ HAVING condition ]
    [ WINDOW window_name AS ( window_definition ) [, ...] ]
    [ { UNION | INTERSECT | EXCEPT } [ ALL | DISTINCT ] select ]
    [ ORDER BY expression [ ASC | DESC | USING operator ] [ NULLS { FIRST | LAST } ] [, ...] ]
    [ LIMIT { count | ALL } ]
    [ OFFSET start [ ROW | ROWS ] ]
    [ FETCH { FIRST | NEXT } [ count ] { ROW | ROWS } { ONLY | WITH TIES } ]
    [ FOR { UPDATE | NO KEY UPDATE | SHARE | KEY SHARE } [ OF table_name [, ...] ] [ NOWAIT | SKIP LOCKED ] [...] ]

where from_item can be one of:

    [ ONLY ] table_name [ * ] [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
                [ TABLESAMPLE sampling_method ( argument [, ...] ) [ REPEATABLE ( seed ) ] ]
    [ LATERAL ] ( select ) [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
    with_query_name [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
    [ LATERAL ] function_name ( [ argument [, ...] ] )
                [ WITH ORDINALITY ] [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
    [ LATERAL ] function_name ( [ argument [, ...] ] ) [ AS ] alias ( column_definition [, ...] )
    [ LATERAL ] function_name ( [ argument [, ...] ] ) AS ( column_definition [, ...] )
    [ LATERAL ] ROWS FROM( function_name ( [ argument [, ...] ] ) [ AS ( column_definition [, ...] ) ] [, ...] )
                [ WITH ORDINALITY ] [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
    from_item join_type from_item { ON join_condition | USING ( join_column [, ...] ) [ AS join_using_alias ] }
    from_item NATURAL join_type from_item
    from_item CROSS JOIN from_item

and grouping_element can be one of:

    ( )
    expression
    ( expression [, ...] )
    ROLLUP ( { expression | ( expression [, ...] ) } [, ...] )
    CUBE ( { expression | ( expression [, ...] ) } [, ...] )
    GROUPING SETS ( grouping_element [, ...] )

and with_query is:

    with_query_name [ ( column_name [, ...] ) ] AS [ [ NOT ] MATERIALIZED ] ( select | values | insert | update | delete )
        [ SEARCH { BREADTH | DEPTH } FIRST BY column_name [, ...] SET search_seq_col_name ]
        [ CYCLE column_name [, ...] SET cycle_mark_col_name [ TO cycle_mark_value DEFAULT cycle_mark_default ] USING cycle_path_col_name ]

TABLE [ ONLY ] table_name [ * ]`,"sql-select.html"],za=["empty a table or set of tables",`TRUNCATE [ TABLE ] [ ONLY ] name [ * ] [, ... ]
    [ RESTART IDENTITY | CONTINUE IDENTITY ] [ CASCADE | RESTRICT ]`,"sql-truncate.html"],Za=["stop listening for a notification","UNLISTEN { channel | * }","sql-unlisten.html"],Ja=["update rows of a table",`[ WITH [ RECURSIVE ] with_query [, ...] ]
UPDATE [ ONLY ] table_name [ * ] [ [ AS ] alias ]
    SET { column_name = { expression | DEFAULT } |
          ( column_name [, ...] ) = [ ROW ] ( { expression | DEFAULT } [, ...] ) |
          ( column_name [, ...] ) = ( sub-SELECT )
        } [, ...]
    [ FROM from_item [, ...] ]
    [ WHERE condition | WHERE CURRENT OF cursor_name ]
    [ RETURNING { * | output_expression [ [ AS ] output_name ] } [, ...] ]`,"sql-update.html"],eo=["garbage-collect and optionally analyze a database",`VACUUM [ ( option [, ...] ) ] [ table_and_columns [, ...] ]
VACUUM [ FULL ] [ FREEZE ] [ VERBOSE ] [ ANALYZE ] [ table_and_columns [, ...] ]

where option can be one of:

    FULL [ boolean ]
    FREEZE [ boolean ]
    VERBOSE [ boolean ]
    ANALYZE [ boolean ]
    DISABLE_PAGE_SKIPPING [ boolean ]
    SKIP_LOCKED [ boolean ]
    INDEX_CLEANUP { AUTO | ON | OFF }
    PROCESS_MAIN [ boolean ]
    PROCESS_TOAST [ boolean ]
    TRUNCATE [ boolean ]
    PARALLEL integer
    SKIP_DATABASE_STATS [ boolean ]
    ONLY_DATABASE_STATS [ boolean ]
    BUFFER_USAGE_LIMIT size

and table_and_columns is:

    table_name [ ( column_name [, ...] ) ]`,"sql-vacuum.html"],no=["compute a set of rows",`VALUES ( expression [, ...] ) [, ...]
    [ ORDER BY sort_expression [ ASC | DESC | USING operator ] [, ...] ]
    [ LIMIT { count | ALL } ]
    [ OFFSET start [ ROW | ROWS ] ]
    [ FETCH { FIRST | NEXT } [ count ] { ROW | ROWS } ONLY ]`,"sql-values.html"],to=["retrieve rows from a table or view",`[ WITH [ RECURSIVE ] with_query [, ...] ]
SELECT [ ALL | DISTINCT [ ON ( expression [, ...] ) ] ]
    [ { * | expression [ [ AS ] output_name ] } [, ...] ]
    [ FROM from_item [, ...] ]
    [ WHERE condition ]
    [ GROUP BY [ ALL | DISTINCT ] grouping_element [, ...] ]
    [ HAVING condition ]
    [ WINDOW window_name AS ( window_definition ) [, ...] ]
    [ { UNION | INTERSECT | EXCEPT } [ ALL | DISTINCT ] select ]
    [ ORDER BY expression [ ASC | DESC | USING operator ] [ NULLS { FIRST | LAST } ] [, ...] ]
    [ LIMIT { count | ALL } ]
    [ OFFSET start [ ROW | ROWS ] ]
    [ FETCH { FIRST | NEXT } [ count ] { ROW | ROWS } { ONLY | WITH TIES } ]
    [ FOR { UPDATE | NO KEY UPDATE | SHARE | KEY SHARE } [ OF table_name [, ...] ] [ NOWAIT | SKIP LOCKED ] [...] ]

where from_item can be one of:

    [ ONLY ] table_name [ * ] [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
                [ TABLESAMPLE sampling_method ( argument [, ...] ) [ REPEATABLE ( seed ) ] ]
    [ LATERAL ] ( select ) [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
    with_query_name [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
    [ LATERAL ] function_name ( [ argument [, ...] ] )
                [ WITH ORDINALITY ] [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
    [ LATERAL ] function_name ( [ argument [, ...] ] ) [ AS ] alias ( column_definition [, ...] )
    [ LATERAL ] function_name ( [ argument [, ...] ] ) AS ( column_definition [, ...] )
    [ LATERAL ] ROWS FROM( function_name ( [ argument [, ...] ] ) [ AS ( column_definition [, ...] ) ] [, ...] )
                [ WITH ORDINALITY ] [ [ AS ] alias [ ( column_alias [, ...] ) ] ]
    from_item join_type from_item { ON join_condition | USING ( join_column [, ...] ) [ AS join_using_alias ] }
    from_item NATURAL join_type from_item
    from_item CROSS JOIN from_item

and grouping_element can be one of:

    ( )
    expression
    ( expression [, ...] )
    ROLLUP ( { expression | ( expression [, ...] ) } [, ...] )
    CUBE ( { expression | ( expression [, ...] ) } [, ...] )
    GROUPING SETS ( grouping_element [, ...] )

and with_query is:

    with_query_name [ ( column_name [, ...] ) ] AS [ [ NOT ] MATERIALIZED ] ( select | values | insert | update | delete )
        [ SEARCH { BREADTH | DEPTH } FIRST BY column_name [, ...] SET search_seq_col_name ]
        [ CYCLE column_name [, ...] SET cycle_mark_col_name [ TO cycle_mark_value DEFAULT cycle_mark_default ] USING cycle_path_col_name ]

TABLE [ ONLY ] table_name [ * ]`,"sql-select.html"],ao={ABORT:ma,"ALTER AGGREGATE":["change the definition of an aggregate function",`ALTER AGGREGATE name ( aggregate_signature ) RENAME TO new_name
ALTER AGGREGATE name ( aggregate_signature )
                OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER AGGREGATE name ( aggregate_signature ) SET SCHEMA new_schema

where aggregate_signature is:

* |
[ argmode ] [ argname ] argtype [ , ... ] |
[ [ argmode ] [ argname ] argtype [ , ... ] ] ORDER BY [ argmode ] [ argname ] argtype [ , ... ]`,"sql-alteraggregate.html"],"ALTER COLLATION":["change the definition of a collation",`ALTER COLLATION name REFRESH VERSION

ALTER COLLATION name RENAME TO new_name
ALTER COLLATION name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER COLLATION name SET SCHEMA new_schema`,"sql-altercollation.html"],"ALTER CONVERSION":["change the definition of a conversion",`ALTER CONVERSION name RENAME TO new_name
ALTER CONVERSION name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER CONVERSION name SET SCHEMA new_schema`,"sql-alterconversion.html"],"ALTER DATABASE":["change a database",`ALTER DATABASE name [ [ WITH ] option [ ... ] ]

where option can be:

    ALLOW_CONNECTIONS allowconn
    CONNECTION LIMIT connlimit
    IS_TEMPLATE istemplate

ALTER DATABASE name RENAME TO new_name

ALTER DATABASE name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }

ALTER DATABASE name SET TABLESPACE new_tablespace

ALTER DATABASE name REFRESH COLLATION VERSION

ALTER DATABASE name SET configuration_parameter { TO | = } { value | DEFAULT }
ALTER DATABASE name SET configuration_parameter FROM CURRENT
ALTER DATABASE name RESET configuration_parameter
ALTER DATABASE name RESET ALL`,"sql-alterdatabase.html"],"ALTER DEFAULT PRIVILEGES":["define default access privileges",`ALTER DEFAULT PRIVILEGES
    [ FOR { ROLE | USER } target_role [, ...] ]
    [ IN SCHEMA schema_name [, ...] ]
    abbreviated_grant_or_revoke

where abbreviated_grant_or_revoke is one of:

GRANT { { SELECT | INSERT | UPDATE | DELETE | TRUNCATE | REFERENCES | TRIGGER }
    [, ...] | ALL [ PRIVILEGES ] }
    ON TABLES
    TO { [ GROUP ] role_name | PUBLIC } [, ...] [ WITH GRANT OPTION ]

GRANT { { USAGE | SELECT | UPDATE }
    [, ...] | ALL [ PRIVILEGES ] }
    ON SEQUENCES
    TO { [ GROUP ] role_name | PUBLIC } [, ...] [ WITH GRANT OPTION ]

GRANT { EXECUTE | ALL [ PRIVILEGES ] }
    ON { FUNCTIONS | ROUTINES }
    TO { [ GROUP ] role_name | PUBLIC } [, ...] [ WITH GRANT OPTION ]

GRANT { USAGE | ALL [ PRIVILEGES ] }
    ON TYPES
    TO { [ GROUP ] role_name | PUBLIC } [, ...] [ WITH GRANT OPTION ]

GRANT { { USAGE | CREATE }
    [, ...] | ALL [ PRIVILEGES ] }
    ON SCHEMAS
    TO { [ GROUP ] role_name | PUBLIC } [, ...] [ WITH GRANT OPTION ]

REVOKE [ GRANT OPTION FOR ]
    { { SELECT | INSERT | UPDATE | DELETE | TRUNCATE | REFERENCES | TRIGGER }
    [, ...] | ALL [ PRIVILEGES ] }
    ON TABLES
    FROM { [ GROUP ] role_name | PUBLIC } [, ...]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { { USAGE | SELECT | UPDATE }
    [, ...] | ALL [ PRIVILEGES ] }
    ON SEQUENCES
    FROM { [ GROUP ] role_name | PUBLIC } [, ...]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { EXECUTE | ALL [ PRIVILEGES ] }
    ON { FUNCTIONS | ROUTINES }
    FROM { [ GROUP ] role_name | PUBLIC } [, ...]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { USAGE | ALL [ PRIVILEGES ] }
    ON TYPES
    FROM { [ GROUP ] role_name | PUBLIC } [, ...]
    [ CASCADE | RESTRICT ]

REVOKE [ GRANT OPTION FOR ]
    { { USAGE | CREATE }
    [, ...] | ALL [ PRIVILEGES ] }
    ON SCHEMAS
    FROM { [ GROUP ] role_name | PUBLIC } [, ...]
    [ CASCADE | RESTRICT ]`,"sql-alterdefaultprivileges.html"],"ALTER DOMAIN":["change the definition of a domain",`ALTER DOMAIN name
    { SET DEFAULT expression | DROP DEFAULT }
ALTER DOMAIN name
    { SET | DROP } NOT NULL
ALTER DOMAIN name
    ADD domain_constraint [ NOT VALID ]
ALTER DOMAIN name
    DROP CONSTRAINT [ IF EXISTS ] constraint_name [ RESTRICT | CASCADE ]
ALTER DOMAIN name
     RENAME CONSTRAINT constraint_name TO new_constraint_name
ALTER DOMAIN name
    VALIDATE CONSTRAINT constraint_name
ALTER DOMAIN name
    OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER DOMAIN name
    RENAME TO new_name
ALTER DOMAIN name
    SET SCHEMA new_schema

where domain_constraint is:

[ CONSTRAINT constraint_name ]
{ NOT NULL | CHECK (expression) }`,"sql-alterdomain.html"],"ALTER EVENT TRIGGER":["change the definition of an event trigger",`ALTER EVENT TRIGGER name DISABLE
ALTER EVENT TRIGGER name ENABLE [ REPLICA | ALWAYS ]
ALTER EVENT TRIGGER name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER EVENT TRIGGER name RENAME TO new_name`,"sql-altereventtrigger.html"],"ALTER EXTENSION":["change the definition of an extension",`ALTER EXTENSION name UPDATE [ TO new_version ]
ALTER EXTENSION name SET SCHEMA new_schema
ALTER EXTENSION name ADD member_object
ALTER EXTENSION name DROP member_object

where member_object is:

  ACCESS METHOD object_name |
  AGGREGATE aggregate_name ( aggregate_signature ) |
  CAST (source_type AS target_type) |
  COLLATION object_name |
  CONVERSION object_name |
  DOMAIN object_name |
  EVENT TRIGGER object_name |
  FOREIGN DATA WRAPPER object_name |
  FOREIGN TABLE object_name |
  FUNCTION function_name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ] |
  MATERIALIZED VIEW object_name |
  OPERATOR operator_name (left_type, right_type) |
  OPERATOR CLASS object_name USING index_method |
  OPERATOR FAMILY object_name USING index_method |
  [ PROCEDURAL ] LANGUAGE object_name |
  PROCEDURE procedure_name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ] |
  ROUTINE routine_name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ] |
  SCHEMA object_name |
  SEQUENCE object_name |
  SERVER object_name |
  TABLE object_name |
  TEXT SEARCH CONFIGURATION object_name |
  TEXT SEARCH DICTIONARY object_name |
  TEXT SEARCH PARSER object_name |
  TEXT SEARCH TEMPLATE object_name |
  TRANSFORM FOR type_name LANGUAGE lang_name |
  TYPE object_name |
  VIEW object_name

and aggregate_signature is:

* |
[ argmode ] [ argname ] argtype [ , ... ] |
[ [ argmode ] [ argname ] argtype [ , ... ] ] ORDER BY [ argmode ] [ argname ] argtype [ , ... ]`,"sql-alterextension.html"],"ALTER FOREIGN DATA WRAPPER":["change the definition of a foreign-data wrapper",`ALTER FOREIGN DATA WRAPPER name
    [ HANDLER handler_function | NO HANDLER ]
    [ VALIDATOR validator_function | NO VALIDATOR ]
    [ OPTIONS ( [ ADD | SET | DROP ] option ['value'] [, ... ]) ]
ALTER FOREIGN DATA WRAPPER name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER FOREIGN DATA WRAPPER name RENAME TO new_name`,"sql-alterforeigndatawrapper.html"],"ALTER FOREIGN TABLE":["change the definition of a foreign table",`ALTER FOREIGN TABLE [ IF EXISTS ] [ ONLY ] name [ * ]
    action [, ... ]
ALTER FOREIGN TABLE [ IF EXISTS ] [ ONLY ] name [ * ]
    RENAME [ COLUMN ] column_name TO new_column_name
ALTER FOREIGN TABLE [ IF EXISTS ] name
    RENAME TO new_name
ALTER FOREIGN TABLE [ IF EXISTS ] name
    SET SCHEMA new_schema

where action is one of:

    ADD [ COLUMN ] [ IF NOT EXISTS ] column_name data_type [ COLLATE collation ] [ column_constraint [ ... ] ]
    DROP [ COLUMN ] [ IF EXISTS ] column_name [ RESTRICT | CASCADE ]
    ALTER [ COLUMN ] column_name [ SET DATA ] TYPE data_type [ COLLATE collation ]
    ALTER [ COLUMN ] column_name SET DEFAULT expression
    ALTER [ COLUMN ] column_name DROP DEFAULT
    ALTER [ COLUMN ] column_name { SET | DROP } NOT NULL
    ALTER [ COLUMN ] column_name SET STATISTICS integer
    ALTER [ COLUMN ] column_name SET ( attribute_option = value [, ... ] )
    ALTER [ COLUMN ] column_name RESET ( attribute_option [, ... ] )
    ALTER [ COLUMN ] column_name SET STORAGE { PLAIN | EXTERNAL | EXTENDED | MAIN | DEFAULT }
    ALTER [ COLUMN ] column_name OPTIONS ( [ ADD | SET | DROP ] option ['value'] [, ... ])
    ADD table_constraint [ NOT VALID ]
    VALIDATE CONSTRAINT constraint_name
    DROP CONSTRAINT [ IF EXISTS ]  constraint_name [ RESTRICT | CASCADE ]
    DISABLE TRIGGER [ trigger_name | ALL | USER ]
    ENABLE TRIGGER [ trigger_name | ALL | USER ]
    ENABLE REPLICA TRIGGER trigger_name
    ENABLE ALWAYS TRIGGER trigger_name
    SET WITHOUT OIDS
    INHERIT parent_table
    NO INHERIT parent_table
    OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
    OPTIONS ( [ ADD | SET | DROP ] option ['value'] [, ... ])`,"sql-alterforeigntable.html"],"ALTER FUNCTION":["change the definition of a function",`ALTER FUNCTION name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    action [ ... ] [ RESTRICT ]
ALTER FUNCTION name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    RENAME TO new_name
ALTER FUNCTION name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER FUNCTION name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    SET SCHEMA new_schema
ALTER FUNCTION name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    [ NO ] DEPENDS ON EXTENSION extension_name

where action is one of:

    CALLED ON NULL INPUT | RETURNS NULL ON NULL INPUT | STRICT
    IMMUTABLE | STABLE | VOLATILE
    [ NOT ] LEAKPROOF
    [ EXTERNAL ] SECURITY INVOKER | [ EXTERNAL ] SECURITY DEFINER
    PARALLEL { UNSAFE | RESTRICTED | SAFE }
    COST execution_cost
    ROWS result_rows
    SUPPORT support_function
    SET configuration_parameter { TO | = } { value | DEFAULT }
    SET configuration_parameter FROM CURRENT
    RESET configuration_parameter
    RESET ALL`,"sql-alterfunction.html"],"ALTER GROUP":["change role name or membership",`ALTER GROUP role_specification ADD USER user_name [, ... ]
ALTER GROUP role_specification DROP USER user_name [, ... ]

where role_specification can be:

    role_name
  | CURRENT_ROLE
  | CURRENT_USER
  | SESSION_USER

ALTER GROUP group_name RENAME TO new_name`,"sql-altergroup.html"],"ALTER INDEX":["change the definition of an index",`ALTER INDEX [ IF EXISTS ] name RENAME TO new_name
ALTER INDEX [ IF EXISTS ] name SET TABLESPACE tablespace_name
ALTER INDEX name ATTACH PARTITION index_name
ALTER INDEX name [ NO ] DEPENDS ON EXTENSION extension_name
ALTER INDEX [ IF EXISTS ] name SET ( storage_parameter [= value] [, ... ] )
ALTER INDEX [ IF EXISTS ] name RESET ( storage_parameter [, ... ] )
ALTER INDEX [ IF EXISTS ] name ALTER [ COLUMN ] column_number
    SET STATISTICS integer
ALTER INDEX ALL IN TABLESPACE name [ OWNED BY role_name [, ... ] ]
    SET TABLESPACE new_tablespace [ NOWAIT ]`,"sql-alterindex.html"],"ALTER LANGUAGE":["change the definition of a procedural language",`ALTER [ PROCEDURAL ] LANGUAGE name RENAME TO new_name
ALTER [ PROCEDURAL ] LANGUAGE name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }`,"sql-alterlanguage.html"],"ALTER LARGE OBJECT":["change the definition of a large object","ALTER LARGE OBJECT large_object_oid OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }","sql-alterlargeobject.html"],"ALTER MATERIALIZED VIEW":["change the definition of a materialized view",`ALTER MATERIALIZED VIEW [ IF EXISTS ] name
    action [, ... ]
ALTER MATERIALIZED VIEW name
    [ NO ] DEPENDS ON EXTENSION extension_name
ALTER MATERIALIZED VIEW [ IF EXISTS ] name
    RENAME [ COLUMN ] column_name TO new_column_name
ALTER MATERIALIZED VIEW [ IF EXISTS ] name
    RENAME TO new_name
ALTER MATERIALIZED VIEW [ IF EXISTS ] name
    SET SCHEMA new_schema
ALTER MATERIALIZED VIEW ALL IN TABLESPACE name [ OWNED BY role_name [, ... ] ]
    SET TABLESPACE new_tablespace [ NOWAIT ]

where action is one of:

    ALTER [ COLUMN ] column_name SET STATISTICS integer
    ALTER [ COLUMN ] column_name SET ( attribute_option = value [, ... ] )
    ALTER [ COLUMN ] column_name RESET ( attribute_option [, ... ] )
    ALTER [ COLUMN ] column_name SET STORAGE { PLAIN | EXTERNAL | EXTENDED | MAIN | DEFAULT }
    ALTER [ COLUMN ] column_name SET COMPRESSION compression_method
    CLUSTER ON index_name
    SET WITHOUT CLUSTER
    SET ACCESS METHOD new_access_method
    SET TABLESPACE new_tablespace
    SET ( storage_parameter [= value] [, ... ] )
    RESET ( storage_parameter [, ... ] )
    OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }`,"sql-altermaterializedview.html"],"ALTER OPERATOR":["change the definition of an operator",`ALTER OPERATOR name ( { left_type | NONE } , right_type )
    OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }

ALTER OPERATOR name ( { left_type | NONE } , right_type )
    SET SCHEMA new_schema

ALTER OPERATOR name ( { left_type | NONE } , right_type )
    SET ( {  RESTRICT = { res_proc | NONE }
           | JOIN = { join_proc | NONE }
         } [, ... ] )`,"sql-alteroperator.html"],"ALTER OPERATOR CLASS":["change the definition of an operator class",`ALTER OPERATOR CLASS name USING index_method
    RENAME TO new_name

ALTER OPERATOR CLASS name USING index_method
    OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }

ALTER OPERATOR CLASS name USING index_method
    SET SCHEMA new_schema`,"sql-alteropclass.html"],"ALTER OPERATOR FAMILY":["change the definition of an operator family",`ALTER OPERATOR FAMILY name USING index_method ADD
  {  OPERATOR strategy_number operator_name ( op_type, op_type )
              [ FOR SEARCH | FOR ORDER BY sort_family_name ]
   | FUNCTION support_number [ ( op_type [ , op_type ] ) ]
              function_name [ ( argument_type [, ...] ) ]
  } [, ... ]

ALTER OPERATOR FAMILY name USING index_method DROP
  {  OPERATOR strategy_number ( op_type [ , op_type ] )
   | FUNCTION support_number ( op_type [ , op_type ] )
  } [, ... ]

ALTER OPERATOR FAMILY name USING index_method
    RENAME TO new_name

ALTER OPERATOR FAMILY name USING index_method
    OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }

ALTER OPERATOR FAMILY name USING index_method
    SET SCHEMA new_schema`,"sql-alteropfamily.html"],"ALTER POLICY":["change the definition of a row-level security policy",`ALTER POLICY name ON table_name RENAME TO new_name

ALTER POLICY name ON table_name
    [ TO { role_name | PUBLIC | CURRENT_ROLE | CURRENT_USER | SESSION_USER } [, ...] ]
    [ USING ( using_expression ) ]
    [ WITH CHECK ( check_expression ) ]`,"sql-alterpolicy.html"],"ALTER PROCEDURE":["change the definition of a procedure",`ALTER PROCEDURE name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    action [ ... ] [ RESTRICT ]
ALTER PROCEDURE name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    RENAME TO new_name
ALTER PROCEDURE name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER PROCEDURE name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    SET SCHEMA new_schema
ALTER PROCEDURE name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    [ NO ] DEPENDS ON EXTENSION extension_name

where action is one of:

    [ EXTERNAL ] SECURITY INVOKER | [ EXTERNAL ] SECURITY DEFINER
    SET configuration_parameter { TO | = } { value | DEFAULT }
    SET configuration_parameter FROM CURRENT
    RESET configuration_parameter
    RESET ALL`,"sql-alterprocedure.html"],"ALTER PUBLICATION":["change the definition of a publication",`ALTER PUBLICATION name ADD publication_object [, ...]
ALTER PUBLICATION name SET publication_object [, ...]
ALTER PUBLICATION name DROP publication_drop_object [, ...]
ALTER PUBLICATION name SET ( publication_parameter [= value] [, ... ] )
ALTER PUBLICATION name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER PUBLICATION name RENAME TO new_name

where publication_object is one of:

    TABLE table_and_columns [, ... ]
    TABLES IN SCHEMA { schema_name | CURRENT_SCHEMA } [, ... ]

and publication_drop_object is one of:

    TABLE [ ONLY ] table_name [ * ] [, ... ]
    TABLES IN SCHEMA { schema_name | CURRENT_SCHEMA } [, ... ]

and table_and_columns is:

    [ ONLY ] table_name [ * ] [ ( column_name [, ... ] ) ] [ WHERE ( expression ) ]`,"sql-alterpublication.html"],"ALTER ROLE":["change a database role",`ALTER ROLE role_specification [ WITH ] option [ ... ]

where option can be:

      SUPERUSER | NOSUPERUSER
    | CREATEDB | NOCREATEDB
    | CREATEROLE | NOCREATEROLE
    | INHERIT | NOINHERIT
    | LOGIN | NOLOGIN
    | REPLICATION | NOREPLICATION
    | BYPASSRLS | NOBYPASSRLS
    | CONNECTION LIMIT connlimit
    | [ ENCRYPTED ] PASSWORD 'password' | PASSWORD NULL
    | VALID UNTIL 'timestamp'

ALTER ROLE name RENAME TO new_name

ALTER ROLE { role_specification | ALL } [ IN DATABASE database_name ] SET configuration_parameter { TO | = } { value | DEFAULT }
ALTER ROLE { role_specification | ALL } [ IN DATABASE database_name ] SET configuration_parameter FROM CURRENT
ALTER ROLE { role_specification | ALL } [ IN DATABASE database_name ] RESET configuration_parameter
ALTER ROLE { role_specification | ALL } [ IN DATABASE database_name ] RESET ALL

where role_specification can be:

    role_name
  | CURRENT_ROLE
  | CURRENT_USER
  | SESSION_USER`,"sql-alterrole.html"],"ALTER ROUTINE":["change the definition of a routine",`ALTER ROUTINE name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    action [ ... ] [ RESTRICT ]
ALTER ROUTINE name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    RENAME TO new_name
ALTER ROUTINE name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER ROUTINE name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    SET SCHEMA new_schema
ALTER ROUTINE name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ]
    [ NO ] DEPENDS ON EXTENSION extension_name

where action is one of:

    IMMUTABLE | STABLE | VOLATILE
    [ NOT ] LEAKPROOF
    [ EXTERNAL ] SECURITY INVOKER | [ EXTERNAL ] SECURITY DEFINER
    PARALLEL { UNSAFE | RESTRICTED | SAFE }
    COST execution_cost
    ROWS result_rows
    SET configuration_parameter { TO | = } { value | DEFAULT }
    SET configuration_parameter FROM CURRENT
    RESET configuration_parameter
    RESET ALL`,"sql-alterroutine.html"],"ALTER RULE":["change the definition of a rule","ALTER RULE name ON table_name RENAME TO new_name","sql-alterrule.html"],"ALTER SCHEMA":["change the definition of a schema",`ALTER SCHEMA name RENAME TO new_name
ALTER SCHEMA name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }`,"sql-alterschema.html"],"ALTER SEQUENCE":["change the definition of a sequence generator",`ALTER SEQUENCE [ IF EXISTS ] name
    [ AS data_type ]
    [ INCREMENT [ BY ] increment ]
    [ MINVALUE minvalue | NO MINVALUE ] [ MAXVALUE maxvalue | NO MAXVALUE ]
    [ START [ WITH ] start ]
    [ RESTART [ [ WITH ] restart ] ]
    [ CACHE cache ] [ [ NO ] CYCLE ]
    [ OWNED BY { table_name.column_name | NONE } ]
ALTER SEQUENCE [ IF EXISTS ] name SET { LOGGED | UNLOGGED }
ALTER SEQUENCE [ IF EXISTS ] name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER SEQUENCE [ IF EXISTS ] name RENAME TO new_name
ALTER SEQUENCE [ IF EXISTS ] name SET SCHEMA new_schema`,"sql-altersequence.html"],"ALTER SERVER":["change the definition of a foreign server",`ALTER SERVER name [ VERSION 'new_version' ]
    [ OPTIONS ( [ ADD | SET | DROP ] option ['value'] [, ... ] ) ]
ALTER SERVER name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER SERVER name RENAME TO new_name`,"sql-alterserver.html"],"ALTER STATISTICS":["change the definition of an extended statistics object",`ALTER STATISTICS name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER STATISTICS name RENAME TO new_name
ALTER STATISTICS name SET SCHEMA new_schema
ALTER STATISTICS name SET STATISTICS new_target`,"sql-alterstatistics.html"],"ALTER SUBSCRIPTION":["change the definition of a subscription",`ALTER SUBSCRIPTION name CONNECTION 'conninfo'
ALTER SUBSCRIPTION name SET PUBLICATION publication_name [, ...] [ WITH ( publication_option [= value] [, ... ] ) ]
ALTER SUBSCRIPTION name ADD PUBLICATION publication_name [, ...] [ WITH ( publication_option [= value] [, ... ] ) ]
ALTER SUBSCRIPTION name DROP PUBLICATION publication_name [, ...] [ WITH ( publication_option [= value] [, ... ] ) ]
ALTER SUBSCRIPTION name REFRESH PUBLICATION [ WITH ( refresh_option [= value] [, ... ] ) ]
ALTER SUBSCRIPTION name ENABLE
ALTER SUBSCRIPTION name DISABLE
ALTER SUBSCRIPTION name SET ( subscription_parameter [= value] [, ... ] )
ALTER SUBSCRIPTION name SKIP ( skip_option = value )
ALTER SUBSCRIPTION name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER SUBSCRIPTION name RENAME TO new_name`,"sql-altersubscription.html"],"ALTER SYSTEM":["change a server configuration parameter",`ALTER SYSTEM SET configuration_parameter { TO | = } { value [, ...] | DEFAULT }

ALTER SYSTEM RESET configuration_parameter
ALTER SYSTEM RESET ALL`,"sql-altersystem.html"],"ALTER TABLE":["change the definition of a table",`ALTER TABLE [ IF EXISTS ] [ ONLY ] name [ * ]
    action [, ... ]
ALTER TABLE [ IF EXISTS ] [ ONLY ] name [ * ]
    RENAME [ COLUMN ] column_name TO new_column_name
ALTER TABLE [ IF EXISTS ] [ ONLY ] name [ * ]
    RENAME CONSTRAINT constraint_name TO new_constraint_name
ALTER TABLE [ IF EXISTS ] name
    RENAME TO new_name
ALTER TABLE [ IF EXISTS ] name
    SET SCHEMA new_schema
ALTER TABLE ALL IN TABLESPACE name [ OWNED BY role_name [, ... ] ]
    SET TABLESPACE new_tablespace [ NOWAIT ]
ALTER TABLE [ IF EXISTS ] name
    ATTACH PARTITION partition_name { FOR VALUES partition_bound_spec | DEFAULT }
ALTER TABLE [ IF EXISTS ] name
    DETACH PARTITION partition_name [ CONCURRENTLY | FINALIZE ]

where action is one of:

    ADD [ COLUMN ] [ IF NOT EXISTS ] column_name data_type [ COLLATE collation ] [ column_constraint [ ... ] ]
    DROP [ COLUMN ] [ IF EXISTS ] column_name [ RESTRICT | CASCADE ]
    ALTER [ COLUMN ] column_name [ SET DATA ] TYPE data_type [ COLLATE collation ] [ USING expression ]
    ALTER [ COLUMN ] column_name SET DEFAULT expression
    ALTER [ COLUMN ] column_name DROP DEFAULT
    ALTER [ COLUMN ] column_name { SET | DROP } NOT NULL
    ALTER [ COLUMN ] column_name DROP EXPRESSION [ IF EXISTS ]
    ALTER [ COLUMN ] column_name ADD GENERATED { ALWAYS | BY DEFAULT } AS IDENTITY [ ( sequence_options ) ]
    ALTER [ COLUMN ] column_name { SET GENERATED { ALWAYS | BY DEFAULT } | SET sequence_option | RESTART [ [ WITH ] restart ] } [...]
    ALTER [ COLUMN ] column_name DROP IDENTITY [ IF EXISTS ]
    ALTER [ COLUMN ] column_name SET STATISTICS integer
    ALTER [ COLUMN ] column_name SET ( attribute_option = value [, ... ] )
    ALTER [ COLUMN ] column_name RESET ( attribute_option [, ... ] )
    ALTER [ COLUMN ] column_name SET STORAGE { PLAIN | EXTERNAL | EXTENDED | MAIN | DEFAULT }
    ALTER [ COLUMN ] column_name SET COMPRESSION compression_method
    ADD table_constraint [ NOT VALID ]
    ADD table_constraint_using_index
    ALTER CONSTRAINT constraint_name [ DEFERRABLE | NOT DEFERRABLE ] [ INITIALLY DEFERRED | INITIALLY IMMEDIATE ]
    VALIDATE CONSTRAINT constraint_name
    DROP CONSTRAINT [ IF EXISTS ]  constraint_name [ RESTRICT | CASCADE ]
    DISABLE TRIGGER [ trigger_name | ALL | USER ]
    ENABLE TRIGGER [ trigger_name | ALL | USER ]
    ENABLE REPLICA TRIGGER trigger_name
    ENABLE ALWAYS TRIGGER trigger_name
    DISABLE RULE rewrite_rule_name
    ENABLE RULE rewrite_rule_name
    ENABLE REPLICA RULE rewrite_rule_name
    ENABLE ALWAYS RULE rewrite_rule_name
    DISABLE ROW LEVEL SECURITY
    ENABLE ROW LEVEL SECURITY
    FORCE ROW LEVEL SECURITY
    NO FORCE ROW LEVEL SECURITY
    CLUSTER ON index_name
    SET WITHOUT CLUSTER
    SET WITHOUT OIDS
    SET ACCESS METHOD new_access_method
    SET TABLESPACE new_tablespace
    SET { LOGGED | UNLOGGED }
    SET ( storage_parameter [= value] [, ... ] )
    RESET ( storage_parameter [, ... ] )
    INHERIT parent_table
    NO INHERIT parent_table
    OF type_name
    NOT OF
    OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
    REPLICA IDENTITY { DEFAULT | USING INDEX index_name | FULL | NOTHING }

and partition_bound_spec is:

IN ( partition_bound_expr [, ...] ) |
FROM ( { partition_bound_expr | MINVALUE | MAXVALUE } [, ...] )
  TO ( { partition_bound_expr | MINVALUE | MAXVALUE } [, ...] ) |
WITH ( MODULUS numeric_literal, REMAINDER numeric_literal )

and column_constraint is:

[ CONSTRAINT constraint_name ]
{ NOT NULL |
  NULL |
  CHECK ( expression ) [ NO INHERIT ] |
  DEFAULT default_expr |
  GENERATED ALWAYS AS ( generation_expr ) STORED |
  GENERATED { ALWAYS | BY DEFAULT } AS IDENTITY [ ( sequence_options ) ] |
  UNIQUE [ NULLS [ NOT ] DISTINCT ] index_parameters |
  PRIMARY KEY index_parameters |
  REFERENCES reftable [ ( refcolumn ) ] [ MATCH FULL | MATCH PARTIAL | MATCH SIMPLE ]
    [ ON DELETE referential_action ] [ ON UPDATE referential_action ] }
[ DEFERRABLE | NOT DEFERRABLE ] [ INITIALLY DEFERRED | INITIALLY IMMEDIATE ]

and table_constraint is:

[ CONSTRAINT constraint_name ]
{ CHECK ( expression ) [ NO INHERIT ] |
  UNIQUE [ NULLS [ NOT ] DISTINCT ] ( column_name [, ... ] ) index_parameters |
  PRIMARY KEY ( column_name [, ... ] ) index_parameters |
  EXCLUDE [ USING index_method ] ( exclude_element WITH operator [, ... ] ) index_parameters [ WHERE ( predicate ) ] |
  FOREIGN KEY ( column_name [, ... ] ) REFERENCES reftable [ ( refcolumn [, ... ] ) ]
    [ MATCH FULL | MATCH PARTIAL | MATCH SIMPLE ] [ ON DELETE referential_action ] [ ON UPDATE referential_action ] }
[ DEFERRABLE | NOT DEFERRABLE ] [ INITIALLY DEFERRED | INITIALLY IMMEDIATE ]

and table_constraint_using_index is:

    [ CONSTRAINT constraint_name ]
    { UNIQUE | PRIMARY KEY } USING INDEX index_name
    [ DEFERRABLE | NOT DEFERRABLE ] [ INITIALLY DEFERRED | INITIALLY IMMEDIATE ]

index_parameters in UNIQUE, PRIMARY KEY, and EXCLUDE constraints are:

[ INCLUDE ( column_name [, ... ] ) ]
[ WITH ( storage_parameter [= value] [, ... ] ) ]
[ USING INDEX TABLESPACE tablespace_name ]

exclude_element in an EXCLUDE constraint is:

{ column_name | ( expression ) } [ COLLATE collation ] [ opclass [ ( opclass_parameter = value [, ... ] ) ] ] [ ASC | DESC ] [ NULLS { FIRST | LAST } ]

referential_action in a FOREIGN KEY/REFERENCES constraint is:

{ NO ACTION | RESTRICT | CASCADE | SET NULL [ ( column_name [, ... ] ) ] | SET DEFAULT [ ( column_name [, ... ] ) ] }`,"sql-altertable.html"],"ALTER TABLESPACE":["change the definition of a tablespace",`ALTER TABLESPACE name RENAME TO new_name
ALTER TABLESPACE name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER TABLESPACE name SET ( tablespace_option = value [, ... ] )
ALTER TABLESPACE name RESET ( tablespace_option [, ... ] )`,"sql-altertablespace.html"],"ALTER TEXT SEARCH CONFIGURATION":["change the definition of a text search configuration",`ALTER TEXT SEARCH CONFIGURATION name
    ADD MAPPING FOR token_type [, ... ] WITH dictionary_name [, ... ]
ALTER TEXT SEARCH CONFIGURATION name
    ALTER MAPPING FOR token_type [, ... ] WITH dictionary_name [, ... ]
ALTER TEXT SEARCH CONFIGURATION name
    ALTER MAPPING REPLACE old_dictionary WITH new_dictionary
ALTER TEXT SEARCH CONFIGURATION name
    ALTER MAPPING FOR token_type [, ... ] REPLACE old_dictionary WITH new_dictionary
ALTER TEXT SEARCH CONFIGURATION name
    DROP MAPPING [ IF EXISTS ] FOR token_type [, ... ]
ALTER TEXT SEARCH CONFIGURATION name RENAME TO new_name
ALTER TEXT SEARCH CONFIGURATION name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER TEXT SEARCH CONFIGURATION name SET SCHEMA new_schema`,"sql-altertsconfig.html"],"ALTER TEXT SEARCH DICTIONARY":["change the definition of a text search dictionary",`ALTER TEXT SEARCH DICTIONARY name (
    option [ = value ] [, ... ]
)
ALTER TEXT SEARCH DICTIONARY name RENAME TO new_name
ALTER TEXT SEARCH DICTIONARY name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER TEXT SEARCH DICTIONARY name SET SCHEMA new_schema`,"sql-altertsdictionary.html"],"ALTER TEXT SEARCH PARSER":["change the definition of a text search parser",`ALTER TEXT SEARCH PARSER name RENAME TO new_name
ALTER TEXT SEARCH PARSER name SET SCHEMA new_schema`,"sql-altertsparser.html"],"ALTER TEXT SEARCH TEMPLATE":["change the definition of a text search template",`ALTER TEXT SEARCH TEMPLATE name RENAME TO new_name
ALTER TEXT SEARCH TEMPLATE name SET SCHEMA new_schema`,"sql-altertstemplate.html"],"ALTER TRIGGER":["change the definition of a trigger",`ALTER TRIGGER name ON table_name RENAME TO new_name
ALTER TRIGGER name ON table_name [ NO ] DEPENDS ON EXTENSION extension_name`,"sql-altertrigger.html"],"ALTER TYPE":["change the definition of a type",`ALTER TYPE name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER TYPE name RENAME TO new_name
ALTER TYPE name SET SCHEMA new_schema
ALTER TYPE name RENAME ATTRIBUTE attribute_name TO new_attribute_name [ CASCADE | RESTRICT ]
ALTER TYPE name action [, ... ]
ALTER TYPE name ADD VALUE [ IF NOT EXISTS ] new_enum_value [ { BEFORE | AFTER } neighbor_enum_value ]
ALTER TYPE name RENAME VALUE existing_enum_value TO new_enum_value
ALTER TYPE name SET ( property = value [, ... ] )

where action is one of:

    ADD ATTRIBUTE attribute_name data_type [ COLLATE collation ] [ CASCADE | RESTRICT ]
    DROP ATTRIBUTE [ IF EXISTS ] attribute_name [ CASCADE | RESTRICT ]
    ALTER ATTRIBUTE attribute_name [ SET DATA ] TYPE data_type [ COLLATE collation ] [ CASCADE | RESTRICT ]`,"sql-altertype.html"],"ALTER USER":["change a database role",`ALTER USER role_specification [ WITH ] option [ ... ]

where option can be:

      SUPERUSER | NOSUPERUSER
    | CREATEDB | NOCREATEDB
    | CREATEROLE | NOCREATEROLE
    | INHERIT | NOINHERIT
    | LOGIN | NOLOGIN
    | REPLICATION | NOREPLICATION
    | BYPASSRLS | NOBYPASSRLS
    | CONNECTION LIMIT connlimit
    | [ ENCRYPTED ] PASSWORD 'password' | PASSWORD NULL
    | VALID UNTIL 'timestamp'

ALTER USER name RENAME TO new_name

ALTER USER { role_specification | ALL } [ IN DATABASE database_name ] SET configuration_parameter { TO | = } { value | DEFAULT }
ALTER USER { role_specification | ALL } [ IN DATABASE database_name ] SET configuration_parameter FROM CURRENT
ALTER USER { role_specification | ALL } [ IN DATABASE database_name ] RESET configuration_parameter
ALTER USER { role_specification | ALL } [ IN DATABASE database_name ] RESET ALL

where role_specification can be:

    role_name
  | CURRENT_ROLE
  | CURRENT_USER
  | SESSION_USER`,"sql-alteruser.html"],"ALTER USER MAPPING":["change the definition of a user mapping",`ALTER USER MAPPING FOR { user_name | USER | CURRENT_ROLE | CURRENT_USER | SESSION_USER | PUBLIC }
    SERVER server_name
    OPTIONS ( [ ADD | SET | DROP ] option ['value'] [, ... ] )`,"sql-alterusermapping.html"],"ALTER VIEW":["change the definition of a view",`ALTER VIEW [ IF EXISTS ] name ALTER [ COLUMN ] column_name SET DEFAULT expression
ALTER VIEW [ IF EXISTS ] name ALTER [ COLUMN ] column_name DROP DEFAULT
ALTER VIEW [ IF EXISTS ] name OWNER TO { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER }
ALTER VIEW [ IF EXISTS ] name RENAME [ COLUMN ] column_name TO new_column_name
ALTER VIEW [ IF EXISTS ] name RENAME TO new_name
ALTER VIEW [ IF EXISTS ] name SET SCHEMA new_schema
ALTER VIEW [ IF EXISTS ] name SET ( view_option_name [= view_option_value] [, ... ] )
ALTER VIEW [ IF EXISTS ] name RESET ( view_option_name [, ... ] )`,"sql-alterview.html"],ANALYZE:Aa,BEGIN:da,CALL:Sa,CHECKPOINT:Na,CLOSE:ua,CLUSTER:Oa,COMMENT:Ia,COMMIT:_a,"COMMIT PREPARED":["commit a transaction that was earlier prepared for two-phase commit","COMMIT PREPARED transaction_id","sql-commit-prepared.html"],COPY:La,"CREATE ACCESS METHOD":["define a new access method",`CREATE ACCESS METHOD name
    TYPE access_method_type
    HANDLER handler_function`,"sql-create-access-method.html"],"CREATE AGGREGATE":["define a new aggregate function",`CREATE [ OR REPLACE ] AGGREGATE name ( [ argmode ] [ argname ] arg_data_type [ , ... ] ) (
    SFUNC = sfunc,
    STYPE = state_data_type
    [ , SSPACE = state_data_size ]
    [ , FINALFUNC = ffunc ]
    [ , FINALFUNC_EXTRA ]
    [ , FINALFUNC_MODIFY = { READ_ONLY | SHAREABLE | READ_WRITE } ]
    [ , COMBINEFUNC = combinefunc ]
    [ , SERIALFUNC = serialfunc ]
    [ , DESERIALFUNC = deserialfunc ]
    [ , INITCOND = initial_condition ]
    [ , MSFUNC = msfunc ]
    [ , MINVFUNC = minvfunc ]
    [ , MSTYPE = mstate_data_type ]
    [ , MSSPACE = mstate_data_size ]
    [ , MFINALFUNC = mffunc ]
    [ , MFINALFUNC_EXTRA ]
    [ , MFINALFUNC_MODIFY = { READ_ONLY | SHAREABLE | READ_WRITE } ]
    [ , MINITCOND = minitial_condition ]
    [ , SORTOP = sort_operator ]
    [ , PARALLEL = { SAFE | RESTRICTED | UNSAFE } ]
)

CREATE [ OR REPLACE ] AGGREGATE name ( [ [ argmode ] [ argname ] arg_data_type [ , ... ] ]
                        ORDER BY [ argmode ] [ argname ] arg_data_type [ , ... ] ) (
    SFUNC = sfunc,
    STYPE = state_data_type
    [ , SSPACE = state_data_size ]
    [ , FINALFUNC = ffunc ]
    [ , FINALFUNC_EXTRA ]
    [ , FINALFUNC_MODIFY = { READ_ONLY | SHAREABLE | READ_WRITE } ]
    [ , INITCOND = initial_condition ]
    [ , PARALLEL = { SAFE | RESTRICTED | UNSAFE } ]
    [ , HYPOTHETICAL ]
)

or the old syntax

CREATE [ OR REPLACE ] AGGREGATE name (
    BASETYPE = base_type,
    SFUNC = sfunc,
    STYPE = state_data_type
    [ , SSPACE = state_data_size ]
    [ , FINALFUNC = ffunc ]
    [ , FINALFUNC_EXTRA ]
    [ , FINALFUNC_MODIFY = { READ_ONLY | SHAREABLE | READ_WRITE } ]
    [ , COMBINEFUNC = combinefunc ]
    [ , SERIALFUNC = serialfunc ]
    [ , DESERIALFUNC = deserialfunc ]
    [ , INITCOND = initial_condition ]
    [ , MSFUNC = msfunc ]
    [ , MINVFUNC = minvfunc ]
    [ , MSTYPE = mstate_data_type ]
    [ , MSSPACE = mstate_data_size ]
    [ , MFINALFUNC = mffunc ]
    [ , MFINALFUNC_EXTRA ]
    [ , MFINALFUNC_MODIFY = { READ_ONLY | SHAREABLE | READ_WRITE } ]
    [ , MINITCOND = minitial_condition ]
    [ , SORTOP = sort_operator ]
)`,"sql-createaggregate.html"],"CREATE CAST":["define a new cast",`CREATE CAST (source_type AS target_type)
    WITH FUNCTION function_name [ (argument_type [, ...]) ]
    [ AS ASSIGNMENT | AS IMPLICIT ]

CREATE CAST (source_type AS target_type)
    WITHOUT FUNCTION
    [ AS ASSIGNMENT | AS IMPLICIT ]

CREATE CAST (source_type AS target_type)
    WITH INOUT
    [ AS ASSIGNMENT | AS IMPLICIT ]`,"sql-createcast.html"],"CREATE COLLATION":["define a new collation",`CREATE COLLATION [ IF NOT EXISTS ] name (
    [ LOCALE = locale, ]
    [ LC_COLLATE = lc_collate, ]
    [ LC_CTYPE = lc_ctype, ]
    [ PROVIDER = provider, ]
    [ DETERMINISTIC = boolean, ]
    [ RULES = rules, ]
    [ VERSION = version ]
)
CREATE COLLATION [ IF NOT EXISTS ] name FROM existing_collation`,"sql-createcollation.html"],"CREATE CONVERSION":["define a new encoding conversion",`CREATE [ DEFAULT ] CONVERSION name
    FOR source_encoding TO dest_encoding FROM function_name`,"sql-createconversion.html"],"CREATE DATABASE":["create a new database",`CREATE DATABASE name
    [ WITH ] [ OWNER [=] user_name ]
           [ TEMPLATE [=] template ]
           [ ENCODING [=] encoding ]
           [ STRATEGY [=] strategy ]
           [ LOCALE [=] locale ]
           [ LC_COLLATE [=] lc_collate ]
           [ LC_CTYPE [=] lc_ctype ]
           [ ICU_LOCALE [=] icu_locale ]
           [ ICU_RULES [=] icu_rules ]
           [ LOCALE_PROVIDER [=] locale_provider ]
           [ COLLATION_VERSION = collation_version ]
           [ TABLESPACE [=] tablespace_name ]
           [ ALLOW_CONNECTIONS [=] allowconn ]
           [ CONNECTION LIMIT [=] connlimit ]
           [ IS_TEMPLATE [=] istemplate ]
           [ OID [=] oid ]`,"sql-createdatabase.html"],"CREATE DOMAIN":["define a new domain",`CREATE DOMAIN name [ AS ] data_type
    [ COLLATE collation ]
    [ DEFAULT expression ]
    [ constraint [ ... ] ]

where constraint is:

[ CONSTRAINT constraint_name ]
{ NOT NULL | NULL | CHECK (expression) }`,"sql-createdomain.html"],"CREATE EVENT TRIGGER":["define a new event trigger",`CREATE EVENT TRIGGER name
    ON event
    [ WHEN filter_variable IN (filter_value [, ... ]) [ AND ... ] ]
    EXECUTE { FUNCTION | PROCEDURE } function_name()`,"sql-createeventtrigger.html"],"CREATE EXTENSION":["install an extension",`CREATE EXTENSION [ IF NOT EXISTS ] extension_name
    [ WITH ] [ SCHEMA schema_name ]
             [ VERSION version ]
             [ CASCADE ]`,"sql-createextension.html"],"CREATE FOREIGN DATA WRAPPER":["define a new foreign-data wrapper",`CREATE FOREIGN DATA WRAPPER name
    [ HANDLER handler_function | NO HANDLER ]
    [ VALIDATOR validator_function | NO VALIDATOR ]
    [ OPTIONS ( option 'value' [, ... ] ) ]`,"sql-createforeigndatawrapper.html"],"CREATE FOREIGN TABLE":["define a new foreign table",`CREATE FOREIGN TABLE [ IF NOT EXISTS ] table_name ( [
  { column_name data_type [ OPTIONS ( option 'value' [, ... ] ) ] [ COLLATE collation ] [ column_constraint [ ... ] ]
    | table_constraint }
    [, ... ]
] )
[ INHERITS ( parent_table [, ... ] ) ]
  SERVER server_name
[ OPTIONS ( option 'value' [, ... ] ) ]

CREATE FOREIGN TABLE [ IF NOT EXISTS ] table_name
  PARTITION OF parent_table [ (
  { column_name [ WITH OPTIONS ] [ column_constraint [ ... ] ]
    | table_constraint }
    [, ... ]
) ]
{ FOR VALUES partition_bound_spec | DEFAULT }
  SERVER server_name
[ OPTIONS ( option 'value' [, ... ] ) ]

where column_constraint is:

[ CONSTRAINT constraint_name ]
{ NOT NULL |
  NULL |
  CHECK ( expression ) [ NO INHERIT ] |
  DEFAULT default_expr |
  GENERATED ALWAYS AS ( generation_expr ) STORED }

and table_constraint is:

[ CONSTRAINT constraint_name ]
CHECK ( expression ) [ NO INHERIT ]

and partition_bound_spec is:

IN ( partition_bound_expr [, ...] ) |
FROM ( { partition_bound_expr | MINVALUE | MAXVALUE } [, ...] )
  TO ( { partition_bound_expr | MINVALUE | MAXVALUE } [, ...] ) |
WITH ( MODULUS numeric_literal, REMAINDER numeric_literal )`,"sql-createforeigntable.html"],"CREATE FUNCTION":["define a new function",`CREATE [ OR REPLACE ] FUNCTION
    name ( [ [ argmode ] [ argname ] argtype [ { DEFAULT | = } default_expr ] [, ...] ] )
    [ RETURNS rettype
      | RETURNS TABLE ( column_name column_type [, ...] ) ]
  { LANGUAGE lang_name
    | TRANSFORM { FOR TYPE type_name } [, ... ]
    | WINDOW
    | { IMMUTABLE | STABLE | VOLATILE }
    | [ NOT ] LEAKPROOF
    | { CALLED ON NULL INPUT | RETURNS NULL ON NULL INPUT | STRICT }
    | { [ EXTERNAL ] SECURITY INVOKER | [ EXTERNAL ] SECURITY DEFINER }
    | PARALLEL { UNSAFE | RESTRICTED | SAFE }
    | COST execution_cost
    | ROWS result_rows
    | SUPPORT support_function
    | SET configuration_parameter { TO value | = value | FROM CURRENT }
    | AS 'definition'
    | AS 'obj_file', 'link_symbol'
    | sql_body
  } ...`,"sql-createfunction.html"],"CREATE GROUP":["define a new database role",`CREATE GROUP name [ [ WITH ] option [ ... ] ]

where option can be:

      SUPERUSER | NOSUPERUSER
    | CREATEDB | NOCREATEDB
    | CREATEROLE | NOCREATEROLE
    | INHERIT | NOINHERIT
    | LOGIN | NOLOGIN
    | REPLICATION | NOREPLICATION
    | BYPASSRLS | NOBYPASSRLS
    | CONNECTION LIMIT connlimit
    | [ ENCRYPTED ] PASSWORD 'password' | PASSWORD NULL
    | VALID UNTIL 'timestamp'
    | IN ROLE role_name [, ...]
    | IN GROUP role_name [, ...]
    | ROLE role_name [, ...]
    | ADMIN role_name [, ...]
    | USER role_name [, ...]
    | SYSID uid`,"sql-creategroup.html"],"CREATE INDEX":["define a new index",`CREATE [ UNIQUE ] INDEX [ CONCURRENTLY ] [ [ IF NOT EXISTS ] name ] ON [ ONLY ] table_name [ USING method ]
    ( { column_name | ( expression ) } [ COLLATE collation ] [ opclass [ ( opclass_parameter = value [, ... ] ) ] ] [ ASC | DESC ] [ NULLS { FIRST | LAST } ] [, ...] )
    [ INCLUDE ( column_name [, ...] ) ]
    [ NULLS [ NOT ] DISTINCT ]
    [ WITH ( storage_parameter [= value] [, ... ] ) ]
    [ TABLESPACE tablespace_name ]
    [ WHERE predicate ]`,"sql-createindex.html"],"CREATE LANGUAGE":["define a new procedural language",`CREATE [ OR REPLACE ] [ TRUSTED ] [ PROCEDURAL ] LANGUAGE name
    HANDLER call_handler [ INLINE inline_handler ] [ VALIDATOR valfunction ]
CREATE [ OR REPLACE ] [ TRUSTED ] [ PROCEDURAL ] LANGUAGE name`,"sql-createlanguage.html"],"CREATE MATERIALIZED VIEW":["define a new materialized view",`CREATE MATERIALIZED VIEW [ IF NOT EXISTS ] table_name
    [ (column_name [, ...] ) ]
    [ USING method ]
    [ WITH ( storage_parameter [= value] [, ... ] ) ]
    [ TABLESPACE tablespace_name ]
    AS query
    [ WITH [ NO ] DATA ]`,"sql-creatematerializedview.html"],"CREATE OPERATOR":["define a new operator",`CREATE OPERATOR name (
    {FUNCTION|PROCEDURE} = function_name
    [, LEFTARG = left_type ] [, RIGHTARG = right_type ]
    [, COMMUTATOR = com_op ] [, NEGATOR = neg_op ]
    [, RESTRICT = res_proc ] [, JOIN = join_proc ]
    [, HASHES ] [, MERGES ]
)`,"sql-createoperator.html"],"CREATE OPERATOR CLASS":["define a new operator class",`CREATE OPERATOR CLASS name [ DEFAULT ] FOR TYPE data_type
  USING index_method [ FAMILY family_name ] AS
  {  OPERATOR strategy_number operator_name [ ( op_type, op_type ) ] [ FOR SEARCH | FOR ORDER BY sort_family_name ]
   | FUNCTION support_number [ ( op_type [ , op_type ] ) ] function_name ( argument_type [, ...] )
   | STORAGE storage_type
  } [, ... ]`,"sql-createopclass.html"],"CREATE OPERATOR FAMILY":["define a new operator family","CREATE OPERATOR FAMILY name USING index_method","sql-createopfamily.html"],"CREATE POLICY":["define a new row-level security policy for a table",`CREATE POLICY name ON table_name
    [ AS { PERMISSIVE | RESTRICTIVE } ]
    [ FOR { ALL | SELECT | INSERT | UPDATE | DELETE } ]
    [ TO { role_name | PUBLIC | CURRENT_ROLE | CURRENT_USER | SESSION_USER } [, ...] ]
    [ USING ( using_expression ) ]
    [ WITH CHECK ( check_expression ) ]`,"sql-createpolicy.html"],"CREATE PROCEDURE":["define a new procedure",`CREATE [ OR REPLACE ] PROCEDURE
    name ( [ [ argmode ] [ argname ] argtype [ { DEFAULT | = } default_expr ] [, ...] ] )
  { LANGUAGE lang_name
    | TRANSFORM { FOR TYPE type_name } [, ... ]
    | [ EXTERNAL ] SECURITY INVOKER | [ EXTERNAL ] SECURITY DEFINER
    | SET configuration_parameter { TO value | = value | FROM CURRENT }
    | AS 'definition'
    | AS 'obj_file', 'link_symbol'
    | sql_body
  } ...`,"sql-createprocedure.html"],"CREATE PUBLICATION":["define a new publication",`CREATE PUBLICATION name
    [ FOR ALL TABLES
      | FOR publication_object [, ... ] ]
    [ WITH ( publication_parameter [= value] [, ... ] ) ]

where publication_object is one of:

    TABLE table_and_columns [, ... ]
    TABLES IN SCHEMA { schema_name | CURRENT_SCHEMA } [, ... ]

and table_and_columns is:

    [ ONLY ] table_name [ * ] [ ( column_name [, ... ] ) ] [ WHERE ( expression ) ]`,"sql-createpublication.html"],"CREATE ROLE":["define a new database role",`CREATE ROLE name [ [ WITH ] option [ ... ] ]

where option can be:

      SUPERUSER | NOSUPERUSER
    | CREATEDB | NOCREATEDB
    | CREATEROLE | NOCREATEROLE
    | INHERIT | NOINHERIT
    | LOGIN | NOLOGIN
    | REPLICATION | NOREPLICATION
    | BYPASSRLS | NOBYPASSRLS
    | CONNECTION LIMIT connlimit
    | [ ENCRYPTED ] PASSWORD 'password' | PASSWORD NULL
    | VALID UNTIL 'timestamp'
    | IN ROLE role_name [, ...]
    | IN GROUP role_name [, ...]
    | ROLE role_name [, ...]
    | ADMIN role_name [, ...]
    | USER role_name [, ...]
    | SYSID uid`,"sql-createrole.html"],"CREATE RULE":["define a new rewrite rule",`CREATE [ OR REPLACE ] RULE name AS ON event
    TO table_name [ WHERE condition ]
    DO [ ALSO | INSTEAD ] { NOTHING | command | ( command ; command ... ) }

where event can be one of:

    SELECT | INSERT | UPDATE | DELETE`,"sql-createrule.html"],"CREATE SCHEMA":["define a new schema",`CREATE SCHEMA schema_name [ AUTHORIZATION role_specification ] [ schema_element [ ... ] ]
CREATE SCHEMA AUTHORIZATION role_specification [ schema_element [ ... ] ]
CREATE SCHEMA IF NOT EXISTS schema_name [ AUTHORIZATION role_specification ]
CREATE SCHEMA IF NOT EXISTS AUTHORIZATION role_specification

where role_specification can be:

    user_name
  | CURRENT_ROLE
  | CURRENT_USER
  | SESSION_USER`,"sql-createschema.html"],"CREATE SEQUENCE":["define a new sequence generator",`CREATE [ { TEMPORARY | TEMP } | UNLOGGED ] SEQUENCE [ IF NOT EXISTS ] name
    [ AS data_type ]
    [ INCREMENT [ BY ] increment ]
    [ MINVALUE minvalue | NO MINVALUE ] [ MAXVALUE maxvalue | NO MAXVALUE ]
    [ START [ WITH ] start ] [ CACHE cache ] [ [ NO ] CYCLE ]
    [ OWNED BY { table_name.column_name | NONE } ]`,"sql-createsequence.html"],"CREATE SERVER":["define a new foreign server",`CREATE SERVER [ IF NOT EXISTS ] server_name [ TYPE 'server_type' ] [ VERSION 'server_version' ]
    FOREIGN DATA WRAPPER fdw_name
    [ OPTIONS ( option 'value' [, ... ] ) ]`,"sql-createserver.html"],"CREATE STATISTICS":["define extended statistics",`CREATE STATISTICS [ [ IF NOT EXISTS ] statistics_name ]
    ON ( expression )
    FROM table_name

CREATE STATISTICS [ [ IF NOT EXISTS ] statistics_name ]
    [ ( statistics_kind [, ... ] ) ]
    ON { column_name | ( expression ) }, { column_name | ( expression ) } [, ...]
    FROM table_name`,"sql-createstatistics.html"],"CREATE SUBSCRIPTION":["define a new subscription",`CREATE SUBSCRIPTION subscription_name
    CONNECTION 'conninfo'
    PUBLICATION publication_name [, ...]
    [ WITH ( subscription_parameter [= value] [, ... ] ) ]`,"sql-createsubscription.html"],"CREATE TABLE":["define a new table",`CREATE [ [ GLOBAL | LOCAL ] { TEMPORARY | TEMP } | UNLOGGED ] TABLE [ IF NOT EXISTS ] table_name ( [
  { column_name data_type [ STORAGE { PLAIN | EXTERNAL | EXTENDED | MAIN | DEFAULT } ] [ COMPRESSION compression_method ] [ COLLATE collation ] [ column_constraint [ ... ] ]
    | table_constraint
    | LIKE source_table [ like_option ... ] }
    [, ... ]
] )
[ INHERITS ( parent_table [, ... ] ) ]
[ PARTITION BY { RANGE | LIST | HASH } ( { column_name | ( expression ) } [ COLLATE collation ] [ opclass ] [, ... ] ) ]
[ USING method ]
[ WITH ( storage_parameter [= value] [, ... ] ) | WITHOUT OIDS ]
[ ON COMMIT { PRESERVE ROWS | DELETE ROWS | DROP } ]
[ TABLESPACE tablespace_name ]

CREATE [ [ GLOBAL | LOCAL ] { TEMPORARY | TEMP } | UNLOGGED ] TABLE [ IF NOT EXISTS ] table_name
    OF type_name [ (
  { column_name [ WITH OPTIONS ] [ column_constraint [ ... ] ]
    | table_constraint }
    [, ... ]
) ]
[ PARTITION BY { RANGE | LIST | HASH } ( { column_name | ( expression ) } [ COLLATE collation ] [ opclass ] [, ... ] ) ]
[ USING method ]
[ WITH ( storage_parameter [= value] [, ... ] ) | WITHOUT OIDS ]
[ ON COMMIT { PRESERVE ROWS | DELETE ROWS | DROP } ]
[ TABLESPACE tablespace_name ]

CREATE [ [ GLOBAL | LOCAL ] { TEMPORARY | TEMP } | UNLOGGED ] TABLE [ IF NOT EXISTS ] table_name
    PARTITION OF parent_table [ (
  { column_name [ WITH OPTIONS ] [ column_constraint [ ... ] ]
    | table_constraint }
    [, ... ]
) ] { FOR VALUES partition_bound_spec | DEFAULT }
[ PARTITION BY { RANGE | LIST | HASH } ( { column_name | ( expression ) } [ COLLATE collation ] [ opclass ] [, ... ] ) ]
[ USING method ]
[ WITH ( storage_parameter [= value] [, ... ] ) | WITHOUT OIDS ]
[ ON COMMIT { PRESERVE ROWS | DELETE ROWS | DROP } ]
[ TABLESPACE tablespace_name ]

where column_constraint is:

[ CONSTRAINT constraint_name ]
{ NOT NULL |
  NULL |
  CHECK ( expression ) [ NO INHERIT ] |
  DEFAULT default_expr |
  GENERATED ALWAYS AS ( generation_expr ) STORED |
  GENERATED { ALWAYS | BY DEFAULT } AS IDENTITY [ ( sequence_options ) ] |
  UNIQUE [ NULLS [ NOT ] DISTINCT ] index_parameters |
  PRIMARY KEY index_parameters |
  REFERENCES reftable [ ( refcolumn ) ] [ MATCH FULL | MATCH PARTIAL | MATCH SIMPLE ]
    [ ON DELETE referential_action ] [ ON UPDATE referential_action ] }
[ DEFERRABLE | NOT DEFERRABLE ] [ INITIALLY DEFERRED | INITIALLY IMMEDIATE ]

and table_constraint is:

[ CONSTRAINT constraint_name ]
{ CHECK ( expression ) [ NO INHERIT ] |
  UNIQUE [ NULLS [ NOT ] DISTINCT ] ( column_name [, ... ] ) index_parameters |
  PRIMARY KEY ( column_name [, ... ] ) index_parameters |
  EXCLUDE [ USING index_method ] ( exclude_element WITH operator [, ... ] ) index_parameters [ WHERE ( predicate ) ] |
  FOREIGN KEY ( column_name [, ... ] ) REFERENCES reftable [ ( refcolumn [, ... ] ) ]
    [ MATCH FULL | MATCH PARTIAL | MATCH SIMPLE ] [ ON DELETE referential_action ] [ ON UPDATE referential_action ] }
[ DEFERRABLE | NOT DEFERRABLE ] [ INITIALLY DEFERRED | INITIALLY IMMEDIATE ]

and like_option is:

{ INCLUDING | EXCLUDING } { COMMENTS | COMPRESSION | CONSTRAINTS | DEFAULTS | GENERATED | IDENTITY | INDEXES | STATISTICS | STORAGE | ALL }

and partition_bound_spec is:

IN ( partition_bound_expr [, ...] ) |
FROM ( { partition_bound_expr | MINVALUE | MAXVALUE } [, ...] )
  TO ( { partition_bound_expr | MINVALUE | MAXVALUE } [, ...] ) |
WITH ( MODULUS numeric_literal, REMAINDER numeric_literal )

index_parameters in UNIQUE, PRIMARY KEY, and EXCLUDE constraints are:

[ INCLUDE ( column_name [, ... ] ) ]
[ WITH ( storage_parameter [= value] [, ... ] ) ]
[ USING INDEX TABLESPACE tablespace_name ]

exclude_element in an EXCLUDE constraint is:

{ column_name | ( expression ) } [ COLLATE collation ] [ opclass [ ( opclass_parameter = value [, ... ] ) ] ] [ ASC | DESC ] [ NULLS { FIRST | LAST } ]

referential_action in a FOREIGN KEY/REFERENCES constraint is:

{ NO ACTION | RESTRICT | CASCADE | SET NULL [ ( column_name [, ... ] ) ] | SET DEFAULT [ ( column_name [, ... ] ) ] }`,"sql-createtable.html"],"CREATE TABLE AS":["define a new table from the results of a query",`CREATE [ [ GLOBAL | LOCAL ] { TEMPORARY | TEMP } | UNLOGGED ] TABLE [ IF NOT EXISTS ] table_name
    [ (column_name [, ...] ) ]
    [ USING method ]
    [ WITH ( storage_parameter [= value] [, ... ] ) | WITHOUT OIDS ]
    [ ON COMMIT { PRESERVE ROWS | DELETE ROWS | DROP } ]
    [ TABLESPACE tablespace_name ]
    AS query
    [ WITH [ NO ] DATA ]`,"sql-createtableas.html"],"CREATE TABLESPACE":["define a new tablespace",`CREATE TABLESPACE tablespace_name
    [ OWNER { new_owner | CURRENT_ROLE | CURRENT_USER | SESSION_USER } ]
    LOCATION 'directory'
    [ WITH ( tablespace_option = value [, ... ] ) ]`,"sql-createtablespace.html"],"CREATE TEXT SEARCH CONFIGURATION":["define a new text search configuration",`CREATE TEXT SEARCH CONFIGURATION name (
    PARSER = parser_name |
    COPY = source_config
)`,"sql-createtsconfig.html"],"CREATE TEXT SEARCH DICTIONARY":["define a new text search dictionary",`CREATE TEXT SEARCH DICTIONARY name (
    TEMPLATE = template
    [, option = value [, ... ]]
)`,"sql-createtsdictionary.html"],"CREATE TEXT SEARCH PARSER":["define a new text search parser",`CREATE TEXT SEARCH PARSER name (
    START = start_function ,
    GETTOKEN = gettoken_function ,
    END = end_function ,
    LEXTYPES = lextypes_function
    [, HEADLINE = headline_function ]
)`,"sql-createtsparser.html"],"CREATE TEXT SEARCH TEMPLATE":["define a new text search template",`CREATE TEXT SEARCH TEMPLATE name (
    [ INIT = init_function , ]
    LEXIZE = lexize_function
)`,"sql-createtstemplate.html"],"CREATE TRANSFORM":["define a new transform",`CREATE [ OR REPLACE ] TRANSFORM FOR type_name LANGUAGE lang_name (
    FROM SQL WITH FUNCTION from_sql_function_name [ (argument_type [, ...]) ],
    TO SQL WITH FUNCTION to_sql_function_name [ (argument_type [, ...]) ]
);`,"sql-createtransform.html"],"CREATE TRIGGER":["define a new trigger",`CREATE [ OR REPLACE ] [ CONSTRAINT ] TRIGGER name { BEFORE | AFTER | INSTEAD OF } { event [ OR ... ] }
    ON table_name
    [ FROM referenced_table_name ]
    [ NOT DEFERRABLE | [ DEFERRABLE ] [ INITIALLY IMMEDIATE | INITIALLY DEFERRED ] ]
    [ REFERENCING { { OLD | NEW } TABLE [ AS ] transition_relation_name } [ ... ] ]
    [ FOR [ EACH ] { ROW | STATEMENT } ]
    [ WHEN ( condition ) ]
    EXECUTE { FUNCTION | PROCEDURE } function_name ( arguments )

where event can be one of:

    INSERT
    UPDATE [ OF column_name [, ... ] ]
    DELETE
    TRUNCATE`,"sql-createtrigger.html"],"CREATE TYPE":["define a new data type",`CREATE TYPE name AS
    ( [ attribute_name data_type [ COLLATE collation ] [, ... ] ] )

CREATE TYPE name AS ENUM
    ( [ 'label' [, ... ] ] )

CREATE TYPE name AS RANGE (
    SUBTYPE = subtype
    [ , SUBTYPE_OPCLASS = subtype_operator_class ]
    [ , COLLATION = collation ]
    [ , CANONICAL = canonical_function ]
    [ , SUBTYPE_DIFF = subtype_diff_function ]
    [ , MULTIRANGE_TYPE_NAME = multirange_type_name ]
)

CREATE TYPE name (
    INPUT = input_function,
    OUTPUT = output_function
    [ , RECEIVE = receive_function ]
    [ , SEND = send_function ]
    [ , TYPMOD_IN = type_modifier_input_function ]
    [ , TYPMOD_OUT = type_modifier_output_function ]
    [ , ANALYZE = analyze_function ]
    [ , SUBSCRIPT = subscript_function ]
    [ , INTERNALLENGTH = { internallength | VARIABLE } ]
    [ , PASSEDBYVALUE ]
    [ , ALIGNMENT = alignment ]
    [ , STORAGE = storage ]
    [ , LIKE = like_type ]
    [ , CATEGORY = category ]
    [ , PREFERRED = preferred ]
    [ , DEFAULT = default ]
    [ , ELEMENT = element ]
    [ , DELIMITER = delimiter ]
    [ , COLLATABLE = collatable ]
)

CREATE TYPE name`,"sql-createtype.html"],"CREATE USER":["define a new database role",`CREATE USER name [ [ WITH ] option [ ... ] ]

where option can be:

      SUPERUSER | NOSUPERUSER
    | CREATEDB | NOCREATEDB
    | CREATEROLE | NOCREATEROLE
    | INHERIT | NOINHERIT
    | LOGIN | NOLOGIN
    | REPLICATION | NOREPLICATION
    | BYPASSRLS | NOBYPASSRLS
    | CONNECTION LIMIT connlimit
    | [ ENCRYPTED ] PASSWORD 'password' | PASSWORD NULL
    | VALID UNTIL 'timestamp'
    | IN ROLE role_name [, ...]
    | IN GROUP role_name [, ...]
    | ROLE role_name [, ...]
    | ADMIN role_name [, ...]
    | USER role_name [, ...]
    | SYSID uid`,"sql-createuser.html"],"CREATE USER MAPPING":["define a new mapping of a user to a foreign server",`CREATE USER MAPPING [ IF NOT EXISTS ] FOR { user_name | USER | CURRENT_ROLE | CURRENT_USER | PUBLIC }
    SERVER server_name
    [ OPTIONS ( option 'value' [ , ... ] ) ]`,"sql-createusermapping.html"],"CREATE VIEW":["define a new view",`CREATE [ OR REPLACE ] [ TEMP | TEMPORARY ] [ RECURSIVE ] VIEW name [ ( column_name [, ...] ) ]
    [ WITH ( view_option_name [= view_option_value] [, ... ] ) ]
    AS query
    [ WITH [ CASCADED | LOCAL ] CHECK OPTION ]`,"sql-createview.html"],DEALLOCATE:ga,DECLARE:fa,DELETE:ha,DISCARD:Ca,DO:Da,"DROP ACCESS METHOD":["remove an access method","DROP ACCESS METHOD [ IF EXISTS ] name [ CASCADE | RESTRICT ]","sql-drop-access-method.html"],"DROP AGGREGATE":["remove an aggregate function",`DROP AGGREGATE [ IF EXISTS ] name ( aggregate_signature ) [, ...] [ CASCADE | RESTRICT ]

where aggregate_signature is:

* |
[ argmode ] [ argname ] argtype [ , ... ] |
[ [ argmode ] [ argname ] argtype [ , ... ] ] ORDER BY [ argmode ] [ argname ] argtype [ , ... ]`,"sql-dropaggregate.html"],"DROP CAST":["remove a cast","DROP CAST [ IF EXISTS ] (source_type AS target_type) [ CASCADE | RESTRICT ]","sql-dropcast.html"],"DROP COLLATION":["remove a collation","DROP COLLATION [ IF EXISTS ] name [ CASCADE | RESTRICT ]","sql-dropcollation.html"],"DROP CONVERSION":["remove a conversion","DROP CONVERSION [ IF EXISTS ] name [ CASCADE | RESTRICT ]","sql-dropconversion.html"],"DROP DATABASE":["remove a database",`DROP DATABASE [ IF EXISTS ] name [ [ WITH ] ( option [, ...] ) ]

where option can be:

    FORCE`,"sql-dropdatabase.html"],"DROP DOMAIN":["remove a domain","DROP DOMAIN [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-dropdomain.html"],"DROP EVENT TRIGGER":["remove an event trigger","DROP EVENT TRIGGER [ IF EXISTS ] name [ CASCADE | RESTRICT ]","sql-dropeventtrigger.html"],"DROP EXTENSION":["remove an extension","DROP EXTENSION [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-dropextension.html"],"DROP FOREIGN DATA WRAPPER":["remove a foreign-data wrapper","DROP FOREIGN DATA WRAPPER [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-dropforeigndatawrapper.html"],"DROP FOREIGN TABLE":["remove a foreign table","DROP FOREIGN TABLE [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-dropforeigntable.html"],"DROP FUNCTION":["remove a function",`DROP FUNCTION [ IF EXISTS ] name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ] [, ...]
    [ CASCADE | RESTRICT ]`,"sql-dropfunction.html"],"DROP GROUP":["remove a database role","DROP GROUP [ IF EXISTS ] name [, ...]","sql-dropgroup.html"],"DROP INDEX":["remove an index","DROP INDEX [ CONCURRENTLY ] [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-dropindex.html"],"DROP LANGUAGE":["remove a procedural language","DROP [ PROCEDURAL ] LANGUAGE [ IF EXISTS ] name [ CASCADE | RESTRICT ]","sql-droplanguage.html"],"DROP MATERIALIZED VIEW":["remove a materialized view","DROP MATERIALIZED VIEW [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-dropmaterializedview.html"],"DROP OPERATOR":["remove an operator","DROP OPERATOR [ IF EXISTS ] name ( { left_type | NONE } , right_type ) [, ...] [ CASCADE | RESTRICT ]","sql-dropoperator.html"],"DROP OPERATOR CLASS":["remove an operator class","DROP OPERATOR CLASS [ IF EXISTS ] name USING index_method [ CASCADE | RESTRICT ]","sql-dropopclass.html"],"DROP OPERATOR FAMILY":["remove an operator family","DROP OPERATOR FAMILY [ IF EXISTS ] name USING index_method [ CASCADE | RESTRICT ]","sql-dropopfamily.html"],"DROP OWNED":["remove database objects owned by a database role","DROP OWNED BY { name | CURRENT_ROLE | CURRENT_USER | SESSION_USER } [, ...] [ CASCADE | RESTRICT ]","sql-drop-owned.html"],"DROP POLICY":["remove a row-level security policy from a table","DROP POLICY [ IF EXISTS ] name ON table_name [ CASCADE | RESTRICT ]","sql-droppolicy.html"],"DROP PROCEDURE":["remove a procedure",`DROP PROCEDURE [ IF EXISTS ] name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ] [, ...]
    [ CASCADE | RESTRICT ]`,"sql-dropprocedure.html"],"DROP PUBLICATION":["remove a publication","DROP PUBLICATION [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-droppublication.html"],"DROP ROLE":["remove a database role","DROP ROLE [ IF EXISTS ] name [, ...]","sql-droprole.html"],"DROP ROUTINE":["remove a routine",`DROP ROUTINE [ IF EXISTS ] name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ] [, ...]
    [ CASCADE | RESTRICT ]`,"sql-droproutine.html"],"DROP RULE":["remove a rewrite rule","DROP RULE [ IF EXISTS ] name ON table_name [ CASCADE | RESTRICT ]","sql-droprule.html"],"DROP SCHEMA":["remove a schema","DROP SCHEMA [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-dropschema.html"],"DROP SEQUENCE":["remove a sequence","DROP SEQUENCE [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-dropsequence.html"],"DROP SERVER":["remove a foreign server descriptor","DROP SERVER [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-dropserver.html"],"DROP STATISTICS":["remove extended statistics","DROP STATISTICS [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-dropstatistics.html"],"DROP SUBSCRIPTION":["remove a subscription","DROP SUBSCRIPTION [ IF EXISTS ] name [ CASCADE | RESTRICT ]","sql-dropsubscription.html"],"DROP TABLE":["remove a table","DROP TABLE [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-droptable.html"],"DROP TABLESPACE":["remove a tablespace","DROP TABLESPACE [ IF EXISTS ] name","sql-droptablespace.html"],"DROP TEXT SEARCH CONFIGURATION":["remove a text search configuration","DROP TEXT SEARCH CONFIGURATION [ IF EXISTS ] name [ CASCADE | RESTRICT ]","sql-droptsconfig.html"],"DROP TEXT SEARCH DICTIONARY":["remove a text search dictionary","DROP TEXT SEARCH DICTIONARY [ IF EXISTS ] name [ CASCADE | RESTRICT ]","sql-droptsdictionary.html"],"DROP TEXT SEARCH PARSER":["remove a text search parser","DROP TEXT SEARCH PARSER [ IF EXISTS ] name [ CASCADE | RESTRICT ]","sql-droptsparser.html"],"DROP TEXT SEARCH TEMPLATE":["remove a text search template","DROP TEXT SEARCH TEMPLATE [ IF EXISTS ] name [ CASCADE | RESTRICT ]","sql-droptstemplate.html"],"DROP TRANSFORM":["remove a transform","DROP TRANSFORM [ IF EXISTS ] FOR type_name LANGUAGE lang_name [ CASCADE | RESTRICT ]","sql-droptransform.html"],"DROP TRIGGER":["remove a trigger","DROP TRIGGER [ IF EXISTS ] name ON table_name [ CASCADE | RESTRICT ]","sql-droptrigger.html"],"DROP TYPE":["remove a data type","DROP TYPE [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-droptype.html"],"DROP USER":["remove a database role","DROP USER [ IF EXISTS ] name [, ...]","sql-dropuser.html"],"DROP USER MAPPING":["remove a user mapping for a foreign server","DROP USER MAPPING [ IF EXISTS ] FOR { user_name | USER | CURRENT_ROLE | CURRENT_USER | PUBLIC } SERVER server_name","sql-dropusermapping.html"],"DROP VIEW":["remove a view","DROP VIEW [ IF EXISTS ] name [, ...] [ CASCADE | RESTRICT ]","sql-dropview.html"],END:Ua,EXECUTE:ba,EXPLAIN:ya,FETCH:Pa,GRANT:wa,"IMPORT FOREIGN SCHEMA":["import table definitions from a foreign server",`IMPORT FOREIGN SCHEMA remote_schema
    [ { LIMIT TO | EXCEPT } ( table_name [, ...] ) ]
    FROM SERVER server_name
    INTO local_schema
    [ OPTIONS ( option 'value' [, ... ] ) ]`,"sql-importforeignschema.html"],INSERT:Ma,LISTEN:Fa,LOAD:va,LOCK:$a,MERGE:Ha,MOVE:xa,NOTIFY:Ga,PREPARE:Wa,"PREPARE TRANSACTION":["prepare the current transaction for two-phase commit","PREPARE TRANSACTION transaction_id","sql-prepare-transaction.html"],"REASSIGN OWNED":["change the ownership of database objects owned by a database role",`REASSIGN OWNED BY { old_role | CURRENT_ROLE | CURRENT_USER | SESSION_USER } [, ...]
               TO { new_role | CURRENT_ROLE | CURRENT_USER | SESSION_USER }`,"sql-reassign-owned.html"],"REFRESH MATERIALIZED VIEW":["replace the contents of a materialized view",`REFRESH MATERIALIZED VIEW [ CONCURRENTLY ] name
    [ WITH [ NO ] DATA ]`,"sql-refreshmaterializedview.html"],REINDEX:Ba,"RELEASE SAVEPOINT":["release a previously defined savepoint","RELEASE [ SAVEPOINT ] savepoint_name","sql-release-savepoint.html"],RESET:Ya,REVOKE:Va,ROLLBACK:qa,"ROLLBACK PREPARED":["cancel a transaction that was earlier prepared for two-phase commit","ROLLBACK PREPARED transaction_id","sql-rollback-prepared.html"],"ROLLBACK TO SAVEPOINT":["roll back to a savepoint","ROLLBACK [ WORK | TRANSACTION ] TO [ SAVEPOINT ] savepoint_name","sql-rollback-to.html"],SAVEPOINT:Xa,"SECURITY LABEL":["define or change a security label applied to an object",`SECURITY LABEL [ FOR provider ] ON
{
  TABLE object_name |
  COLUMN table_name.column_name |
  AGGREGATE aggregate_name ( aggregate_signature ) |
  DATABASE object_name |
  DOMAIN object_name |
  EVENT TRIGGER object_name |
  FOREIGN TABLE object_name |
  FUNCTION function_name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ] |
  LARGE OBJECT large_object_oid |
  MATERIALIZED VIEW object_name |
  [ PROCEDURAL ] LANGUAGE object_name |
  PROCEDURE procedure_name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ] |
  PUBLICATION object_name |
  ROLE object_name |
  ROUTINE routine_name [ ( [ [ argmode ] [ argname ] argtype [, ...] ] ) ] |
  SCHEMA object_name |
  SEQUENCE object_name |
  SUBSCRIPTION object_name |
  TABLESPACE object_name |
  TYPE object_name |
  VIEW object_name
} IS { string_literal | NULL }

where aggregate_signature is:

* |
[ argmode ] [ argname ] argtype [ , ... ] |
[ [ argmode ] [ argname ] argtype [ , ... ] ] ORDER BY [ argmode ] [ argname ] argtype [ , ... ]`,"sql-security-label.html"],SELECT:ka,"SELECT INTO":["define a new table from the results of a query",`[ WITH [ RECURSIVE ] with_query [, ...] ]
SELECT [ ALL | DISTINCT [ ON ( expression [, ...] ) ] ]
    [ { * | expression [ [ AS ] output_name ] } [, ...] ]
    INTO [ TEMPORARY | TEMP | UNLOGGED ] [ TABLE ] new_table
    [ FROM from_item [, ...] ]
    [ WHERE condition ]
    [ GROUP BY expression [, ...] ]
    [ HAVING condition ]
    [ WINDOW window_name AS ( window_definition ) [, ...] ]
    [ { UNION | INTERSECT | EXCEPT } [ ALL | DISTINCT ] select ]
    [ ORDER BY expression [ ASC | DESC | USING operator ] [ NULLS { FIRST | LAST } ] [, ...] ]
    [ LIMIT { count | ALL } ]
    [ OFFSET start [ ROW | ROWS ] ]
    [ FETCH { FIRST | NEXT } [ count ] { ROW | ROWS } ONLY ]
    [ FOR { UPDATE | SHARE } [ OF table_name [, ...] ] [ NOWAIT ] [...] ]`,"sql-selectinto.html"],SET:ja,"SET CONSTRAINTS":["set constraint check timing for the current transaction","SET CONSTRAINTS { ALL | name [, ...] } { DEFERRED | IMMEDIATE }","sql-set-constraints.html"],"SET ROLE":["set the current user identifier of the current session",`SET [ SESSION | LOCAL ] ROLE role_name
SET [ SESSION | LOCAL ] ROLE NONE
RESET ROLE`,"sql-set-role.html"],"SET SESSION AUTHORIZATION":["set the session user identifier and the current user identifier of the current session",`SET [ SESSION | LOCAL ] SESSION AUTHORIZATION user_name
SET [ SESSION | LOCAL ] SESSION AUTHORIZATION DEFAULT
RESET SESSION AUTHORIZATION`,"sql-set-session-authorization.html"],"SET TRANSACTION":["set the characteristics of the current transaction",`SET TRANSACTION transaction_mode [, ...]
SET TRANSACTION SNAPSHOT snapshot_id
SET SESSION CHARACTERISTICS AS TRANSACTION transaction_mode [, ...]

where transaction_mode is one of:

    ISOLATION LEVEL { SERIALIZABLE | REPEATABLE READ | READ COMMITTED | READ UNCOMMITTED }
    READ WRITE | READ ONLY
    [ NOT ] DEFERRABLE`,"sql-set-transaction.html"],SHOW:Ka,"START TRANSACTION":["start a transaction block",`START TRANSACTION [ transaction_mode [, ...] ]

where transaction_mode is one of:

    ISOLATION LEVEL { SERIALIZABLE | REPEATABLE READ | READ COMMITTED | READ UNCOMMITTED }
    READ WRITE | READ ONLY
    [ NOT ] DEFERRABLE`,"sql-start-transaction.html"],TABLE:Qa,TRUNCATE:za,UNLISTEN:Za,UPDATE:Ja,VACUUM:eo,VALUES:no,WITH:to},oo=`General
  \\copyright             show PostgreSQL usage and distribution terms
  \\errverbose            show most recent error message at maximum verbosity
  \\g [(OPTIONS)] [FILE]  execute query (and send result to file or |pipe);
                         \\g with no arguments is equivalent to a semicolon
  \\gdesc                 describe result of query, without executing it
  \\gexec                 execute query, then execute each value in its result
  \\gset [PREFIX]         execute query and store result in psql variables
  \\gx [(OPTIONS)] [FILE] as \\g, but forces expanded output mode
  \\q                     quit psql
  \\watch [[i=]SEC] [c=N] execute query every SEC seconds, up to N times

Help
  \\? [commands]          show help on backslash commands
  \\? variables           show help on special variables
  \\h [NAME]              help on syntax of SQL commands, * for all commands

Query Buffer
  \\e [FILE] [LINE]       edit the query buffer (or file) with external editor
  \\ef [FUNCNAME [LINE]]  edit function definition with external editor
  \\ev [VIEWNAME [LINE]]  edit view definition with external editor
  \\p                     show the contents of the query buffer
  \\r                     reset (clear) the query buffer
  \\s [FILE]              display history or save it to file
  \\w FILE                write query buffer to file

Input/Output
  \\copy ...              perform SQL COPY with data stream to the client host
  \\echo [-n] [STRING]    write string to standard output (-n for no newline)
  \\i FILE                execute commands from file
  \\ir FILE               as \\i, but relative to location of current script
  \\o [FILE]              send all query results to file or |pipe
  \\qecho [-n] [STRING]   write string to \\o output stream (-n for no newline)
  \\warn [-n] [STRING]    write string to standard error (-n for no newline)

Conditional
  \\if EXPR               begin conditional block
  \\elif EXPR             alternative within current conditional block
  \\else                  final alternative within current conditional block
  \\endif                 end conditional block

Informational
  (options: S = show system objects, + = additional detail)
  \\d[S+]                 list tables, views, and sequences
  \\d[S+]  NAME           describe table, view, sequence, or index
  \\da[S]  [PATTERN]      list aggregates
  \\dA[+]  [PATTERN]      list access methods
  \\db[+]  [PATTERN]      list tablespaces
  \\dconfig[+] [PATTERN]  list configuration parameters
  \\dD[S+] [PATTERN]      list domains
  \\ddp    [PATTERN]      list default privileges
  \\dE[S+] [PATTERN]      list foreign tables
  \\df[anptw][S+] [FUNCPTRN]
                         list [only agg/normal/procedure/trigger/window] functions
  \\dF[+]  [PATTERN]      list text search configurations
  \\dg[S+] [PATTERN]      list roles
  \\di[S+] [PATTERN]      list indexes
  \\dL[S+] [PATTERN]      list procedural languages
  \\dm[S+] [PATTERN]      list materialized views
  \\dn[S+] [PATTERN]      list schemas
  \\do[S+] [OPPTRN]       list operators
  \\dO[S+] [PATTERN]      list collations
  \\dp[S]  [PATTERN]      list table, view, and sequence access privileges
  \\drg[S] [PATTERN]      list role grants
  \\ds[S+] [PATTERN]      list sequences
  \\dt[S+] [PATTERN]      list tables
  \\dT[S+] [PATTERN]      list data types
  \\du[S+] [PATTERN]      list roles
  \\dv[S+] [PATTERN]      list views
  \\dx[+]  [PATTERN]      list extensions
  \\dy[+]  [PATTERN]      list event triggers
  \\l[+]   [PATTERN]      list databases
  \\sf[+]  FUNCNAME       show a function's definition
  \\sv[+]  VIEWNAME       show a view's definition
  \\z[S]   [PATTERN]      same as \\dp

Formatting
  \\a                     toggle between unaligned and aligned output mode
  \\C [STRING]            set table title, or unset if none
  \\f [STRING]            show or set field separator for unaligned query output
  \\H                     toggle HTML output mode {html}
  \\pset [NAME [VALUE]]   set table output option
                         (border|columns|csv_fieldsep|expanded|fieldsep|
                         fieldsep_zero|footer|format|linestyle|null|
                         numericlocale|pager|pager_min_lines|recordsep|
                         recordsep_zero|tableattr|title|tuples_only)
  \\t [on|off]            show only rows {tuples}
  \\T [STRING]            set HTML <table> tag attributes, or unset if none
  \\x [on|off|auto]       toggle expanded output {expanded}

Connection
  \\c[onnect] {[DBNAME|- USER|- HOST|- PORT|-] | conninfo}
                         connect to new database (currently "{database}")
  \\conninfo              display information about current connection
  \\encoding [ENCODING]   show or set client encoding
  \\password [USERNAME]   securely change the password for a user

Operating System
  \\cd [DIR]              change the current working directory
  \\getenv PSQLVAR ENVVAR fetch environment variable
  \\setenv NAME [VALUE]   set or unset environment variable
  \\timing [on|off]       toggle timing of commands {timing}
  \\! [COMMAND]           execute command in shell or start interactive shell

Variables
  \\prompt [TEXT] NAME    prompt user to set internal variable
  \\set [NAME [VALUE]]    set internal variable, or list all if no parameters
  \\unset NAME            unset (delete) internal variable
`,io=`List of specially treated variables

psql variables:
Usage:
  psql --set=NAME=VALUE
  or \\set NAME VALUE inside psql

  AUTOCOMMIT
    if set, successful SQL commands are automatically committed
  COMP_KEYWORD_CASE
    determines the case used to complete SQL key words
    [lower, upper, preserve-lower, preserve-upper]
  DBNAME
    the currently connected database name
  ECHO
    controls what input is written to standard output
    [all, errors, none, queries]
  ECHO_HIDDEN
    if set, display internal queries executed by backslash commands;
    if set to "noexec", just show them without execution
  ENCODING
    current client character set encoding
  ERROR
    "true" if last query failed, else "false"
  FETCH_COUNT
    the number of result rows to fetch and display at a time (0 = unlimited)
  HIDE_TABLEAM
    if set, table access methods are not displayed
  HISTCONTROL
    controls command history [ignorespace, ignoredups, ignoreboth]
  HISTFILE
    file name used to store the command history
  HISTSIZE
    maximum number of commands to store in the command history
  HOST
    the currently connected database server host
  IGNOREEOF
    number of EOFs needed to terminate an interactive session
  LASTOID
    value of the last affected OID
  LAST_ERROR_MESSAGE
  LAST_ERROR_SQLSTATE
    message and SQLSTATE of last error, or empty string and "00000" if none
  ON_ERROR_ROLLBACK
    if set, an error doesn't stop a transaction (uses implicit savepoints)
  ON_ERROR_STOP
    stop batch execution after error
  PORT
    server port of the current connection
  PROMPT1
    specifies the standard psql prompt
  PROMPT2
    specifies the prompt used when a statement continues from a previous line
  PROMPT3
    specifies the prompt used during COPY ... FROM STDIN
  QUIET
    run quietly (same as -q option)
  ROW_COUNT
    number of rows returned or affected by last query, or 0
  SERVER_VERSION_NAME
  SERVER_VERSION_NUM
    server's version (in short string or numeric format)
  SHELL_ERROR
    "true" if the last shell command failed, "false" if it succeeded
  SHELL_EXIT_CODE
    exit status of the last shell command
  SHOW_ALL_RESULTS
    show all results of a combined query (\\;) instead of only the last
  SHOW_CONTEXT
    controls display of message context fields [never, errors, always]
  SINGLELINE
    if set, end of line terminates SQL commands (same as -S option)
  SINGLESTEP
    single-step mode (same as -s option)
  SQLSTATE
    SQLSTATE of last query, or "00000" if no error
  USER
    the currently connected database user
  VERBOSITY
    controls verbosity of error reports [default, verbose, terse, sqlstate]
  VERSION
  VERSION_NAME
  VERSION_NUM
    psql's version (in verbose string, short string, or numeric format)
`,Vn=n=>{var o;const e=i=>`(currently ${i?"on":"off"})`,{print:t}=n,a={html:e(t.format==="html"),tuples:e(t.tuplesOnly),expanded:`(currently ${t.expanded})`,timing:e(n.timing),database:((o=n.session)==null?void 0:o.database)??""};return oo.replace(/\{(\w+)\}/g,(i,r)=>a[r]??i)},qn=()=>io,Ae=ao,ne=Object.keys(Ae),An=n=>`Command:     ${n}
Description: ${Ae[n][0]}
Syntax:
${Ae[n][1]}

URL: https://www.postgresql.org/docs/16/${Ae[n][2]}

`,ro=(n,e)=>{if(!n){const a=Math.max(...ne.map(s=>s.length)),o=Math.max(1,Math.floor((Math.max(e,80)-1)/(a+1))),i=Math.ceil(ne.length/o);return`Available help:
${Array.from({length:i},(s,E)=>`  ${ne.filter((l,c)=>c%i===E).map((l,c,T)=>c<T.length-1?l.padEnd(a+1):l).join("")}`).join(`
`)}
`}if(n==="*")return ne.map(An).join("");const t=n.toUpperCase().trim().split(/\s+/);for(const a of[t.length,2,1]){if(a>t.length)continue;const o=t.slice(0,a).join(" "),i=Ae[o]?[o]:ne.filter(r=>r.startsWith(o));if(i.length>0)return i.map(An).join("")}return`No help available for "${n}".
Try \\h with no arguments to see available help.
`},so=`PostgreSQL Database Management System
(also known as Postgres, formerly known as Postgres95)

Portions Copyright (c) 1996-2023, PostgreSQL Global Development Group

Portions Copyright (c) 1994, The Regents of the University of California

Permission to use, copy, modify, and distribute this software and its
documentation for any purpose, without fee, and without a written agreement
is hereby granted, provided that the above copyright notice and this
paragraph and the following two paragraphs appear in all copies.

IN NO EVENT SHALL THE UNIVERSITY OF CALIFORNIA BE LIABLE TO ANY PARTY FOR
DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, INCLUDING
LOST PROFITS, ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS
DOCUMENTATION, EVEN IF THE UNIVERSITY OF CALIFORNIA HAS BEEN ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.

THE UNIVERSITY OF CALIFORNIA SPECIFICALLY DISCLAIMS ANY WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS FOR A PARTICULAR PURPOSE.  THE SOFTWARE PROVIDED HEREUNDER IS
ON AN "AS IS" BASIS, AND THE UNIVERSITY OF CALIFORNIA HAS NO OBLIGATIONS TO
PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.

`,Te=n=>{n.buffer.text.trim()||(n.buffer.text=n.previous)},le=n=>(e,t)=>e.setPrint(n,t.text()),dn=(n,e,t)=>a=>a.setPrint(n,a.print[n]===e?t:e),Sn=n=>(e,t,a)=>{const o={...e.print,...n&&{expanded:"on"}};let i=t.file();if(i!=null&&i.startsWith("(")){const r=[i.slice(1)];for(;r[r.length-1]!==void 0&&!r[r.length-1].endsWith(")");){const s=t.text();if(s===void 0)return e.fail("\\g: missing right parenthesis");r.push(s)}for(const s of r.map(E=>E.replace(/\)$/,"")).filter(Boolean)){const[,E,l]=s.match(/^([^=]*)(?:=([^]*))?$/),c=vn(o,E,l);if("problem"in c)return e.fail(c.problem)}i=t.file()}return Te(a),{result:"send",how:{to:i,print:o}}},$e=n=>(e,t)=>{const a=[];let o=`
`;for(let i=t.next();i;i=t.next())a.length===0&&i.text==="-n"&&!i.quoted&&o?o="":a.push(i.text);n(e,a.join(" ")+o)};function*Xn(n,e,t){const{shell:a}=n,o=`/tmp/psql.edit.${a.pid}.sql`;a.createFile(o,e?e.endsWith(`
`)?e:`${e}
`:""),yield*hn(a,Cn(a,a.envVars.PSQL_EDITOR),o,t);const i=a.readForRedirect(o);return a.removeItem(o),"content"in i?i.content:e}const Nn=(n,e)=>{const t=e.all().join(" "),a=ie(t);return a===void 0&&n.fail(`unrecognized value "${t}" for "\\if expression": Boolean expected`),a??!1},Xe={q:()=>"quit",copyright:n=>n.say(so),errverbose:n=>{const{lastError:e}=n;return e?(n.fail(Ce(e.report,e.query,"verbose","always").trimEnd()),!0):n.say(`There is no previous error.
`)},g:Sn(!1),gx:Sn(!0),gset:(n,e,t)=>(Te(t),{result:"send",how:{gset:e.text()??""}}),gexec:(n,e,t)=>(Te(t),{result:"send",how:{gexec:!0}}),gdesc:(n,e,t)=>(Te(t),{result:"send",how:{gdesc:!0}}),*watch(n,e,t){let[a,o]=[2,1/0];Te(t);const i=t.buffer.text;t.reset();for(const r of e.all()){const[,s,E]=r.match(/^(?:([ic]\w*)=)?(.*)$/),l=Number(E);if(E===""||Number.isNaN(l)||l<0||s!=null&&s.startsWith("c")&&!(l>0))return n.fail(s!=null&&s.startsWith("c")?`\\watch: incorrect iteration count "${E}"`:`\\watch: incorrect interval value "${E}"`);s!=null&&s.startsWith("c")?o=l:a=l}if(!i)return n.fail("\\watch cannot be used with an empty query");for(let r=0;r<o;r++)if(r>0&&(yield{wait:a*1e3}),!(yield*n.send(i,{title:`${n.print.title?`${n.print.title}	`:""}${To(new Date)} (every ${a}s)
`})))return!1},"?":(n,e)=>{const t=e.text();return n.page(t==="variables"?qn():Vn(n))},h:(n,e)=>n.page(ro(e.whole().replace(/;$/,""),n.shell.columns??80)),p:(n,e,t)=>n.say(t.buffer.text?`${t.buffer.text}
`:t.previous?`${t.previous}
`:`Query buffer is empty.
`),r:(n,e,t)=>{t.buffer.text="",t.scanner.reset(),n.tell("Query buffer reset (cleared).")},s:(n,e)=>{const t=n.history.map(i=>`${i}
`).join(""),a=e.text();if(!a)return n.page(t);const o=n.shell.openForWrite(a,!1);if(o)return n.fail(`could not save history to file "${a}": ${o}`);n.shell.createFile(a,t),n.tell(`Wrote history to file "${a}".`)},*w(n,e,t){const a=e.file();if(!a)return n.fail("\\w: missing required argument");const o=`${t.buffer.text||t.previous}
`;if(a.startsWith("|"))return void(yield*n.runShell(a.slice(1),o));const i=n.shell.openForWrite(a,!1);return i?n.fail(`${a}: ${i}`):n.shell.createFile(a,o)},*e(n,e,t){if(!n.onScreen)return n.fail("\\e: there is no terminal to edit in");const[a,o]=[e.text(),e.text()],i=[a,o].find(s=>/^\d+$/.test(s??"")),r=a&&a!==i?a:void 0;if(r){yield*hn(n.shell,Cn(n.shell,n.shell.envVars.PSQL_EDITOR),r,i===void 0?void 0:Number(i));const s=n.shell.readForRedirect(r);if("error"in s)return!0;t.buffer.text=s.content}else t.buffer.text=yield*Xn(n,t.buffer.text||t.previous,i===void 0?void 0:Number(i));return t.buffer.text.trim()?n.say(`${t.buffer.text.trimEnd()}
`):t.buffer.text="","edited"},copy:(n,e)=>Ft(n,e.whole()),echo:$e((n,e)=>n.say(e)),qecho:$e((n,e)=>n.write(e)),warn:$e((n,e)=>n.stderr(e)),*i(n,e,t,a){var s,E;const o=e.text();if(!o)return n.fail(`\\${a}: missing required argument`);const i=a.startsWith("ir")||a==="include_relative"?(E=(s=t.file)==null?void 0:s.match(/^.*\//))==null?void 0:E[0]:void 0,r=yield*n.include(i&&!o.startsWith("/")?i+o:o);return r==="quit"?!0:r},*o(n,e){return yield*n.redirect(e.file())},if:(n,e,t)=>{t.ifs.push({state:t.active?Nn(n,e)?"true":"false":"ignored",length:t.buffer.text.length,parens:t.scanner.parens})},elif:(n,e,t)=>{const a=t.ifs[t.ifs.length-1];if(!a)return n.fail("\\elif: no matching \\if");if(a.state.startsWith("else"))return n.fail("\\elif: cannot occur after \\else");He(t),a.state=a.state==="false"?Nn(n,e)?"true":"false":"ignored"},else:(n,e,t)=>{const a=t.ifs[t.ifs.length-1];if(!a)return n.fail("\\else: no matching \\if");if(a.state.startsWith("else"))return n.fail("\\else: cannot occur after \\else");He(t),a.state=a.state==="false"?"else-true":"else-false"},endif:(n,e,t)=>{if(t.ifs.length===0)return n.fail("\\endif: no matching \\if");He(t),t.ifs.pop()},a:dn("format","aligned","unaligned"),C:le("title"),f:le("fieldsep"),H:dn("format","html","aligned"),pset:(n,e)=>{const[t,a]=[e.text(),e.text()];if(t!==void 0)return n.setPrint(t,a);n.say(Zt(n.print))},t:le("tuples_only"),T:le("tableattr"),x:le("expanded"),*c(n,e){var T,R;let[t,a,o,i]=e.all("name");const r=t==null?void 0:t.match(/^postgres(?:ql)?:\/\/(?:([^:@/]+)(?::[^@]*)?@)?([^:/?]*)(?::(\d+))?(?:\/([^?]*))?/);r&&([a,o,i,t]=[r[1],r[2],r[3],r[4]]);const s=(p,m)=>p===void 0||p==="-"||p===""?m:p,{variables:E}=n,l=s(o,K);if(![K,"localhost","127.0.0.1"].includes(l)||s(i,"5432")!=="5432")return n.fail(`${kn(l,s(i,"5432"))}
Previous connection kept`);const c=yield*n.connect(s(a,((T=n.session)==null?void 0:T.user)??E.get("USER")),s(t,((R=n.session)==null?void 0:R.database)??E.get("DBNAME")));if(c)return n.fail(`${c}
Previous connection kept`);n.status="I",n.tell(`You are now connected to database "${n.session.database}" as user "${n.session.user}".`)},conninfo:n=>n.say(`You are connected to database "${n.session.database}" as user "${n.session.user}" via socket in "${K}" at port "5432".
`),encoding:(n,e)=>{const t=e.text();return t?/^utf-?8$/i.test(t)||n.fail(`${t}: invalid encoding name or conversion procedure not found`):n.say(`UTF8
`)},*password(n,e){const a=yield{ask:{prompt:`Enter new password for user "${e.text("name")??n.session.user}": `,secret:!0}};if(a===null)return;const o=yield{ask:{prompt:"Enter it again: ",secret:!0}};if(a!==o)return n.fail("Passwords didn't match.");n.note("Nothing was changed: nobody asks for a password here, and yours is better kept to yourself.")},cd:(n,e)=>{const{shell:t}=n,a=e.text()??t.user.home;if(!t.isDirectory(a))return n.fail(`\\cd: could not change directory to "${a}": ${t.pathExists(a)?"Not a directory":t.whyMissing(a)}`);t.setCurrentPath(t.resolvePath(a))},getenv:(n,e)=>{const[t,a]=[e.text(),e.text()];if(!t||!a)return n.fail("\\getenv: missing required argument");const o=n.shell.envVars[a],i=o===void 0?null:n.variables.set(t,o);return i?n.fail(i):!0},setenv:(n,e)=>{const[t,a]=[e.text(),e.text()];if(!t)return n.fail("\\setenv: missing required argument");if(t.includes("="))return n.fail('\\setenv: environment variable name must not contain "="');a===void 0?delete n.shell.envVars[t]:n.shell.envVars[t]=a},timing:(n,e)=>{const t=e.text(),a=t===void 0?!n.timing:n.boolean(t,"\\timing");return a!==void 0&&(n.timing=a),n.tell(`Timing is ${n.timing?"on":"off"}.`),a!==void 0},*"!"(n,e){const t=e.whole();t?yield*n.runShell(t):n.note("For a shell, leave with \\q and come back with `psql`. \\! COMMAND runs one command.")},*prompt(n,e){const t=e.all().filter(r=>r!=="-1"),a=t.pop();if(!a)return n.fail("\\prompt: missing required argument");const o=n.io.in?n.io.in.line():yield{ask:{prompt:t.join(" ")}},i=n.variables.set(a,o??"");return i?n.fail(i):!0},set:(n,e)=>{const t=e.text();if(t===void 0)return n.say(n.variables.list());const a=e.all(),o=n.variables.set(t,a.join(""));return o?n.fail(o):!0},unset:(n,e)=>{const t=e.text();if(!t)return n.fail("\\unset: missing required argument");const a=n.variables.unset(t);return a?n.fail(a):!0}},Eo={quit:"q",help:"h",print:"p",reset:"r",write:"w",edit:"e",include:"i",ir:"i",include_relative:"i",out:"o",connect:"c"},He=n=>{const e=n.ifs[n.ifs.length-1];n.active?e.length=n.buffer.text.length:(n.buffer.text=n.buffer.text.slice(0,e.length),n.scanner.parens=e.parens)},kn=(n,e)=>n.startsWith("/")?ye(`No such file or directory
	Is the server running locally and accepting connections on that socket?`).replace(/"[^"]*"/,`"${n}/.s.PGSQL.${e}"`):n==="localhost"||n==="127.0.0.1"?`connection to server at "${n}" (127.0.0.1), port ${e} failed: Connection refused
	Is the server running on that host and accepting TCP/IP connections?`:`could not translate host name "${n}" to address: Name or service not known`,lo="Sun Mon Tue Wed Thu Fri Sat".split(" "),co="Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" "),To=n=>`${lo[n.getDay()]} ${co[n.getMonth()]} ${String(n.getDate()).padStart(2)} ${n.toTimeString().slice(0,8)} ${n.getFullYear()}`,Ro=[...Object.keys(Xe),"connect","ir",...Object.keys(Wn),"sf","sv","ef","ev"].sort(),po=n=>{const e=Xe[n]??Xe[Eo[n]];return e||(/^s[fv]\+?$/.test(n)?function*(t,a){return(yield*mn(t,n,a.whole()))!==!1}:/^e[fv]$/.test(n)?function*(t,a,o){const i=yield*mn(t,`s${n[1]}`,a.whole(),!0);return typeof i!="string"?!1:(o.buffer.text=yield*Xn(t,i),!0)}:ra(n))};function*mo(n,e,t,a){const{name:o,at:i}=bt(t,a),r=new wt(t,i,n.variables.get,n.capture,T=>n.fail(T));if(!e.active&&!["if","elif","else","endif"].includes(o))return e.interactive&&n.fail(`\\${o} command ignored; use \\endif or Ctrl-C to exit current \\if block`),r.finish(),{at:r.at,result:"ok"};const s=po(o);if(!s)return n.fail(`invalid command \\${o}`),e.interactive&&n.stderr(`Try \\? for help.
`),r.all(),r.finish(),{at:r.at,result:"error"};const E=s(n,r,e,o),l=typeof E=="object"&&"next"in E?yield*E:E,c=typeof l=="object"?l:{result:l===!1?"error":l===!0||l===void 0?"ok":l};for(const T of c.result==="error"?(r.finish(),[]):r.finish())n.warn(`\\${o}: extra argument "${T}" ignored`);return{...c,result:r.broken?"error":c.result,at:r.at}}const xe={bool:"wW",value:"hpU",long:["no-password","password"],longValue:["host","port","username"]},Ue=n=>Ce(n,"").trimEnd(),H=(n,e)=>n.write([x(`${e}
`,"error")]),ze=(n,e,t,a,o,i)=>{const r=l=>typeof xe[l]=="string"?`${xe[l]}${t[l]??""}`:[...xe[l],...t[l]??[]],s=dt(e,{bool:`${r("bool")}V?`,value:r("value"),long:[...r("long"),"version","help"],longValue:r("longValue")}),E=s.unknown?s.unknown.startsWith("--")?`unrecognized option '${s.unknown}'`:`invalid option -- '${s.unknown}'`:s.lacks?s.lacks.startsWith("--")?`option '${s.lacks}' requires an argument`:`option requires an argument -- '${s.lacks}'`:null;if(o.status=E?1:0,E)return H(i,`${n}: ${E}
${n}: hint: Try "${n} --help" for more information.`),null;if(s.has("?","help"))i.write([x(a)]);else if(s.has("V","version"))i.write([x(`${n} (PostgreSQL) 16.16
`)]);else return o.status=void 0,s;return null},jn=(n,e,t)=>{const{envVars:a}=n,o=t==null?void 0:t.match(/^postgres(?:ql)?:\/\/(?:([^:@/]+)(?::[^@]*)?@)?([^:/?]*)(?::(\d+))?(?:\/([^?]*))?/),i=!o&&(t!=null&&t.includes("="))?Object.fromEntries([...t.matchAll(/(\w+)\s*=\s*('(?:[^']|\\')*'|\S+)/g)].map(([,c,T])=>[c,T.replace(/^'|'$/g,"")])):void 0,r=e.get("h","host")??((o==null?void 0:o[2])||(i==null?void 0:i.host)||a.PGHOST||K),s=e.get("p","port")??(o==null?void 0:o[3])??(i==null?void 0:i.port)??a.PGPORT??"5432";if(![K,"localhost","127.0.0.1","/tmp"].includes(r)||s!=="5432")return{problem:kn(r,s)};const E=e.get("U","username")??(o==null?void 0:o[1])??(i==null?void 0:i.user)??a.PGUSER??n.user.name,l=o?o[4]||void 0:i?i.dbname:t;return{user:E,database:l??a.PGDATABASE}};function*Kn(n,e,t){if(e.running)return!0;t.interpreter.isLive(t,!0)&&t.write([he("Starting PostgreSQL… The first time it has a few megabytes to download.")]);try{return yield*V(e.start()),!0}catch(a){if(!(a instanceof ut))throw a;return H(t,`${n}: error: ${ye(`No such file or directory
	Is the server running locally and accepting connections on that socket?`)}`),t.write([he(`PostgreSQL could not start: ${a.message}. The first time it has a few megabytes to download: check your connection and run ${n} again. If it still fails, reload the page.`)]),!1}}function*Qn(n,e,t,a,o,i){const r=jn(e,a,o);if("problem"in r)return H(i,`${n}: error: ${r.problem}`),null;if(!(yield*Kn(n,t,i)))return null;try{return yield*V(t.connect(r.user,r.database??r.user))}catch(s){if(!(s instanceof Se))throw s;return H(i,`${n}: error: ${ye(Ue(s.report))}`),null}}const un=`psql is the PostgreSQL interactive terminal.

Usage:
  psql [OPTION]... [DBNAME [USERNAME]]

General options:
  -c, --command=COMMAND    run only single command (SQL or internal) and exit
  -d, --dbname=DBNAME      database name to connect to (default: "user")
  -f, --file=FILENAME      execute commands from file, then exit
  -l, --list               list available databases, then exit
  -v, --set=, --variable=NAME=VALUE
                           set psql variable NAME to VALUE
                           (e.g., -v ON_ERROR_STOP=1)
  -V, --version            output version information, then exit
  -X, --no-psqlrc          do not read startup file (~/.psqlrc)
  -1 ("one"), --single-transaction
                           execute as a single transaction (if non-interactive)
      --help=commands      list backslash commands, then exit
      --help=variables     list special variables, then exit

Input and output options:
  -a, --echo-all           echo all input from script
  -b, --echo-errors        echo failed commands
  -e, --echo-queries       echo commands sent to server
  -E, --echo-hidden        display queries that internal commands generate
  -o, --output=FILENAME    send query results to file (or |pipe)
  -q, --quiet              run quietly (no messages, only query output)
  -s, --single-step        single-step mode (confirm each query)
  -S, --single-line        single-line mode (end of line terminates SQL command)

Output format options:
  -A, --no-align           unaligned table output mode
      --csv                CSV (Comma-Separated Values) table output mode
  -F, --field-separator=STRING
                           field separator for unaligned output (default: "|")
  -H, --html               HTML table output mode
  -P, --pset=VAR[=ARG]     set printing option VAR to ARG (see \\pset command)
  -R, --record-separator=STRING
                           record separator for unaligned output (default: newline)
  -t, --tuples-only        print rows only
  -T, --table-attr=TEXT    set HTML table tag attributes (e.g., width, border)
  -x, --expanded           turn on expanded table output
  -z, --field-separator-zero
                           set field separator for unaligned output to zero byte
  -0, --record-separator-zero
                           set record separator for unaligned output to zero byte

Connection options:
  -h, --host=HOSTNAME      database server host or socket directory (default: "/var/run/postgresql")
  -p, --port=PORT          database server port (default: "5432")
  -U, --username=USERNAME  database user name (default: "user")
  -w, --no-password        never prompt for password
  -W, --password           force password prompt (should happen automatically)

For more information, type "\\?" (for internal commands) or "\\help" (for SQL
commands) from within psql, or consult the psql section in the PostgreSQL
documentation.

Report bugs to <pgsql-bugs@lists.postgresql.org>.
PostgreSQL home page: <https://www.postgresql.org/>
`,Ao=`createdb creates a PostgreSQL database.

Usage:
  createdb [OPTION]... [DBNAME] [DESCRIPTION]

Options:
  -e, --echo                   show the commands being sent to the server
  -O, --owner=OWNER            database user to own the new database
  -T, --template=TEMPLATE      template database to copy
  -V, --version                output version information, then exit
  -?, --help                   show this help, then exit

Connection options:
  -h, --host=HOSTNAME          database server host or socket directory
  -p, --port=PORT              database server port
  -U, --username=USERNAME      user name to connect as
  -w, --no-password            never prompt for password
  -W, --password               force password prompt
  --maintenance-db=DBNAME      alternate maintenance database

By default, a database with the same name as the current user is created.

Report bugs to <pgsql-bugs@lists.postgresql.org>.
PostgreSQL home page: <https://www.postgresql.org/>
`,So=`dropdb removes a PostgreSQL database.

Usage:
  dropdb [OPTION]... DBNAME

Options:
  -e, --echo                show the commands being sent to the server
  -f, --force               try to terminate other connections before dropping
  -i, --interactive         prompt before deleting anything
  -V, --version             output version information, then exit
  --if-exists               don't report error if database doesn't exist
  -?, --help                show this help, then exit

Connection options:
  -h, --host=HOSTNAME       database server host or socket directory
  -p, --port=PORT           database server port
  -U, --username=USERNAME   user name to connect as
  -w, --no-password         never prompt for password
  -W, --password            force password prompt
  --maintenance-db=DBNAME   alternate maintenance database

Report bugs to <pgsql-bugs@lists.postgresql.org>.
PostgreSQL home page: <https://www.postgresql.org/>
`,No=`pg_dump dumps a database as a text file or to other formats.

Usage:
  pg_dump [OPTION]... [DBNAME]

General options:
  -f, --file=FILENAME          output file name
  -F, --format=p               output file format (here, only plain text)
  -V, --version                output version information, then exit
  -?, --help                   show this help, then exit

Options controlling the output content:
  -a, --data-only              dump only the data, not the schema
  -c, --clean                  clean (drop) database objects before recreating
  -C, --create                 include commands to create database in dump
  -n, --schema=PATTERN         dump the specified schema(s) only
  -O, --no-owner               skip restoration of object ownership in
                               plain-text format
  -s, --schema-only            dump only the schema, no data
  -t, --table=PATTERN          dump only the specified table(s)
  -T, --exclude-table=PATTERN  do NOT dump the specified table(s)
  -x, --no-privileges          do not dump privileges (grant/revoke)
  --column-inserts             dump data as INSERT commands with column names
  --if-exists                  use IF EXISTS when dropping objects
  --inserts                    dump data as INSERT commands, rather than COPY

Connection options:
  -d, --dbname=DBNAME      database to dump
  -h, --host=HOSTNAME      database server host or socket directory
  -p, --port=PORT          database server port number
  -U, --username=NAME      connect as specified database user

If no database name is supplied, then the PGDATABASE environment
variable value is used.
`,Re=n=>/^[a-z_][a-z0-9_]*$/.test(n)?n:be(n);function*uo(n,e,t,a,o){var i;t&&a.write([x(`SELECT pg_catalog.set_config('search_path', '', false);
`)]);for(const r of e){t&&a.write([x(`${r}
`)]);const s=yield*V(n.query(r));for(const l of s.results.flatMap(c=>c.notices))a.write([{...x(`${Ue(l)}
`,"error"),info:!0}]);const E=(i=s.results.find(l=>l.error))==null?void 0:i.error;if(E)return H(a,`${o}: ${Ue(E)}`),!1}return!0}const zn=(n,e,t,a,o,i)=>({name:e,description:t,ownHelp:!0,execute:()=>[],*run(r,s,E){const l=ze(e,r,{...a,longValue:[...a.longValue??[],"maintenance-db"]},o,s,E);if(!l)return;const c=yield*i(E,s,l);if(!c)return 1;const T=yield*Qn(e,s,n,l,l.get("maintenance-db")??"postgres",E);if(!T)return 1;try{return(yield*uo(T,c.statements,l.has("e","echo"),E,`${e}: error: ${c.failure}`))?0:1}catch(R){if(!(R instanceof ke))throw R;return H(E,`${e}: error: ${c.failure}: server closed the connection unexpectedly`),1}finally{T.close()}}}),Oo=n=>zn(n,"createdb","Make a new database",{bool:"e",value:"OT",long:["echo"],longValue:["owner","template"]},Ao,function*(e,t,a){const[o=t.envVars.PGDATABASE??t.envVars.PGUSER??t.user.name,i,r]=a.operands;if(r!==void 0)return H(e,`createdb: error: too many command-line arguments (first is "${r}")
createdb: hint: Try "createdb --help" for more information.`),null;const[s,E]=[a.get("O","owner"),a.get("T","template")];return{statements:[`CREATE DATABASE ${Re(o)}${s?` OWNER ${Re(s)}`:""}${E?` TEMPLATE ${Re(E)}`:""};`,...i===void 0?[]:[`COMMENT ON DATABASE ${Re(o)} IS ${Un(i).trim()};`]],failure:"database creation failed"}}),Io=n=>zn(n,"dropdb","Remove a database",{bool:"efi",long:["echo","force","interactive","if-exists"]},So,function*(e,t,a){const[o]=a.operands;return o===void 0?(H(e,`dropdb: error: missing required argument database name
dropdb: hint: Try "dropdb --help" for more information.`),null):a.has("i","interactive")&&(e.write([x(`Database "${o}" will be permanently removed.
`)]),!(yield*St("Are you sure? (y/n) ",t,e)))?null:{statements:[`DROP DATABASE ${a.has("if-exists")?"IF EXISTS ":""}${Re(o)}${a.has("f","force")?" WITH (FORCE)":""};`],failure:"database removal failed"}}),_o={bool:"acCOsx",value:"fFdntT",long:["data-only","clean","create","no-owner","schema-only","no-privileges","no-acl","column-inserts","attribute-inserts","inserts","if-exists"],longValue:["file","format","dbname","schema","table","exclude-table"]},Le=n=>`'${n.replace(/'/g,"''")}'`,Lo=n=>{const e=i=>new RegExp(`^${i.replace(/"/g,"").replace(/[.+^${}()|[\]\\]/g,"\\$&").replace(/\*/g,".*").replace(/\?/g,".")}$`),t=n.split("."),a=e(t.pop()),o=t.length>0?e(t.pop()):void 0;return(i,r)=>a.test(r)&&(!o||o.test(i))},go=n=>{const[,e,t,a,o]=n.match(/^CREATE OR REPLACE ([^]*?)\n( LANGUAGE [^]*?)\nAS ((?:'[^\n]*', )?\$\w*\$)([^]*)\$\w*\$\s*$/)??[];if(e===void 0||a.startsWith("'"))return`${n.replace(/^CREATE OR REPLACE /,"CREATE ").trimEnd()};`;const i=o.includes("$$")?a:"$$";return`CREATE ${e.replace(/\n RETURNS/," RETURNS")}
    ${t.trim().replace(/\n\s*/g," ")}
    AS ${i}${o}${i};`},ge=(n,e=!1)=>`--
-- ${e?"Data for ":""}Name: ${n.name}; Type: ${n.type}; Schema: ${n.schema}; Owner: ${n.owner}
--

`,ee="n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'",Ge=(n,e)=>`NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '${n}'::regclass AND d.objid = ${e} AND d.deptype = 'e')`,fo={r:"SELECT",a:"INSERT",w:"UPDATE",d:"DELETE",D:"TRUNCATE",x:"REFERENCES",t:"TRIGGER",m:"MAINTAIN",U:"USAGE",C:"CREATE",X:"EXECUTE"},ho={TABLE:"arwdDxtm",SEQUENCE:"rwU",SCHEMA:"UC",FUNCTION:"X"},We=(n,e,t,a)=>(n??"").replace(/^\{|\}$/g,"").split(",").filter(Boolean).map(o=>{const[,i,r]=o.replace(/"/g,"").match(/^(.*)=([^/]*)\//);if(i===a)return"";const s=r.replace(/\*/g,"");return`GRANT ${[...ho[e]].every(l=>s.includes(l))?"ALL":[...s].map(l=>fo[l]).join(",")} ON ${e} ${t} TO ${i===""?"PUBLIC":i};
`}).join(""),On=`SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;
`;class Co{constructor(e,t){f(this,"unknown",[]);f(this,"late",[]);this.session=e,this.o=t}*rows(e){return yield*V(this.session.rows(e))}*write(){const{o:e}=this,[[t]]=yield*this.rows("SELECT current_setting('server_version')");yield*this.rows("SELECT set_config('search_path', '', false)");const a=e.dataOnly?[]:yield*this.before(),o=yield*this.relations(),i=new Map(yield*this.rows("SELECT objid::text, refobjid::text FROM pg_depend WHERE classid = 'pg_class'::regclass AND refclassid = 'pg_class'::regclass AND deptype IN ('a', 'i') AND refobjsubid > 0")),r=o.filter(m=>[m,o.find(N=>N.oid===i.get(m.oid))].some(N=>N&&e.wanted(N.schema,N.name))),s=[];if(!e.dataOnly)for(const m of r)s.push(...yield*this.relation(m,r));const E=e.schemaOnly?"":yield*this.data(r),l=e.dataOnly?[]:yield*this.after(r);l.push(...s.filter(m=>m.type==="ACL"));const c=s.filter(m=>m.type!=="ACL"),T=[...a,...c,...l];if(!e.owner)for(const m of T)m.owner="-";const R=e.clean&&!e.create?T.map(m=>m.drop).filter(Boolean).reverse().map(m=>`${e.ifExists?m.replace(/^(ALTER TABLE|DROP [A-Z ]+?)( ONLY)? (?=[^A-Z])/,"$1 IF EXISTS$2 ").replace(" DROP CONSTRAINT "," DROP CONSTRAINT IF EXISTS "):m}
`).join(""):"",p=m=>m.map(N=>ge(N)+N.sql+`

`).join("");return`--
-- PostgreSQL database dump
--

-- Dumped from database version ${t}
-- Dumped by pg_dump version 16.16

${On}
${e.create?`${yield*this.database()}${On}
`:""}${R&&`${R}
`}${p(a)}${r.some(m=>m.kind==="r")&&!e.dataOnly?`SET default_tablespace = '';

SET default_table_access_method = heap;

`:""}${p(c)}${E}${p(l)}--
-- PostgreSQL database dump complete
--

`}*database(){const[[e,t,a,o]]=yield*this.rows("SELECT quote_ident(current_database()), quote_ident(pg_get_userbyid(datdba)), pg_encoding_to_char(encoding), datctype FROM pg_database WHERE datname = current_database()"),i={name:e,type:"DATABASE",schema:"-",owner:this.o.owner?t:"-"};return`${this.o.clean?`DROP DATABASE ${this.o.ifExists?"IF EXISTS ":""}${e};
`:""}${ge(i)}CREATE DATABASE ${e} WITH TEMPLATE = template0 ENCODING = '${a}' LOCALE_PROVIDER = libc LOCALE = '${o}';

${this.o.owner?`
ALTER DATABASE ${e} OWNER TO ${t};

`:""}\\connect ${e}

`}owned(e,t,a){return this.o.owner?`

ALTER ${e} ${t} OWNER TO ${a};`:""}*before(){const{o:e}=this;if(e.partial)return[];const t=[];for(const[r,s,E]of yield*this.rows(`SELECT quote_ident(n.nspname), quote_ident(pg_get_userbyid(n.nspowner)), n.nspacl::text FROM pg_namespace n WHERE ${ee} AND n.nspname <> 'public' ORDER BY 1`))t.push({name:r,type:"SCHEMA",schema:"-",owner:s,sql:`CREATE SCHEMA ${r};
${this.owned("SCHEMA",r,s)}${e.privileges&&E?`

${We(E,"SCHEMA",r,s)}`:""}`.trimEnd()+`
`,drop:`DROP SCHEMA ${r};`});const a=yield*this.rows(`SELECT n.nspname, t.typname, quote_ident(n.nspname) || '.' || quote_ident(t.typname), quote_ident(pg_get_userbyid(t.typowner)), t.typtype::text,
      (SELECT string_agg('    ' || quote_literal(e.enumlabel), E',\\n' ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid),
      (SELECT string_agg('	' || quote_ident(a.attname) || ' ' || format_type(a.atttypid, a.atttypmod), E',\\n' ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid = t.typrelid AND a.attnum > 0),
      format_type(t.typbasetype, t.typtypmod) || coalesce(' DEFAULT ' || t.typdefault, '') || CASE WHEN t.typnotnull THEN ' NOT NULL' ELSE '' END,
      (SELECT string_agg(E'\\n\\tCONSTRAINT ' || quote_ident(c.conname) || ' ' || pg_get_constraintdef(c.oid), '' ORDER BY c.conname) FROM pg_constraint c WHERE c.contypid = t.oid AND c.contype = 'c')
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace LEFT JOIN pg_class c ON c.oid = t.typrelid
      WHERE ${ee} AND t.typtype IN ('e', 'c', 'd') AND (t.typrelid = 0 OR c.relkind = 'c') AND ${Ge("pg_type","t.oid")} ORDER BY 1, 2`);for(const[r,s,E,l,c,T,R,p,m]of a){const N=c==="d"?"DOMAIN":"TYPE",_=c==="e"?`CREATE TYPE ${E} AS ENUM (
${T}
);`:c==="c"?`CREATE TYPE ${E} AS (
${R}
);`:`CREATE DOMAIN ${E} AS ${p}${m??""};`;t.push({name:s,type:N,schema:r,owner:l,sql:`${_}
${this.owned(N,E,l)}`.trimEnd()+`
`,drop:`DROP ${N} ${E};`})}const o=yield*this.rows(`SELECT n.nspname, p.proname || '(' || a.types || ')', quote_ident(n.nspname) || '.' || quote_ident(p.proname) || '(' || a.types || ')', quote_ident(pg_get_userbyid(p.proowner)), p.prokind::text, pg_get_functiondef(p.oid), p.proacl::text
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace, LATERAL (SELECT coalesce(string_agg(format_type(t, NULL), ', ' ORDER BY o), '') AS types FROM unnest(p.proargtypes) WITH ORDINALITY AS u(t, o)) a WHERE ${ee} AND p.prokind IN ('f', 'p', 'w') AND ${Ge("pg_proc","p.oid")} ORDER BY 1, 2`);for(const[r,s,E,l,c,T,R]of o){const p=c==="p"?"PROCEDURE":"FUNCTION",m=go(T);t.push({name:s,type:p,schema:r,owner:l,sql:`${m}
${this.owned(p,E,l)}${e.privileges&&R?`

${We(R.replace(/(^\{|,)=X\/\w+/g,"$1"),"FUNCTION",E,l)}`:""}`.trimEnd()+`
`,drop:`DROP ${p} ${E};`})}const i=yield*this.rows(`SELECT 'the extension ' || extname FROM pg_extension WHERE extname <> 'plpgsql' UNION ALL SELECT 'the aggregate ' || p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE ${ee} AND p.prokind = 'a' UNION ALL SELECT 'the operator ' || o.oprname FROM pg_operator o JOIN pg_namespace n ON n.oid = o.oprnamespace WHERE ${ee} UNION ALL SELECT 'the event trigger ' || evtname FROM pg_event_trigger`);return this.unknown.push(...i.map(([r])=>r)),t}*relations(){const t=(yield*this.rows(`SELECT c.oid::text, n.nspname, c.relname, c.relkind::text, quote_ident(pg_get_userbyid(c.relowner)), quote_ident(n.nspname) || '.' || quote_ident(c.relname),
      EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'i' AND c.relkind = 'S')::text, obj_description(c.oid, 'pg_class'), (c.relpersistence = 'u')::text
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${ee} AND c.relkind IN ('r', 'p', 'S', 'v', 'm', 'f') AND c.relpersistence <> 't' AND ${Ge("pg_class","c.oid")} ORDER BY n.nspname, c.relname`)).map(([r,s,E,l,c,T,R,p,m])=>({oid:r,schema:s,name:E,kind:l,owner:c,full:T,identity:R==="true",comment:p,unlogged:m==="true"}));this.unknown.push(...t.filter(r=>r.kind==="f").map(r=>`the foreign table ${r.name}`));const a=new Map;for(const[r,s]of yield*this.rows("SELECT DISTINCT r.ev_class::text, d.refobjid::text FROM pg_rewrite r JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid AND d.refclassid = 'pg_class'::regclass WHERE d.refobjid <> r.ev_class UNION SELECT inhrelid::text, inhparent::text FROM pg_inherits UNION SELECT a.adrelid::text, d.refobjid::text FROM pg_attrdef a JOIN pg_depend d ON d.classid = 'pg_attrdef'::regclass AND d.objid = a.oid AND d.refclassid = 'pg_class'::regclass WHERE d.refobjid <> a.adrelid"))a.set(r,[...a.get(r)??[],s]);const o=[],i=(r,s=[])=>{if(!(o.includes(r)||s.includes(r.oid))){for(const E of a.get(r.oid)??[]){const l=t.find(c=>c.oid===E);l&&i(l,[...s,r.oid])}o.push(r)}};return t.forEach(r=>i(r)),o.filter(r=>r.kind!=="f")}*relation(e,t){const{o:a}=this,o={name:e.name,schema:e.schema,owner:e.owner},[[i]]=yield*this.rows(`SELECT relacl::text FROM pg_class WHERE oid = ${e.oid}`),r=a.privileges&&i?We(i,e.kind==="S"?"SEQUENCE":"TABLE",e.full,e.owner):"",s=r?[{...o,name:`${e.kind==="S"?"SEQUENCE":"TABLE"} ${e.name}`,type:"ACL",sql:r}]:[],E=A=>e.comment===null?[]:[{...o,name:`${A} ${e.name}`,type:"COMMENT",sql:`COMMENT ON ${A} ${e.full} IS ${Le(e.comment)};
`}];if(e.kind==="S"){const A=yield*this.rows(`SELECT seqstart, seqincrement, CASE WHEN seqincrement > 0 AND seqmin = 1 THEN 'NO MINVALUE' ELSE 'MINVALUE ' || seqmin END, CASE WHEN seqmax IN (32767, 2147483647, 9223372036854775807) THEN 'NO MAXVALUE' ELSE 'MAXVALUE ' || seqmax END, seqcache, seqcycle::text, format_type(seqtypid, NULL) FROM pg_sequence WHERE seqrelid = ${e.oid}`),[d,u,O,L,S,w,P]=A[0],y=`    START WITH ${d}
    INCREMENT BY ${u}
    ${O}
    ${L}
    CACHE ${S}${w==="true"?`
    CYCLE`:""}`,[v]=yield*this.rows(`SELECT t.oid::text, quote_ident(n.nspname) || '.' || quote_ident(t.relname), quote_ident(a.attname), a.attidentity::text FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid JOIN pg_namespace n ON n.oid = t.relnamespace JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid WHERE d.classid = 'pg_class'::regclass AND d.objid = ${e.oid} AND d.deptype IN ('a', 'i')`);return e.identity?!v||!t.some($=>$.oid===v[0])?[]:[{...o,type:"SEQUENCE",sql:`ALTER TABLE ${v[1]} ALTER COLUMN ${v[2]} ADD GENERATED ${v[3]==="a"?"ALWAYS":"BY DEFAULT"} AS IDENTITY (
    SEQUENCE NAME ${e.full}
${y}
);
`},...s]:[{...o,type:"SEQUENCE",sql:`CREATE SEQUENCE ${e.full}
${P==="bigint"?"":`    AS ${P}
`}${y};
${this.owned("SEQUENCE",e.full,e.owner)}`.trimEnd()+`
`,drop:`DROP SEQUENCE ${e.full};`},...s]}if(e.kind==="v"||e.kind==="m"){const A=e.kind==="v"?"VIEW":"MATERIALIZED VIEW",[[d,u]]=yield*this.rows(`SELECT pg_get_viewdef(${e.oid}), EXISTS (SELECT 1 FROM pg_rewrite r JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid AND d.refclassid = 'pg_constraint'::regclass WHERE r.ev_class = ${e.oid})::text`);if(u==="true"&&e.kind==="v"){this.late.push({...o,name:`${e.name} _RETURN`,type:"RULE",sql:`CREATE OR REPLACE VIEW ${e.full} AS
${d}
`});const O=yield*this.rows(`SELECT quote_ident(attname), format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = ${e.oid} AND attnum > 0 ORDER BY attnum`),L=`CREATE VIEW ${e.full} AS
SELECT
${O.map(([S,w])=>`    NULL::${w} AS ${S}`).join(`,
`)};
`;return[{...o,type:A,sql:`${L}${this.owned(A,e.full,e.owner)}`.trimEnd()+`
`,drop:`DROP ${A} ${e.full};`},...E(A),...s]}return[{...o,type:A,sql:`CREATE ${A} ${e.full} AS
${d.replace(/;$/,"")}${e.kind==="m"?`
  WITH NO DATA`:""};
${this.owned(A,e.full,e.owner)}`.trimEnd()+`
`,drop:`DROP ${A} ${e.full};`},...E(A),...s]}const l=yield*this.rows(`SELECT quote_ident(a.attname), format_type(a.atttypid, a.atttypmod), pg_get_expr(d.adbin, d.adrelid), a.attnotnull::text, a.attgenerated::text, a.attislocal::text, col_description(a.attrelid, a.attnum),
      (SELECT quote_ident(cn.nspname) || '.' || quote_ident(co.collname) FROM pg_collation co JOIN pg_namespace cn ON cn.oid = co.collnamespace JOIN pg_type t ON t.oid = a.atttypid WHERE co.oid = a.attcollation AND a.attcollation <> t.typcollation)
      FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = ${e.oid} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`),c=yield*this.rows(`SELECT quote_ident(conname), pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = ${e.oid} AND contype = 'c' AND conislocal ORDER BY conname`),[[T,R,p]]=yield*this.rows(`SELECT (SELECT string_agg(quote_ident(pn.nspname) || '.' || quote_ident(p.relname), ', ' ORDER BY i.inhseqno) FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhparent JOIN pg_namespace pn ON pn.oid = p.relnamespace WHERE i.inhrelid = c.oid), pg_get_expr(c.relpartbound, c.oid), CASE WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid) END FROM pg_class c WHERE c.oid = ${e.oid}`),m=[...l.filter(([,,,,,A])=>A==="true"||R).map(([A,d,u,O,L,,,S])=>`${A} ${d}${S?` COLLATE ${S}`:""}${u===null?"":L==="s"?` GENERATED ALWAYS AS ${u} STORED`:L==="v"?` GENERATED ALWAYS AS ${u}`:` DEFAULT ${u}`}${O==="true"?" NOT NULL":""}`),...c.map(([A,d])=>`CONSTRAINT ${A} ${d}`)],N=`CREATE ${e.unlogged?"UNLOGGED ":""}TABLE ${e.full} (${m.length>0?`
    ${m.join(`,
    `)}
`:`
`})${T&&!R?`
INHERITS (${T})`:""}${p?`
PARTITION BY ${p}`:""};
${this.owned("TABLE",e.full,e.owner)}`.trimEnd()+`
`,_=l.filter(([,,,,,,A])=>A!==null).map(([A,,,,,,d])=>({...o,name:`COLUMN ${e.name}.${A}`,type:"COMMENT",sql:`COMMENT ON COLUMN ${e.full}.${A} IS ${Le(d)};
`})),I=R?[{...o,type:"TABLE ATTACH",sql:`ALTER TABLE ONLY ${T} ATTACH PARTITION ${e.full} ${R};
`}]:[];return[{...o,type:"TABLE",sql:N,drop:`DROP TABLE ${e.full};`},...E("TABLE"),..._,...I,...s]}*data(e){let t="";const a=r=>({name:r.name,schema:r.schema,owner:this.o.owner?r.owner:"-"}),o=[...e].sort((r,s)=>`${r.schema}\0${r.name}`<`${s.schema}\0${s.name}`?-1:1),i=o.filter(r=>r.kind==="r");if(this.o.dataOnly){const r=yield*this.rows("SELECT conrelid::text, confrelid::text FROM pg_constraint WHERE contype = 'f' AND conrelid <> confrelid"),s=(l,c=0)=>c>i.length?c:Math.max(0,...r.filter(([T])=>T===l).map(([,T])=>s(T,c+1)+1)),E=new Map(i.map(l=>[l.oid,s(l.oid)]));i.sort((l,c)=>E.get(l.oid)-E.get(c.oid))}for(const r of i){const s=yield*this.rows(`SELECT quote_ident(attname), format_type(CASE WHEN t.typbasetype = 0 THEN t.oid ELSE t.typbasetype END, NULL), attidentity::text, attgenerated::text FROM pg_attribute JOIN pg_type t ON t.oid = atttypid WHERE attrelid = ${r.oid} AND attnum > 0 AND NOT attisdropped ORDER BY attnum`),E=s.filter(([,,,R])=>R==="").map(([R])=>R).join(", ");if(t+=ge({...a(r),type:"TABLE DATA"},!0),!this.o.inserts){const R=`COPY ${r.full}${E?` (${E})`:""} TO STDOUT`,[p]=(yield*V(this.session.query(R))).results;if(p.error)throw new Se(p.error);t+=`${R.replace("TO STDOUT","FROM stdin")};
${p.copied??""}\\.


`;continue}const l=E?yield*this.rows(`SELECT ${s.map(([R])=>R).join(", ")} FROM ONLY ${r.full}`):[],c=s.some(([,,R])=>R==="a")?" OVERRIDING SYSTEM VALUE":"",T=(R,p)=>s[p][3]!==""?"DEFAULT":R===null?"NULL":/^(?:smallint|integer|bigint|oid|real|double precision|numeric)$/.test(s[p][1])&&/^[-\d.eE+]+$/.test(R)?R:s[p][1]==="boolean"?R==="t"?"true":"false":Le(R);t+=l.map(R=>`INSERT INTO ${r.full}${this.o.columnInserts?` (${s.map(([p])=>p).join(", ")})`:""}${c} VALUES (${R.map(T).join(", ")});
`).join("")+`

`}for(const r of o.filter(s=>s.kind==="S")){const[[s,E]]=yield*this.rows(`SELECT last_value, is_called::text FROM ${r.full}`);t+=`${ge({...a(r),type:"SEQUENCE SET"})}SELECT pg_catalog.setval(${Le(r.full)}, ${s}, ${E});


`}return t}*after(e){const t=e.filter(c=>"rpm".includes(c.kind));if(t.length===0)return this.late;const a=t.map(c=>c.oid).join(", "),o=c=>t.find(T=>T.oid===c),i=[],r=(c,T,R,p,m)=>i.push({name:T,type:R,schema:o(c).schema,owner:o(c).owner,sql:`${p}
`,drop:m});for(const[c,T,R,p]of yield*this.rows(`SELECT t.oid::text, quote_ident(a.attname), quote_ident(n.nspname) || '.' || quote_ident(s.relname), s.relname FROM pg_depend d JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S' JOIN pg_namespace n ON n.oid = s.relnamespace JOIN pg_class t ON t.oid = d.refobjid JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid WHERE d.classid = 'pg_class'::regclass AND d.deptype = 'a' AND t.oid IN (${a}) ORDER BY 4`))r(c,p,"SEQUENCE OWNED BY",`ALTER SEQUENCE ${R} OWNED BY ${o(c).full}.${T};`);const s=c=>T=>{const[R,p,m,N]=T;r(R,`${o(R).name} ${p}`,c,`ALTER TABLE${N==="true"?" ONLY":""} ${o(R).full}
    ADD CONSTRAINT ${ce(p)} ${m};`,`ALTER TABLE${N==="true"?" ONLY":""} ${o(R).full} DROP CONSTRAINT ${ce(p)};`)},E=(c,T)=>`SELECT c.conrelid::text, c.conname, pg_get_constraintdef(c.oid), 'true' FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.conrelid IN (${a}) AND c.contype IN (${c}) AND c.conparentid = 0 ORDER BY ${T}`;(yield*this.rows(E("'p', 'u', 'x'","t.relname, c.conname"))).forEach(s("CONSTRAINT"));for(const[c,T,R]of yield*this.rows(`SELECT i.indrelid::text, c.relname, pg_get_indexdef(c.oid) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid IN (${a}) AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = c.oid AND k.contype IN ('p', 'u', 'x')) AND NOT c.relispartition ORDER BY c.relname`))r(c,T,"INDEX",`${R};`,`DROP INDEX ${ce(o(c).schema)}.${ce(T)};`);i.push(...this.late);for(const[c,T,R]of yield*this.rows(`SELECT tgrelid::text, tgname, pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (${a}) ORDER BY tgname`))r(c,`${o(c).name} ${T}`,"TRIGGER",`${R};`,`DROP TRIGGER ${ce(T)} ON ${o(c).full};`);(yield*this.rows(E("'f'","t.relname, c.conname"))).forEach(s("FK CONSTRAINT"));for(const c of t.filter(T=>T.kind==="m"))this.o.schemaOnly||i.push({name:c.name,type:"MATERIALIZED VIEW DATA",schema:c.schema,owner:c.owner,sql:`REFRESH MATERIALIZED VIEW ${c.full};
`});const l=yield*this.rows(`SELECT 'the row security of ' || relname FROM pg_class WHERE relrowsecurity AND oid IN (${a}) UNION ALL SELECT 'the rule ' || rulename FROM pg_rewrite WHERE rulename <> '_RETURN' AND ev_class IN (${a})`);return this.unknown.push(...l.map(([c])=>c)),i}}const ce=n=>/^[a-z_][a-z0-9_]*$/.test(n)?n:be(n),Do=n=>({name:"pg_dump",description:"Write a database as the SQL that makes it again",ownHelp:!0,execute:()=>[],*run(e,t,a){const o=ze("pg_dump",e,_o,No,t,a);if(!o)return;const i=p=>(H(a,`pg_dump: error: ${p}`),1);if(o.operands.length>1)return i(`too many command-line arguments (first is "${o.operands[1]}")
pg_dump: hint: Try "pg_dump --help" for more information.`);const r=o.get("F","format")??"p";if(!["p","plain"].includes(r))return i(/^(?:c|custom|d|directory|t|tar)$/.test(r)?`the format "${r}" is not in this playground, only plain text`:`invalid output format "${r}" specified`);const[s,E]=[o.has("s","schema-only"),o.has("a","data-only")];if(s&&E)return i("options -s/--schema-only and -a/--data-only cannot be used together");if(E&&o.has("c","clean"))return i("options -c/--clean and -a/--data-only cannot be used together");if(o.has("if-exists")&&!o.has("c","clean"))return i("option --if-exists requires option -c/--clean");const[l,c,T]=[o.all("t","table"),o.all("n","schema"),o.all("T","exclude-table")].map(p=>p.map(Lo)),R=yield*Qn("pg_dump",t,n,o,o.get("d","dbname")??o.operands[0],a);if(!R)return 1;try{let p=!1;const m=o.has("column-inserts","attribute-inserts"),N=new Co(R,{schemaOnly:s,dataOnly:E,columnInserts:m,owner:!o.has("O","no-owner"),privileges:!o.has("x","no-privileges","no-acl"),clean:o.has("c","clean"),ifExists:o.has("if-exists"),create:o.has("C","create"),inserts:m||o.has("inserts"),partial:l.length>0||c.length>0,wanted:(d,u)=>{const O=(l.length===0||l.some(L=>L(d,u)))&&(c.length===0||c.some(L=>L("",d)));return p||(p=O),O&&!T.some(L=>L(d,u))}}),_=yield*N.write();if(!p&&(l.length>0||c.length>0))return i(`no matching ${l.length>0?"tables":"schemas"} were found`);const I=o.get("f","file"),A=I===void 0?null:t.openForWrite(I,!1);return A?i(`could not open output file "${I}": ${A}`):(I===void 0?a.write([x(_)]):t.append(t.resolvePath(I),_),N.unknown.length>0&&a.write([he(`This pg_dump leaves out what it cannot write yet: ${N.unknown.join(", ")}.`)]),0)}catch(p){if(p instanceof Se)return i(`query failed: ${Ue(p.report)}`);if(p instanceof ke)return i("server closed the connection unexpectedly");throw p}finally{R.close()}}}),Uo="ABORT ALTER ANALYZE BEGIN CALL CHECKPOINT CLOSE CLUSTER COMMENT COMMIT COPY CREATE DEALLOCATE DECLARE DELETE DISCARD DO DROP END EXECUTE EXPLAIN FETCH GRANT INSERT LISTEN LOCK MERGE MOVE NOTIFY PREPARE REASSIGN REFRESH REINDEX RELEASE RESET REVOKE ROLLBACK SAVEPOINT SELECT SET SHOW START TABLE TRUNCATE UNLISTEN UPDATE VACUUM VALUES WITH".split(" "),In="ALL AND ANY AS ASC BETWEEN BY CASCADE CASE CAST CHECK COALESCE COLUMN CONFLICT CONSTRAINT CROSS CURRENT_DATE DEFAULT DESC DISTINCT ELSE END EXCEPT EXISTS EXTRACT FALSE FILTER FIRST FOREIGN FROM FULL GENERATED GROUP HAVING ILIKE IN INNER INTERSECT INTERVAL INTO IS JOIN KEY LAST LEFT LIKE LIMIT NATURAL NOT NULL NULLS OFFSET ON OR ORDER OUTER OVER PARTITION PRIMARY REFERENCES RETURNING RIGHT ROWS SELECT SET THEN TRUE UNION UNIQUE USING VALUES WHEN WHERE WITH WITHIN avg( count( max( min( sum( now( lower( upper( length( round( row_number( rank( lag( lead(".split(" "),_n="DATABASE DOMAIN EXTENSION FUNCTION INDEX MATERIALIZED OR POLICY PROCEDURE PUBLICATION ROLE RULE SCHEMA SEQUENCE STATISTICS TABLE TEMP TRIGGER TYPE UNIQUE UNLOGGED USER VIEW".split(" "),Zn="bigint boolean bytea character varchar( date double integer interval json jsonb numeric( real serial smallint text time timestamp timestamptz uuid".split(" "),bo=[[/^begin$|^start transaction$/,["ISOLATION LEVEL","READ ONLY","READ WRITE"]],[/^explain$/,["ANALYZE","VERBOSE","SELECT","INSERT INTO","UPDATE","DELETE FROM","("]],[/^explain analyze$/,["SELECT","INSERT INTO","UPDATE","DELETE FROM"]],[/^create$/,_n],[/^create or replace$/,["FUNCTION","PROCEDURE","VIEW","TRIGGER","RULE"]],[/^create unique$/,["INDEX"]],[/^create materialized$|^drop materialized$|^refresh materialized$/,["VIEW"]],[/^refresh$/,["MATERIALIZED VIEW"]],[/^(?:alter|drop)$/,_n.filter(n=>!["OR","UNIQUE","UNLOGGED","TEMP"].includes(n))],[/^insert$/,["INTO"]],[/^delete$/,["FROM"]],[/^insert into \S+(?: \(.*\))?$/,["VALUES","SELECT","(","DEFAULT VALUES"]],[/^update \S+$/,["SET"]],[/^alter table \S+$/,["ADD","ALTER COLUMN","DROP COLUMN","DROP CONSTRAINT","RENAME","OWNER TO","SET SCHEMA","ENABLE","DISABLE"]],[/^alter table \S+ add$/,["COLUMN","CONSTRAINT","PRIMARY KEY","FOREIGN KEY","UNIQUE","CHECK ("]],[/^alter table \S+ rename$/,["TO","COLUMN","CONSTRAINT"]],[/^alter table \S+ alter (?:column )?\S+$/,["TYPE","SET","DROP"]],[/^alter table \S+ alter (?:column )?\S+ set$/,["DEFAULT","NOT NULL"]],[/^alter table \S+ alter (?:column )?\S+ drop$/,["DEFAULT","NOT NULL"]],[/^alter table \S+ (?:add column \S+|alter (?:column )?\S+ type)$/,Zn],[/^create (?:unique )?index(?: \S+)?$/,["ON"]],[/^(?:grant|revoke)$/,["SELECT","INSERT","UPDATE","DELETE","ALL","USAGE"]],[/^grant .* on \S+$/,["TO"]],[/^revoke .* on \S+$/,["FROM"]],[/^copy \S+$/,["FROM","TO"]],[/^copy \S+ (?:from|to)$/,["STDIN","STDOUT"]],[/^rollback$/,["TO SAVEPOINT","AND CHAIN"]],[/\b(?:order|group|partition)$/,["BY"]],[/\b(?:left|right|full|inner|cross)$/,["JOIN","OUTER JOIN"]],[/\bis$/,["NULL","NOT NULL","TRUE","FALSE"]],[/\bnulls$/,["FIRST","LAST"]],[/\bon conflict$|\bon conflict \(.*\)$/,["DO NOTHING","DO UPDATE SET"]]],te="rvmpf",Ln={dt:"rp",di:"i",dv:"v",dm:"m",ds:"S",dE:"f"},de=n=>/^[a-z_][a-z0-9_$]*$/.test(n)?n:be(n),ae=(n,e,t)=>{const{relations:a,names:o}=n.catalog,i=a.filter(s=>t.includes(s.kind)&&!(s.schema==="pg_catalog"&&!e.startsWith("pg_"))),[r]=e.split(".");return e.includes(".")?i.filter(s=>s.schema===r).map(s=>`${r}.${de(s.name)}`):[...i.filter(s=>s.visible).map(s=>de(s.name)),...o.schema.filter(s=>s!=="public"&&!s.startsWith("pg_")&&s!=="information_schema").map(s=>`${de(s)}.`)]},yo=(n,e)=>{const t=[];for(const[,a,o]of e.matchAll(/\b(?:from|join|update|into|table|only|on|,)\s+([\w."]+)(?:\s+(?:as\s+)?(?!(?:on|where|set|join|left|right|inner|cross|full|natural|using|group|order|limit|values|select|as|add|alter|drop|rename)\b)(\w+))?/gi)){const i=a.split(".").pop().replace(/"/g,""),r=n.catalog.relations.find(s=>s.name===i&&te.includes(s.kind)&&(s.visible||a.includes(".")));r&&t.push({as:o??r.name,relation:r})}return t},Po=(n,e,t,a)=>{const o=t===""?a.match(/^\s*\\([^\s\\]*)(?:\s+(.*))?$/):a.match(/\\([^\s\\]*)(?:\s+([^\\]*))?$/);if(o)return wo(n,e,o[1],o[2]);const i=`${t} ${a}`,r=a.match(/[\w$."*]*$/)[0],s=i.slice(0,i.length-r.length).split(";").pop().trim(),E=s.toLowerCase().replace(/\s+/g," ").replace(/\s*\(/g," (").trim(),l=E.split(" ").pop()??"",c=r.toLowerCase(),T=d=>{const u=n.variables.get("COMP_KEYWORD_CASE"),O=u==="lower"||u!=="upper"&&(r?/^[a-z]/.test(r):u==="preserve-lower");return d.map(L=>O?L.toLowerCase():/^[a-z]/.test(L)?L:L.toUpperCase())},R=d=>{const u=[...new Set(d)].filter(O=>O.toLowerCase().startsWith(c)).sort();return{word:r,options:u,suffix:u.length===1&&/[.(]$/.test(u[0])?"":" "}};if(!s)return R(T(Uo));const p=yo(n,i);if(r.includes(".")){const[d]=r.split("."),u=p.find(O=>O.as===d);if(u)return R(u.relation.columns.map(O=>`${d}.${de(O)}`))}const{names:m}=n.catalog;if(/^(?:drop|alter|reindex) (?:table|index|view|materialized view|sequence)(?: if exists)?$/.test(E))return R(ae(n,r,{table:"rp",index:"i",view:E.includes("materialized")?"m":"v",sequence:"S"}[l==="exists"?E.split(" ").at(-3):l]??te));if(/^(?:drop|alter) database(?: if exists)?$/.test(E))return R(m.database);if(/^(?:drop|alter) (?:role|user)(?: if exists)?$|^set (?:role|session authorization)$|\bowner to$|^(?:grant|revoke) .* on .* (?:to|from)$/.test(E))return R(m.role);if(/^(?:drop|alter) schema(?: if exists)?$/.test(E))return R(m.schema);if(/^(?:drop|alter) (?:function|procedure)(?: if exists)?$|^call$/.test(E))return R(m.function);const N=bo.find(([d])=>d.test(E));if(N)return R(T(N[1]));if(/^(?:insert into|delete from|update|truncate(?: table)?|vacuum(?: .*)?|analyze|table|copy|lock(?: table)?|refresh materialized view|comment on table|create (?:unique )?index .*\bon)$/.test(E)||["from","join","references","only"].includes(l)||/\bfrom .*,$/.test(E)&&!/\b(?:where|by|on)\b/.test(E))return R(ae(n,r,/^(?:insert|delete|update|truncate)/.test(E)?"rpvf":te));if(/^(?:grant|revoke) .* on(?: table)?$/.test(E))return R(ae(n,r,`${te}S`));const _=p.flatMap(d=>d.relation.columns.map(de)),I=p.length>1?p.map(d=>`${d.as}.`):[];if((/(?:^|[\s(])(?:where|and|or|by|select|set|on|using|having|distinct|column|returning|not|when|then|else|between|\S*[,(=<>+*/-])$/.test(E)||/^alter table \S+ (?:drop|alter|rename)(?: column)?$/.test(E))&&_.length>0){const d=R([..._,...I]);return d.options.length>0||!r?d:R(T(In))}return R(r?[..._,...I,...T(In),.../^create table/.test(E)||/::$/.test(a.slice(0,-r.length||void 0))?Zn:[]]:[])},wo=(n,e,t,a)=>{if(a===void 0)return{word:`\\${t}`,options:Ro.filter(c=>c.startsWith(t)).map(c=>`\\${c}`)};const o=a.split(/\s+/),i=o.pop(),{catalog:r,variables:s}=n,E=c=>({word:i,options:[...new Set(c)].filter(T=>T.toLowerCase().startsWith(i.toLowerCase())).sort()}),l=t.replace(/[S+x]+$/,"");if(["h","help"].includes(t)){const c=a.toUpperCase(),T=c.length-i.length;return{word:i,options:[...new Set(ne.filter(R=>R.startsWith(c)).map(R=>R.slice(T).split(" ")[0]))].map(R=>/^[a-z]/.test(i)?R.toLowerCase():R)}}if(l==="copy"){if(o.length===0)return E(ae(n,i,te));if(o.length===1)return E(/^[a-z]?/.test(i)?["from","to"]:["FROM","TO"])}if(["copy","i","ir","include","o","out","e","edit","w","write","g","gx","cd","s"].includes(t))return pt(e,`${t==="cd"?"cd":"cat"} ${i}`,{});if(["c","connect"].includes(t))return E(o.length===0?r.names.database:o.length===1?r.names.role:[]);if(["l","list"].includes(l))return E(r.names.database);if(["du","dg","drg","password"].includes(l))return E(r.names.role);if(l==="dn")return E(r.names.schema);if(["df","sf","ef"].includes(l))return E(r.names.function);if(["sv","ev"].includes(l))return E(ae(n,i,"v"));if(["d","dp","z"].includes(l)||Ln[l])return E(ae(n,i,Ln[l]??`${te}iS`));if(t==="pset"){const c={format:fe,border:["0","1","2"],expanded:["on","off","auto"],linestyle:["ascii","old-ascii","unicode"],pager:["on","off","always"],footer:["on","off"],tuples_only:["on","off"]};return E(o.length===0?$n:c[o[0]]??[])}return t==="x"?E(["on","off","auto"]):["t","timing"].includes(t)?E(["on","off"]):["set","unset"].includes(t)&&o.length===0?E(s.names()):["echo","qecho","warn","if","elif"].includes(t)&&i.startsWith(":")?E(s.names().map(c=>`:${c}`)):{word:i,options:[]}},Mo=".psql_history",gn="";class Fo{constructor(e,t,a){f(this,"farewell","\\q");f(this,"language","sql");f(this,"commandHistory");f(this,"size");f(this,"screen",new Ot);f(this,"psql");f(this,"feed");f(this,"typed",[]);var i;this.shell=t,this.psql=e;const o=new mt(t,this.screen);Object.assign(e.io,{...a,in:null,out:this.screen,err:this.screen.stderr,interpreter:o,write:r=>r.forEach(s=>this.screen.write(s))}),this.feed=new Ne(function*(){return(yield{ask:{prompt:""}})??null},void 0,!0),this.commandHistory=(((i=t.vfs.getItem(this.historyPath))==null?void 0:i.content)??"").split(`
`).filter(Boolean).map(r=>r.replaceAll(gn,`
`)),e.history=this.commandHistory}get historyPath(){return`${this.shell.user.home}/${Mo}`}execute(e){const{psql:t,feed:a}=this;this.typed.push(e);const o=this.typed.join(`
`),i=t.line(e,a),r=p=>{const m=a.buffer.text!==""&&p!=="stopped";return m||(this.remember(o),this.typed=[]),{lines:this.screen.flush(),next:null,done:!0,more:m||void 0,source:o,code:p==="ok"||p==="quit"?0:1,exit:p==="quit"||void 0}},s=p=>{let m;try{m=p()}catch(_){if(!(_ instanceof Be))throw _;return a.reset(),r("stopped")}if(m.done)return r(m.value);const N=m.value;return{lines:this.screen.flush(),next:_t(N)??null,ask:"ask"in N?N.ask:void 0,frame:"frame"in N?N.frame:void 0,until:"until"in N?N.until:void 0}},{done:E,next:l,...c}=s(()=>i.next());if(E)return c;const T=()=>s(()=>i.throw(new Be));return{...c,stream:{delay:l,tick:p=>s(()=>i.next(p)),interrupt:()=>T().lines,signal:T}}}remember(e){var s;const t=this.psql.variables.get("HISTCONTROL")??"none";if(!e.trim()||/space|both/.test(t)&&e.startsWith(" ")||/dups|both/.test(t)&&this.commandHistory.at(-1)===e)return;this.commandHistory.push(e);const{vfs:a,user:o}=this.shell,i=`${e.replaceAll(`
`,gn)}
`,r=((s=a.getItem(this.historyPath))==null?void 0:s.content)??"";a.writeFile(this.historyPath,It(r,i).split(`
`).slice(-501).join(`
`)),!r&&(a.chown(this.historyPath,o.name,o.groups[0]),a.chmod(this.historyPath,"-rw-------"))}prompt(){return this.psql.prompt(this.feed)}welcome(){return""}getStatus(){const{session:e}=this.psql;return e?`${e.user}@${e.database}`:"not connected"}cancel(){this.typed=[],this.feed.reset(),this.feed.ifs=[]}complete(e){return Po(this.psql,this.shell,this.feed.buffer.text,e)}}const vo={bool:"abeEqsSAHtxz0lX1",value:"cdfvoFPRT",long:["list","no-psqlrc","single-transaction","echo-all","echo-errors","echo-queries","echo-hidden","quiet","single-step","single-line","no-align","csv","html","tuples-only","expanded","field-separator-zero","record-separator-zero"],longValue:["command","dbname","file","set","variable","output","field-separator","pset","record-separator","table-attr"]},$o={a:["ECHO","all"],b:["ECHO","errors"],e:["ECHO","queries"],E:["ECHO_HIDDEN","on"],q:["QUIET","on"],s:["SINGLESTEP","on"],S:["SINGLELINE","on"]},Ho={A:["format","unaligned"],csv:["format","csv"],H:["format","html"],t:["tuples_only","on"],x:["expanded","on"],z:["fieldsep_zero","on"],0:["recordsep_zero","on"],F:["fieldsep"],R:["recordsep"],T:["tableattr"]},xo={"echo-all":"a","echo-errors":"b","echo-queries":"e","echo-hidden":"E",quiet:"q","single-step":"s","single-line":"S","no-align":"A",html:"H","tuples-only":"t",expanded:"x","field-separator-zero":"z","record-separator-zero":"0","field-separator":"F","record-separator":"R","table-attr":"T",command:"c",file:"f",set:"v",variable:"v",pset:"P",output:"o",dbname:"d",list:"l","no-psqlrc":"X","single-transaction":"1"},Go=n=>({name:"psql",description:"Talk to PostgreSQL: SQL, and commands that start with \\",ownHelp:!0,execute:()=>[],*run(e,t,a){var I,A;const o=(I=e.find(d=>/^--help=/.test(d)))==null?void 0:I.slice(7),i=ze("psql",o?[]:e,vo,un,t,a);if(!i)return;const r=new aa(t,{...a},n);if(o)return void r.say(o==="variables"?qn():o==="commands"?Vn(r):un);const s=i.given.map(([d,u])=>[xo[d]??d,u]),E=d=>s.some(([u])=>u===d),l=[...i.operands],c=i.get("d","dbname")??l.shift(),T=i.get("U","username")??l.shift();for(const d of l)r.stderr(`psql: warning: extra command-line argument "${d}" ignored
`);const R=jn(t,i,c);if("problem"in R)return H(a,`psql: error: ${R.problem}`),2;if(!(yield*Kn("psql",n,a)))return 2;const p=T??R.user,m=yield*r.connect(p,E("l")?"postgres":R.database??p);if(m)return H(a,`psql: error: ${m}`),2;const{cwd:N,envVars:_}=t;t.envVars={..._};try{return yield*Wo(r,t,a,s)}finally{Object.assign(t,{cwd:N,envVars:_}),(A=r.session)==null||A.close()}}});function*Wo(n,e,t,a){var l;const o=c=>a.some(([T])=>T===c),i=n.variables.get("QUIET");n.variables.set("QUIET","on");for(const[c,T]of a){const R=c==="P"?String(T).split(/=(.*)/s).slice(0,2):Ho[c];if(R&&!n.setPrint(R[0],R[1]??(T===!0?void 0:T)))return 1;const p=c==="v"?String(T).split(/=(.*)/s).slice(0,2):$o[c],m=p&&(c==="v"&&p[1]===void 0?n.variables.unset(p[0]):n.variables.set(p[0],p[1]??""));if(m)return H(t,`psql: error: ${m}`),1}o("q")||n.variables.set("QUIET",i);const r=(l=a.filter(([c])=>c==="o").pop())==null?void 0:l[1];if(typeof r=="string"&&!(yield*n.redirect(r)))return 1;if(o("l"))return yield*n.line("\\l",new Ne(Jn)),0;const s=`${e.user.home}/.psqlrc`;!o("X")&&e.pathExists(s)&&(yield*n.include(s));const E=a.filter(([c])=>c==="c"||c==="f");if(E.length>0)return yield*Bo(n,e,t,E,o("1"));if(t.in){const c=Hn(yield*n.run(t.in.rest()));return yield*n.closeTarget(),c}if(!t.interpreter.isLive(t)){const c=new Ne(function*(){return(yield{ask:{prompt:""}})??null});for(let T=yield*c.next();T!==null&&(yield*n.line(T,c))!=="quit";T=yield*c.next());return yield*n.closeTarget(),0}return n.tell(`psql (${De}, server ${n.variables.get("SERVER_VERSION_NAME")})
Type "help" for help.
`),yield{attach:new Fo(n,e,t)},yield*n.closeTarget(),0}function*Jn(){return null}function*Bo(n,e,t,a,o){var r;let i=0;o&&(yield*n.exec("BEGIN"));for(const[s,E]of a){if(s==="f"){const l=E==="-"?{content:((r=t.in)==null?void 0:r.rest())??""}:e.readForRedirect(E);"error"in l?(H(t,`psql: error: ${E}: ${l.error}`),i=1):i=Hn(yield*n.run(l.content,E==="-"?"<stdin>":E))}else/^\s*\\/.test(E)?i=(yield*n.line(E.trimStart(),new Ne(Jn)))==="error"?1:0:i=(yield*n.send(E))?0:1;if(i!==0&&n.variables.is("ON_ERROR_STOP"))break}return o&&(yield*n.exec(i===0||!n.variables.is("ON_ERROR_STOP")?"COMMIT":"ROLLBACK")),yield*n.closeTarget(),i}const Yo=n=>({psql:Go(n),createdb:Oo(n),dropdb:Io(n),pg_dump:Do(n)}),Vo=`PostgreSQL is running on this computer. These programs talk to it:
  psql                      open the database shop: type SQL, \\? for help, \\q to leave
  psql -c 'SELECT 1'        run one thing and end
  psql -f FILE              run a file of SQL
  psql -l                   list the databases
  createdb NAME, dropdb NAME
  pg_dump -s                write a database as SQL

The shell commands work here too (ls, cat, nano, grep, pipes...): \`man NAME\` explains one.`,qo={...Je,execute:(n,e)=>n.length>0?Je.execute(n,e):Nt([Vo])};class ii extends At{constructor(t,a){super(t,{hostname:Ct});f(this,"startWith","psql");f(this,"programs");f(this,"completers",{psql:({words:t})=>/^-(?:c|U|h|p|P|v)$/.test(t[t.length-1]??"")?[]:"files"});this.server=a,this.programs=Yo(a)}programNames(){return["psql","createdb","dropdb","pg_dump",...super.programNames()]}programCode(t){return t==="help"?qo:this.programs&&Object.hasOwn(this.programs,t)?this.programs[t]:super.programCode(t)}welcome(t=!1){return M.bold+"SQL sandbox"+M.reset+M.dim+" — a real PostgreSQL in your browser, with a coffee shop to query."+M.reset+`\r
`+M.dim+"Type "+M.reset+M.brightCyan+"\\d"+M.reset+M.dim+" to see the tables · "+M.reset+M.brightCyan+"\\?"+M.reset+M.dim+" for help · "+M.reset+M.brightCyan+"\\q"+M.reset+M.dim+(t?" leaves psql. ":" leaves psql for the shell. ")+(t?"Leave a long answer with ":"A long answer opens in a pager: leave it with ")+M.reset+M.brightCyan+"q"+M.reset+M.dim+"."+M.reset+`\r
\r
`}}export{ii as SqlSession};
