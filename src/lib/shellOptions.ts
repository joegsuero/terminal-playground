/** The options of `set -o` and `shopt`: their names, and how a shell starts with them. */

/** `set -o` names that have a letter: options are kept by it. */
export const LONG_OPTIONS: Record<string, string> = { allexport: "a", errexit: "e", noglob: "f", nounset: "u", verbose: "v", noclobber: "C", noexec: "n", xtrace: "x", errtrace: "E", functrace: "T", hashall: "h", monitor: "m", braceexpand: "B", histexpand: "H", notify: "b", onecmd: "t", physical: "P", privileged: "p", keyword: "k" };

/** Every name `set -o` lists, in its order. */
export const SET_OPTIONS = "allexport braceexpand emacs errexit errtrace functrace hashall histexpand history ignoreeof interactive-comments keyword monitor noclobber noexec noglob nolog notify nounset onecmd physical pipefail posix privileged verbose vi xtrace".split(" ");
/** Those that are on without anyone asking, in a script and at the prompt. */
export const SET_ALWAYS = ["B", "h", "interactive-comments"];
export const SET_AT_PROMPT = [...SET_ALWAYS, "H", "m", "emacs", "history"];

export const SHOPTS = "autocd assoc_expand_once cdable_vars cdspell checkhash checkjobs checkwinsize cmdhist compat31 compat32 compat40 compat41 compat42 compat43 compat44 complete_fullquote direxpand dirspell dotglob execfail expand_aliases extdebug extglob extquote failglob force_fignore globasciiranges globskipdots globstar gnu_errfmt histappend histreedit histverify hostcomplete huponexit inherit_errexit interactive_comments lastpipe lithist localvar_inherit localvar_unset login_shell mailwarn no_empty_cmd_completion nocaseglob nocasematch noexpand_translation nullglob patsub_replacement progcomp progcomp_alias promptvars restricted_shell shift_verbose sourcepath varredir_close xpg_echo".split(" ");
export const SHOPT_ALWAYS = "checkwinsize cmdhist complete_fullquote extquote force_fignore globasciiranges globskipdots hostcomplete interactive_comments patsub_replacement progcomp promptvars sourcepath".split(" ");
/** An interactive shell of Ubuntu: its ~/.bashrc and the completions turn on some more. */
export const SHOPT_AT_PROMPT = [...SHOPT_ALWAYS, "expand_aliases", "extglob", "histappend"];

/** `errexit        	on` */
export const optionRow = (name: string, on: boolean) => `${name.padEnd(15)}\t${on ? "on" : "off"}`;
