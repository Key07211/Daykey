'use strict';

/**
 * 按需连接: the Daykey skill an agent keeps instead of an MCP server. Claude Code, Codex and Gemini CLI all read
 * `<their folder>/skills/daykey/SKILL.md`: only the two-line description sits in a conversation, the rest is read
 * when a task needs a secret, and each request is one short `daykey-bridge do …` process. Nothing runs in between.
 */
const SKILL_NAME = 'daykey';
const MARK = 'daykey-skill';

function skillText({ agent, bridgePath }) {
  // Forward slashes work in Git Bash, PowerShell and cmd alike, and need no escaping inside double quotes.
  const program = String(bridgePath).replace(/\\/g, '/');
  const run = `"${program}" do ${agent}`;
  return `---
name: ${SKILL_NAME}
description: Use the user's local password vault, Daykey, whenever a task needs a password, a login or an API key - signing in to a site, filling a password field, or running a command that needs a key. You never see the secret - Daykey types it for you or passes it to the command.
---

<!-- ${MARK}: ${agent}. Written by the Daykey app; it rewrites this file when it starts. -->

# Daykey

Daykey is the user's local password vault. Use it instead of asking the user to paste a password or API key.
Nothing runs in the background: each command below starts, asks Daykey, prints the answer as JSON and exits.
The user approves each request in a Daykey panel at the right edge of the screen, so a command can take a
while to return. Every request is logged.

## Rules the user has set for every agent

1. Never read a secret. Do not print, echo, log, decode, screenshot or summarise a password or key, and do not
   ask the user for one.
2. After \`fill\`, do not read what was typed: no reading the field's value, no page text or DOM dump of the form,
   no script that touches the input. Only continue on the next page.
3. For web logins prefer \`fill ref=REF field=browser\` on a site enabled in the paired extension.
   Never retry a failed browser fill via keyboard, clipboard or plaintext. Only in keyboard mode, focus the field in the entry's own sign-in page with your own tools. Daykey checks the focus
   first: it types only into a text field of a page on the entry's site, a password only into a password box,
   and otherwise refuses without typing and says where focus was.
4. Use \`run\` for commands that need a key; its output is masked. Do not try to get around the masking.

## Commands

Run the program with your shell tool. In bash:

    ${run} VERB [key=value ...]

In PowerShell put \`&\` in front:

    & ${run} VERB [key=value ...]

Verbs:

- \`list [query=WORDS] [kind=login|apikey|note]\`: finds entries. Returns refs, titles, sites, user names and
  variable names, never secrets.
- \`fill ref=REF field=browser [submit=true]\`: fill and verify both fields in the active HTTPS tab.
  Default is fill only. Submission is a separate user choice and does not prove successful sign-in.
- \`fill ref=REF [field=password|username|username_then_password] [submit=false]\`: types the login into the
  focused field like a person typing, then presses Enter. Pass \`submit=false\` only when more fields must be
  filled before the form can be sent.
- \`run -e NAME[=REF] [-e ...] [--cwd DIR] -- COMMAND [ARGS...]\`: runs the command with the secrets in
  environment variables. \`-e OPENAI_API_KEY\` picks the key saved under that name. Secrets in the output become
  \`[daykey:NAME]\`.
- \`copy ref=REF [field=password|username]\`: puts it on the clipboard for 30 seconds.
- \`propose [kind=login|apikey] [title=...] [url=...] [username=...] [envName=...]\`: asks the user to save a new
  entry; they type the secret in Daykey and you get back its ref.
- \`status\`: is Daykey running and unlocked?
- \`read ref=REF\`: returns the secret as text. Works only for entries the user opened for reading, asks every
  time, and the secret then stays in this conversation: use it only when nothing else works.

Examples:

    ${run} list query=github
    ${run} fill ref=k_ab12cd34 field=browser
    ${run} run -e OPENAI_API_KEY -- python app.py

An error comes back as JSON with an \`error\` code and a \`message\`; tell the user what it says instead of retrying
in a loop. If Daykey is locked, the user is asked to unlock it.
`;
}

const isOurs = text => typeof text === 'string' && text.includes(`<!-- ${MARK}:`);

module.exports = { skillText, isOurs, SKILL_NAME };
