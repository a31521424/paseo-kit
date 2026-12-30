Turns one agent into the console of a project: it plans the work, hands it to sub-agents, and keeps a board you can read and answer on.

The board opens as a panel beside the chat. It shows the goal and acceptance criteria, milestones, tasks with priority, stage and a progress summary, open questions, decisions the console made on its own, key events, and the files its sub-agents produced. It also compares what the console wrote with what Paseo reports, and points out differences: a task marked as in progress with no agent running, a sub-agent that stopped without its result being recorded, a message to the console with no reply after ten minutes.

The interface, the instructions given to agents and the tool texts are in Chinese. There is no English version.

## Using it

Run `/console` in an agent's chat, with an optional scope, to make that agent the console. The session reloads, at once or when the current turn ends, and the agent receives a message to set up its board. `/console-exit` ends the role and keeps the board, and `/board` opens it. A pill in the console's composer shows progress and how many items wait for you. An agent created by another agent cannot become a console.

Work runs in one of two modes. A batch has a goal and acceptance criteria, starts after you and the console agree on open questions, and is closed when its tasks are finished. A stream takes requests as they come. Its period ends every Monday at 00:00 in the daemon's time zone, applied at the console's first write after that, and unfinished tasks move to the next period. Finished batches and periods stay readable.

On the board you can add notes, ask for an explanation, answer questions, change priorities, and confirm or correct decisions. Confirmations and priority changes apply at once. The rest, and the notice of a priority change, are collected as drafts and sent to the console as one message, delivered after its current turn.

## What the agents are told

The console is instructed to delegate changes, tests, operations and releases to sub-agents, to follow the project's own process including release after acceptance, and to ask only when it cannot tell what you want. It gets two tools, one to read the board and one to write it. Sub-agents it creates get short instructions and one tool to report progress and submit files. Both need a provider that supports plugin tools and added system instructions. Background agents and agents outside a console are not changed.

## Data and access

Boards are stored on the daemon host in `~/.local/state/paseo-console`, one folder per console with the current board, a log of every write and the finished batches. Files submitted by sub-agents are stored in `~/.local/share/paseo-console`, outside your repository. The plugin does not delete either.

After each completed turn of a console, the plugin reads the end of its chat to notice a question that never reached the board. It contacts no service of its own.

Requires Paseo 0.23.0 or later. Every call behind the board needs the owner's permission to manage the daemon, so collaborators on a shared host cannot open boards or answer on them.
