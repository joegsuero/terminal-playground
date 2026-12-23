/**
 * Passwords of the simulated users. Someone may type one they really use, so
 * nothing about it is saved: /etc/shadow gets characters picked at random.
 * What was typed is only checked while the page is open. After that any
 * password is taken for the right one.
 */
const LETTERS = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const noise = (length: number) => Array.from({ length }, () => LETTERS[Math.floor(Math.random() * 64)]).join("");

/** What stands for a password in /etc/shadow -> the password. Only in memory. */
const typed = new Map<string, string>();

/** What goes in /etc/shadow for a password. It looks like yescrypt, and says nothing. */
export const seal = (password: string): string => {
  const sealed = `$y$j9T$${noise(22)}$${noise(43)}`;
  typed.set(sealed, password);
  return sealed;
};

export const fits = (password: string, sealed: string): boolean => password !== "" && (typed.get(sealed) ?? password) === password;

/** Whether there is a password that works. "!" in front locks it. */
export const isUsable = (sealed: string | undefined): sealed is string => sealed?.startsWith("$") ?? false;
