# context-bar

> See the limit before you hit it.

A status line for Claude Code. Three bars show how full the context is, how much of your 5-hour session limit is used, and how much of your weekly limit is used. One file. No dependencies.

This is its output for a session at 224K tokens, an hour in, with two new commits:

```
context ██▊░░░░░░░ 28%  │  1h 5m · $5.69  │  my-app  │  ✓ 2  │  session █▏░░░░░░░░ 11%  │  weekly ███▉░░░░░░ 39%  │  Opus 5.5  │  ⭐
```

The context bar here is yellow, because 224K is past the first color threshold (see below). The limit bars are green.

| Part | Meaning |
| --- | --- |
| `context` | How close the session is to auto-compaction, with a color that tracks raw token count |
| `1h 5m · $5.69` | Session length and Claude Code's cost estimate |
| `my-app` | The project folder |
| `✓ 2` | New commits in your checked-out history since the session started; pulls and branch switches count too |
| `session`, `weekly` | Your 5-hour and 7-day usage limits |
| `Opus 5.5` | The model |
| `⭐` | Time of day: 🌅 ☀️ 🌤️ 🌇 🌙 ⭐ |

Each bar turns yellow, then orange, then red. Red adds a `⚠`.

In a narrow terminal the line drops parts to fit, least useful first: the time glyph, duration and cost, model, commit count, and project. At 80 columns the same session shows:

```
context ██▊░░░░░░░ 28%  │  session █▏░░░░░░░░ 11%  │  weekly ███▉░░░░░░ 39%
```

Narrower still, the bars become bare percentages (`context 28%  │  session 11%  │  weekly 39%`), and then the limit figures go. The context figure always stays.

## Why The Context Bar Turns Yellow Early

The bar **fills** by Claude Code's own percentage, which counts toward the auto-compact point. It **changes color** at fixed token counts: yellow at 150K, orange at 300K, red at 500K.

Those numbers sit well below a full 1M window on purpose. Anthropic reports strong long-context results for its recent models, so treat the colors as a conservative default. Independent research finds that models degrade as context grows, even when they pass simple retrieval tests:

- RULER (COLM 2024): "Despite achieving nearly perfect accuracy in the vanilla NIAH test, almost all models exhibit large performance drops as the context length increases" ([arXiv 2404.06654](https://arxiv.org/abs/2404.06654))
- Chroma's Context Rot report: "NIAH underestimates what most long context tasks require in practice" ([Chroma](https://research.trychroma.com/context-rot))

A high needle-in-a-haystack score is weak evidence of usable context. If your own work says the thresholds should sit elsewhere, change them (see Options).

## Install

Requires Node.js 18 or newer. Check with `node --version`.

```sh
mkdir -p ~/.claude/statusline
curl -fsSL https://raw.githubusercontent.com/texastentialism/context-bar/main/context-bar.js \
  -o ~/.claude/statusline/context-bar.js
```

Read the file before you run it, as you would any script from a stranger. Then check that it runs:

```sh
echo '{"context_window":{"used_percentage":42}}' | node ~/.claude/statusline/context-bar.js
```

You should see a context bar at 42%. Next, add this to `~/.claude/settings.json`, keeping any settings already there:

```json
{
  "statusLine": {
    "type": "command",
    "command": "node ~/.claude/statusline/context-bar.js"
  }
}
```

Start a new Claude Code session to see it. If the bar does not appear:

- Replace `node` with the full path that `command -v node` prints. Claude Code may not load the shell setup that puts a version manager's Node on your path.
- Accept the workspace trust prompt for the folder. Claude Code leaves the status line blank until you do.
- On Windows, keep forward slashes in the path. Claude Code runs the command through Git Bash when it is installed, and Git Bash drops backslashes. The `VAR=value` prefixes under Options need Git Bash too.

## Options

Set these in front of the command, for example `"command": "CONTEXT_BAR_EMOJI=0 node ~/.claude/statusline/context-bar.js"`.

| Variable | Effect |
| --- | --- |
| `CONTEXT_BAR_TOKENS=150000,300000,500000` | Token counts for yellow, orange, and red |
| `CONTEXT_BAR_THEME=light` or `dark` | Force the dim color for your terminal background |
| `CONTEXT_BAR_EMOJI=0` | Hide the time-of-day glyph |
| `CONTEXT_BAR_DEBUG=1` | Log what Claude Code sends to `~/.claude/statusline/debug.jsonl` |

## Good To Know

- **Context percentage:** from Claude Code 2.1.336, `used_percentage` counts toward the auto-compact window. On older versions it is a share of the full window, so the bar fills more slowly there. The colors use token counts on every version.
- **Limit bars:** Claude Code sends usage limits only on Pro, Max, and Ultra plans, and only after the first response. Each limit can be absent on its own, and Claude Code drops one when its window resets. A bar shows only when its figure arrives.
- **Width:** Claude Code passes the terminal width in `COLUMNS`. Run the script by hand without it and you get the full line. If you set `padding` in `statusLine`, the line can still overflow by twice that amount.
- **Light and dark:** on macOS the dim color follows the system appearance. Elsewhere it assumes a dark terminal; set `CONTEXT_BAR_THEME` to override.
- **Colors:** needs a 256-color terminal and a font with block characters.

## What It Touches

- Reads the JSON that Claude Code pipes to it, and nothing else about your session
- Runs `git rev-parse` and `git rev-list` in the project folder to count commits, with a half-second timeout
- On macOS, runs `defaults read -g AppleInterfaceStyle` to detect light or dark
- Writes one small file per session to `~/.claude/statusline/state/` and deletes files untouched for a day
- Makes no network requests
- Writes a debug log only when `CONTEXT_BAR_DEBUG=1`. That log holds everything Claude Code sends, including your working directory, session name, transcript path, and usage figures. It stays on your disk and keeps the last few hundred renders

## Tests

```sh
git clone https://github.com/texastentialism/context-bar.git
cd context-bar
node --test
```

## How It Was Built

Built with Claude Code.

## Status

Checked against Claude Code 2.1.341 and the [status line documentation](https://code.claude.com/docs/en/statusline) in December 2026. Claude Code changes what it sends to status lines from time to time. If a part goes missing after an update, run with `CONTEXT_BAR_DEBUG=1`, compare the log with the documentation, and open an issue.

## License

[MIT](LICENSE)
