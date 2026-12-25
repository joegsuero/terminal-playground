# A terminal in your own page

Any page can have one of the terminals in it: a guide, a blog post, the
documentation of a tool. It is an `<iframe>`, so there is nothing to install and
it follows the playground as it improves.

```html
<iframe
  src="https://joegsuero.github.io/terminal-playground/embed?env=git&run=git+init"
  title="A Git terminal to try things in"
  width="100%" height="420" loading="lazy" style="border:0"
></iframe>
```

In MDX (Docusaurus, Nextra) write `style={{ border: 0 }}`. If your site has a
`Content-Security-Policy`, let `frame-src` include `https://joegsuero.github.io`.

## What the address can say

| Name | What it does | If it is left out |
|:---|:---|:---|
| `env` | The terminal: `linux`, `docker`, `git`, `kubernetes` or `sql` | `linux` |
| `file` | A file that is there from the start, as `name:content`. Once for each file | The ones of the playground |
| `run` | A command to run when it opens. Once for each command | Only the prompt |
| `theme` | `dark`, `light`, or `auto` to follow the visitor's system | `dark` |

```
/embed?env=linux&file=notes.txt:first%20line%0Asecond%20line&run=cat+notes.txt
```

- **Encode the values** as in any address: a space is `+` or `%20`, a line break
  `%0A`, `+` is `%2B`, `&` is `%26` and `#` is `%23`. In JavaScript,
  `new URLSearchParams([["env", "git"], ["file", "a.txt:hello"]])` does it.
- **Files go in the folder the terminal opens in**, and that folder then has those
  and nothing else. `src/main.js` makes the folder too, a name that ends in `/` is
  an empty folder, and `/etc/hosts` is taken from the root. One that begins
  with `#!` can be run.
- **Long files** may not fit in an address. Put everything after a `#` instead of
  the `?`, and it never leaves the browser: `/embed#env=sql&file=...`.
- In `sql`, `run` is typed in `psql`: `run=SELECT+*+FROM+products+LIMIT+5;`.

A name that does not exist shows a message in place of the terminal, so you see
it while you write.

## What your visitors get

- **A new computer each time.** Nothing is saved, two terminals on a page do not
  see each other, and what someone has in the playground itself is not touched.
- **Their keyboard stays with your page** until they click the terminal, or reach
  it with <kbd>Tab</kbd> and press <kbd>Enter</kbd>. <kbd>Shift</kbd>
  <kbd>Tab</kbd> takes them out again.
- **No tracking.** The embedded page counts no visits and has no cookies.
- **One pane.** Lessons, achievements and the panes of <kbd>Ctrl</kbd>
  <kbd>B</kbd> stay in the playground.

What a terminal downloads the first time, compressed:

| `linux` | `git` | `docker` | `kubernetes` | `sql` |
|:---|:---|:---|:---|:---|
| 0.4 MB | 0.5 MB | 0.6 MB | 0.7 MB | 6 MB, a real PostgreSQL |

With `loading="lazy"` nothing is downloaded until the visitor scrolls near it.

## Is it safe?

The commands run in a simulator, inside the iframe: they reach neither your page,
nor the visitor's computer, nor the network. The address can come from anyone, so
its values are only ever text for that simulator. Links that a command
prints cannot be opened, and a loop that never ends is stopped.
