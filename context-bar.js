#!/usr/bin/env node
// context-bar: a Claude Code status line with context, session-limit, and weekly-limit bars.
// Reads the status line JSON from stdin and prints one line. No dependencies.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync } = require("child_process");

let input = {};
try {
  const raw = fs.readFileSync(0, "utf8");
  if (raw.trim()) input = JSON.parse(raw);
} catch {
  process.exit(0); // a status line must never print an error into the prompt area
}
if (!input || typeof input !== "object") input = {};

const HOME_DIR = path.join(os.homedir(), ".claude", "statusline");

// Optional: record what Claude Code sends, for spotting changes between versions.
// Off unless CONTEXT_BAR_DEBUG=1. The log holds everything Claude Code sends,
// including your working directory, session name, transcript path, and usage
// figures, so it stays on disk in your own home folder and nowhere else.
if (process.env.CONTEXT_BAR_DEBUG === "1") {
  try {
    fs.mkdirSync(HOME_DIR, { recursive: true });
    const logFile = path.join(HOME_DIR, "debug.jsonl");
    // O_APPEND writes are atomic, so concurrent sessions can't clobber each other.
    fs.appendFileSync(logFile, JSON.stringify({ ts: new Date().toISOString(), input }) + "\n");
    if (Math.random() < 0.02) {
      const lines = fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean);
      if (lines.length > 400) {
        const tmp = `${logFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, lines.slice(-200).join("\n") + "\n");
        fs.renameSync(tmp, logFile); // a reader never sees a half-written file
      }
    }
  } catch {}
}

// --- Rendering primitives ---

const BAR_WIDTH = 10;
const FRACTIONAL = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];
const RESET = "\x1b[0m";
const ACCENT = "\x1b[38;5;141m"; // light purple for the project name, distinct from the severity colors
const GREEN = "\x1b[38;5;78m";

function detectAppearance() {
  const forced = process.env.CONTEXT_BAR_THEME;
  if (forced === "light" || forced === "dark") return forced;
  if (process.platform !== "darwin") return "dark";
  try {
    const out = execSync("defaults read -g AppleInterfaceStyle 2>/dev/null", {
      encoding: "utf8",
      timeout: 100,
    }).trim();
    return out === "Dark" ? "dark" : "light";
  } catch {
    return "light"; // the key is absent in light mode, so the command fails
  }
}
const DIM = detectAppearance() === "light" ? "\x1b[38;5;240m" : "\x1b[2;37m";

// The context bar FILLS by Claude Code's own percentage, which from v2.1.336
// counts toward the auto-compact point. It changes COLOR at fixed token counts:
// yellow at 150K, orange at 300K, red at 500K. The colors are set well below a
// full window on purpose, because usable context runs below advertised context.
//
// The evidence behind that choice (checked against the primary sources 2026-12-09).
// Anthropic reports strong long-context results for its recent models, so treat
// these colors as a conservative default and change them if your work disagrees:
//   * RULER (COLM 2024): "Despite achieving nearly perfect accuracy in the
//     vanilla NIAH test, almost all models exhibit large performance drops as
//     the context length increases." (arXiv 2404.06654)
//   * Chroma's Context Rot report: "NIAH underestimates what most long context
//     tasks require in practice." (research.trychroma.com/context-rot)
//
// A high needle-in-a-haystack score is weak evidence of usable context. Change
// the numbers with CONTEXT_BAR_TOKENS if your own work says otherwise.
function tokenThresholds() {
  const parts = (process.env.CONTEXT_BAR_TOKENS || "").split(",").map((s) => Number(s.trim()));
  const valid = parts.length === 3 && parts.every((n) => Number.isFinite(n) && n > 0) && parts[0] < parts[1] && parts[1] < parts[2];
  return valid ? parts : [150_000, 300_000, 500_000];
}
const CONTEXT_TOKENS = tokenThresholds();
const PERCENT_THRESHOLDS = {
  context: [70, 85, 95], // used only when Claude Code sends no token counts
  session: [75, 90, 97],
  weekly: [80, 92, 97],
};

// Rate-limit bars sit back visually in the safe zone so context stays primary,
// but red stays full-strength: hierarchy in safety, severity in danger.
const PALETTE_PRIMARY = { green: 71, yellow: 220, orange: 208, red: 196 };
const PALETTE_MUTED = { green: 114, yellow: 221, orange: 215, red: 196 };

// level: 0 green, 1 yellow, 2 orange, 3 red
function levelFor(value, thresholds) {
  if (value >= thresholds[2]) return 3;
  if (value >= thresholds[1]) return 2;
  if (value >= thresholds[0]) return 1;
  return 0;
}

function colorOf(level, primary) {
  const p = primary ? PALETTE_PRIMARY : PALETTE_MUTED;
  return `\x1b[38;5;${[p.green, p.yellow, p.orange, p.red][level]}m`;
}

function bar(pct, color) {
  const total = (Math.max(0, Math.min(100, pct)) / 100) * BAR_WIDTH;
  const full = Math.floor(total);
  const fracIdx = Math.min(7, Math.round((total - full) * 8)); // 8 would index past FRACTIONAL
  const partial = fracIdx > 0 && full < BAR_WIDTH ? FRACTIONAL[fracIdx] : "";
  const empty = BAR_WIDTH - full - (partial ? 1 : 0);
  return color + "█".repeat(full) + partial + DIM + "░".repeat(Math.max(0, empty)) + RESET;
}

// Returns the full bar and a short form ("weekly 70%") for narrow terminals.
function segment(label, pct, level, primary) {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return null;
  const color = colorOf(level, primary);
  const warn = level === 3 ? ` ${color}⚠${RESET}` : "";
  const value = `${color}${Math.round(pct)}%${RESET}${warn}`;
  return { text: `${DIM}${label}${RESET} ${bar(pct, color)} ${value}`, short: `${DIM}${label}${RESET} ${value}` };
}

// Terminal columns a string takes up, ignoring color codes. Emoji take two.
function visibleWidth(s) {
  let w = 0;
  let prev = 0;
  for (const ch of s.replace(/\x1b\[[0-9;]*m/g, "")) {
    const cp = ch.codePointAt(0);
    let cw = 1;
    if (cp === 0xfe0f) cw = prev === 1 ? 1 : 0; // emoji presentation widens a narrow glyph such as ☀
    else if (cp >= 0x1f000 || cp === 0x2b50) cw = 2;
    w += cw;
    prev = cw;
  }
  return w;
}

// Claude Code passes the terminal width in COLUMNS and cuts a longer line
// with "…". It needs four columns for its own spacing.
function maxWidth() {
  const cols = parseInt(process.env.COLUMNS, 10);
  return cols > 0 ? cols - 4 : Infinity;
}

// --- Time-of-day glyph and per-session commit counter ---

function timeEmoji() {
  const h = new Date().getHours();
  if (h < 5) return "⭐";
  if (h < 8) return "🌅";
  if (h < 12) return "☀️";
  if (h < 17) return "🌤️";
  if (h < 19) return "🌇";
  if (h < 22) return "🌙";
  return "⭐";
}

// One state file per session. A single shared file loses data when several
// Claude Code sessions render at once: each reads, modifies, and writes the
// same object, and the last writer erases the rest. Locking would fix that,
// but a status line must never block. Per-session files remove the contention.
const STATE_DIR = path.join(HOME_DIR, "state");

// Session ids are UUIDs, but never let one reach into the filesystem.
function stateFileFor(sessionId) {
  return path.join(STATE_DIR, `${String(sessionId).replace(/[^\w.-]/g, "_")}.json`);
}

function loadSession(sessionId) {
  try {
    return JSON.parse(fs.readFileSync(stateFileFor(sessionId), "utf8")) || {};
  } catch {
    return {};
  }
}

function saveSession(sessionId, sess) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const f = stateFileFor(sessionId);
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(sess));
    fs.renameSync(tmp, f);
  } catch {}
}

function gitExec(dir, args) {
  try {
    return execSync(`git ${args}`, { cwd: dir, stdio: ["ignore", "pipe", "ignore"], timeout: 500 })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

// Count commits made during this session. Anchors to HEAD the first time the
// project is seen, then counts commits ahead of that. Shows "✓ N" when N > 0.
function commitCounter(sess, projectDir) {
  if (!projectDir) return null;
  const key = `anchor:${projectDir}`;
  if (!/^[0-9a-f]{7,64}$/.test(sess[key] || "")) {
    const head = gitExec(projectDir, "rev-parse HEAD");
    if (!head || !/^[0-9a-f]{7,64}$/.test(head)) return null;
    sess[key] = head;
    return null; // first look: no commits yet this session
  }
  const n = parseInt(gitExec(projectDir, `rev-list ${sess[key]}..HEAD --count`), 10);
  if (!n || n < 1) return null;
  return `${GREEN}✓ ${n}${RESET}`;
}

// Drop session files untouched for a day. Sampled, because this is the only
// call that lists the directory and a status line renders often.
function pruneState() {
  if (Math.random() >= 0.02) return;
  try {
    const cutoff = Date.now() - 86_400_000;
    for (const name of fs.readdirSync(STATE_DIR)) {
      const f = path.join(STATE_DIR, name);
      try {
        if (fs.statSync(f).mtimeMs < cutoff) fs.unlinkSync(f);
      } catch {}
    }
  } catch {}
}

// --- Assemble the line ---
// Order: context · duration and cost · project · [✓ N] · session · weekly · model · time
//
// Each part has a drop rank. When the line is wider than the terminal, the
// highest rank goes first: time glyph, duration, model, commits, project.
// If the bars alone still do not fit, they shrink to bare percentages, and
// then the limit bars go. The context figure always stays.
const RANK = { context: 0, session: 1, weekly: 2, project: 3, commits: 4, model: 5, duration: 6, emoji: 7 };
const segments = [];
function add(rank, part) {
  if (!part) return;
  const { text, short } = typeof part === "string" ? { text: part, short: part } : part;
  segments.push({ rank, text, short });
}
const sessionId = input.session_id;
const sess = sessionId ? loadSession(sessionId) : null;

const cw = input.context_window;
if (cw && typeof cw === "object") {
  const cu = cw.current_usage;
  const size = Number(cw.context_window_size);
  let tokens = null;
  if (cu && typeof cu === "object") {
    tokens = (cu.input_tokens || 0) + (cu.cache_read_input_tokens || 0) + (cu.cache_creation_input_tokens || 0);
  } else if (typeof cw.total_input_tokens === "number") {
    tokens = cw.total_input_tokens;
  }
  let pct = typeof cw.used_percentage === "number" ? cw.used_percentage : null;
  if (pct === null && tokens !== null && size > 0) pct = (tokens / size) * 100;
  if (pct !== null) {
    const level = tokens !== null ? levelFor(tokens, CONTEXT_TOKENS) : levelFor(pct, PERCENT_THRESHOLDS.context);
    add(RANK.context, segment("context", pct, level, true));
  }
}

const durMs = input.cost?.total_duration_ms;
const costUsd = input.cost?.total_cost_usd;
if (typeof durMs === "number" && durMs > 0) {
  const mins = Math.floor(durMs / 60000);
  let dur;
  if (mins < 60) dur = `${mins}m`;
  else if (mins < 1440) dur = `${Math.floor(mins / 60)}h ${mins % 60}m`;
  else dur = `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`;
  const parts = typeof costUsd === "number" && costUsd > 0 ? `${dur} · $${costUsd.toFixed(2)}` : dur;
  add(RANK.duration, `${DIM}${parts}${RESET}`);
}

const projectDir = input.workspace?.project_dir || input.workspace?.current_dir || input.cwd;
if (typeof projectDir === "string" && projectDir) {
  const projectName = path.basename(projectDir).replace(/^\./, "");
  if (projectName) add(RANK.project, `${ACCENT}${projectName}${RESET}`);
}

const commits = sess && typeof projectDir === "string" ? commitCounter(sess, projectDir) : null;
add(RANK.commits, commits);

// Rate limits arrive only on subscription plans, only after the first response,
// and each window can be absent on its own.
for (const [label, key] of [["session", "five_hour"], ["weekly", "seven_day"]]) {
  const pct = input.rate_limits?.[key]?.used_percentage;
  if (typeof pct === "number") add(RANK[label], segment(label, pct, levelFor(pct, PERCENT_THRESHOLDS[label]), false));
}

const modelName = input.model?.display_name || input.model?.id;
if (typeof modelName === "string" && modelName) {
  add(
    RANK.model,
    modelName
      .replace(/ \(1M context\)/, " 1M")
      .replace(/ context/, "")
      .replace(/Claude /, "")
      .replace(/^claude-([a-z]+)-([\d-]+).*/, (_, fam, ver) => `${fam.charAt(0).toUpperCase()}${fam.slice(1)} ${ver.replace(/-\d{8}$/, "").replace(/-/g, ".")}`),
  );
}

// The glyph decorates a line; with nothing else to show, print nothing at all.
if (segments.length && process.env.CONTEXT_BAR_EMOJI !== "0") add(RANK.emoji, timeEmoji());

if (sess) {
  sess.last_seen = Date.now();
  saveSession(sessionId, sess);
}
pruneState();

const SEP = `${DIM}  │  ${RESET}`;

function fit(parts, max) {
  const line = (list, form) => list.map((p) => p[form]).join(SEP);
  const dropWorst = (list, minRank) => {
    const worst = list.reduce((a, b) => (b.rank > a.rank ? b : a), list[0]);
    return worst && worst.rank >= minRank ? list.filter((p) => p !== worst) : null;
  };
  let kept = parts;
  while (visibleWidth(line(kept, "text")) > max) {
    const next = dropWorst(kept, RANK.project);
    if (!next) break;
    kept = next;
  }
  if (visibleWidth(line(kept, "text")) <= max) return line(kept, "text");
  while (visibleWidth(line(kept, "short")) > max) {
    const next = dropWorst(kept, RANK.session);
    if (!next) break;
    kept = next;
  }
  return line(kept, "short");
}

process.stdout.write(fit(segments, maxWidth()));
