Keeps line breaks inside Markdown table cells of agent replies from splitting the table row. This is a temporary workaround for [getpaseo/paseo#8782](https://github.com/getpaseo/paseo/issues/8782) and should be removed once a Paseo release fixes that issue.

Paseo rewrites every `<br>` to a Markdown hard break, a newline, before it parses a message. Inside a table row the newline ends the row, so the text after the `<br>` is shown as a new row in the first column and the other columns of the original row shift or go empty. Agents often write `<br>` in table cells, because Markdown has no other way to break a line inside a cell.

The plugin looks at each agent reply, including while it streams. If a table row in the reply contains `<br>`, `<br/>` or `<br />`, the plugin replaces those tags in the table rows with U+2028 (line separator) and renders the reply with Paseo's own Markdown component. Markdown does not treat U+2028 as a line ending, so the row stays whole, and the web and desktop apps draw it as a line break inside the cell. Replies without such a table are left to Paseo unchanged. `<br>` in code spans, fenced code blocks, escaped as `\<br>`, and outside tables is not touched.

Requires Paseo 0.18.1 or later on the daemon and the app. There are no settings and no server code, and the plugin reads nothing beyond the messages it renders and sends nothing anywhere.

Limits: only agent replies are fixed, not reasoning, user messages or Markdown file previews. On iOS and Android the cell may show its lines joined instead of broken, but the table stays intact. A reply the plugin rewrites is drawn as a plugin row, so it may lack some controls of a built-in reply. The stored messages are never changed, so removing the plugin restores Paseo's rendering.
