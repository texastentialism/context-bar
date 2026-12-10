// Offline tests. Run: node --test
const assert = require("node:assert/strict");
const { spawnSync, execSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const SCRIPT = path.join(__dirname, "..", "context-bar.js");
const RED = "\x1b[38;5;196m";
const YELLOW = "\x1b[38;5;220m";
const GREEN = "\x1b[38;5;71m";

function freshHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "context-bar-"));
}

function run(input, env = {}, home = freshHome()) {
  const r = spawnSync(process.execPath, [SCRIPT], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, CONTEXT_BAR_THEME: "dark", CONTEXT_BAR_EMOJI: "0", ...env },
    encoding: "utf8",
  });
  return { ...r, home, plain: r.stdout.replace(/\x1b\[[0-9;]*m/g, "") };
}

const usage = (tokens) => ({ input_tokens: tokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });

test("empty, malformed, and non-object input print nothing and exit 0", () => {
  for (const input of ["", "not json", "null", "[]", '"text"']) {
    const r = run(input);
    assert.equal(r.status, 0, `input ${JSON.stringify(input)}`);
    assert.equal(r.stderr, "");
    assert.equal(r.plain, "");
    const withGlyph = run(input, { CONTEXT_BAR_EMOJI: "1" });
    assert.equal(withGlyph.plain, "", `glyph alone for ${JSON.stringify(input)}`);
  }
});

test("context bar fills by Claude Code's percentage and colors by token count", () => {
  const low = run({ context_window: { used_percentage: 10, context_window_size: 1_000_000, current_usage: usage(80_000) } });
  assert.match(low.plain, /^context █.* 10%$/);
  assert.ok(low.stdout.includes(GREEN));

  const mid = run({ context_window: { used_percentage: 20, context_window_size: 1_000_000, current_usage: usage(160_000) } });
  assert.ok(mid.stdout.includes(YELLOW), "150K tokens and up is yellow, whatever the percentage");

  const high = run({ context_window: { used_percentage: 63, context_window_size: 1_000_000, current_usage: usage(505_000) } });
  assert.ok(high.stdout.includes(RED));
  assert.match(high.plain, /63% ⚠/);
});

test("token thresholds can be overridden, and a bad override is ignored", () => {
  const input = { context_window: { used_percentage: 5, context_window_size: 1_000_000, current_usage: usage(50_000) } };
  assert.ok(run(input, { CONTEXT_BAR_TOKENS: "10000,20000,40000" }).stdout.includes(RED));
  assert.ok(run(input, { CONTEXT_BAR_TOKENS: "nonsense" }).stdout.includes(GREEN));
  assert.ok(run(input, { CONTEXT_BAR_TOKENS: "40000,20000,10000" }).stdout.includes(GREEN));
});

test("falls back to tokens over window size when no percentage is sent", () => {
  const r = run({ context_window: { context_window_size: 200_000, current_usage: usage(50_000) } });
  assert.match(r.plain, /context .* 25%/);
});

test("uses percentage thresholds when no token counts are sent", () => {
  const r = run({ context_window: { used_percentage: 96 } });
  assert.ok(r.stdout.includes(RED));
  assert.match(r.plain, /96% ⚠/);
});

test("rate-limit bars appear only when Claude Code sends them", () => {
  const without = run({ context_window: { used_percentage: 10 } });
  assert.doesNotMatch(without.plain, /session|weekly/);

  const withLimits = run({ rate_limits: { five_hour: { used_percentage: 11 }, seven_day: { used_percentage: 98 } } });
  assert.match(withLimits.plain, /session .* 11%/);
  assert.match(withLimits.plain, /weekly .* 98% ⚠/);

  const partial = run({ rate_limits: { five_hour: {}, seven_day: { used_percentage: "n/a" } } });
  assert.equal(partial.plain, "");
});

test("duration, cost, project, and model render in order", () => {
  const r = run({
    context_window: { used_percentage: 43 },
    cost: { total_duration_ms: 3_900_000, total_cost_usd: 1.5 },
    workspace: { project_dir: "/tmp/some/my-project" },
    model: { display_name: "Claude Opus 5 (1M context)" },
  });
  assert.match(r.plain, /^context .* 43%  │  1h 5m · \$1\.50  │  my-project  │  Opus 5 1M$/);
});

test("model ids are shortened", () => {
  assert.match(run({ model: { id: "claude-sonnet-5-5-20261001" } }).plain, /Sonnet 5\.5(?![.\d])/);
  assert.match(run({ model: { id: "claude-opus-4-1-20250805" } }).plain, /Opus 4\.1(?![.\d])/);
});

test("percentages outside 0 to 100 do not break the bar", () => {
  for (const pct of [-5, 0, 100, 250]) {
    const r = run({ context_window: { used_percentage: pct } });
    assert.equal(r.status, 0);
    assert.equal((r.plain.match(/[█▏▎▍▌▋▊▉░]/g) || []).length, 10, `bar is 10 cells wide at ${pct}%`);
  }
});

test("writes no debug log unless asked, and one state file per session", () => {
  const quiet = run({ session_id: "abc-123", context_window: { used_percentage: 10 } });
  const dir = path.join(quiet.home, ".claude", "statusline");
  assert.equal(fs.existsSync(path.join(dir, "debug.jsonl")), false);
  assert.deepEqual(fs.readdirSync(path.join(dir, "state")), ["abc-123.json"]);

  const loud = run({ session_id: "abc-123" }, { CONTEXT_BAR_DEBUG: "1" });
  assert.equal(fs.existsSync(path.join(loud.home, ".claude", "statusline", "debug.jsonl")), true);
});

test("a hostile session id cannot escape the state folder", () => {
  const r = run({ session_id: "../../escape" });
  const stateDir = path.join(r.home, ".claude", "statusline", "state");
  assert.deepEqual(fs.readdirSync(stateDir), [".._.._escape.json"]);
  assert.equal(fs.existsSync(path.join(r.home, ".claude", "escape.json")), false);
});

test("counts commits made after the session first saw the project", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "context-bar-repo-"));
  const git = (args) => execSync(`git -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false ${args}`, { cwd: repo, stdio: "ignore" });
  git("init -q");
  git("commit -q --allow-empty -m first");
  const home = freshHome();
  const input = { session_id: "s1", workspace: { project_dir: repo } };
  assert.doesNotMatch(run(input, {}, home).plain, /✓/);
  git("commit -q --allow-empty -m second");
  git("commit -q --allow-empty -m third");
  assert.match(run(input, {}, home).plain, /✓ 2/);
});

test("a tampered commit anchor is replaced, never passed to git", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "context-bar-repo-"));
  execSync("git init -q && git -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m first", { cwd: repo, stdio: "ignore" });
  const home = freshHome();
  const stateDir = path.join(home, ".claude", "statusline", "state");
  fs.mkdirSync(stateDir, { recursive: true });
  const marker = path.join(home, "pwned");
  fs.writeFileSync(path.join(stateDir, "s2.json"), JSON.stringify({ [`anchor:${repo}`]: `HEAD; touch ${marker}; echo ` }));
  const r = run({ session_id: "s2", workspace: { project_dir: repo } }, {}, home);
  assert.equal(r.status, 0);
  assert.equal(fs.existsSync(marker), false);
  assert.match(JSON.parse(fs.readFileSync(path.join(stateDir, "s2.json"), "utf8"))[`anchor:${repo}`], /^[0-9a-f]{40,64}$/);
});

test("early-session payload with null percentage and null usage shows an empty context bar", () => {
  const r = run({ context_window: { total_input_tokens: 0, context_window_size: 1_000_000, current_usage: null, used_percentage: null } });
  assert.equal(r.status, 0);
  assert.match(r.plain, /^context ░{10} 0%$/);
});

test("a weekly limit without a five-hour limit shows only the weekly bar", () => {
  const r = run({ rate_limits: { seven_day: { used_percentage: 39, resets_at: 1 } } });
  assert.match(r.plain, /^weekly .* 39%$/);
});

const wide = {
  context_window: { used_percentage: 43, context_window_size: 1_000_000, current_usage: usage(430_000) },
  cost: { total_duration_ms: 3_900_000, total_cost_usd: 1.5 },
  workspace: { project_dir: "/tmp/some/my-project" },
  rate_limits: { five_hour: { used_percentage: 11 }, seven_day: { used_percentage: 70 } },
  model: { display_name: "Opus 5.5" },
};

test("without COLUMNS the full line prints", () => {
  const r = run(wide, { CONTEXT_BAR_EMOJI: "1" });
  assert.match(r.plain, /^context .* 43%  │  1h 5m · \$1\.50  │  my-project  │  session .* 11%  │  weekly .* 70%  │  Opus 5\.5  │  \S+$/);
});

test("a narrow terminal drops the least important parts first and never exceeds COLUMNS - 4", () => {
  const widths = { 120: null, 100: null, 80: null, 60: null, 31: null, 30: null };
  for (const cols of Object.keys(widths)) {
    const r = run(wide, { COLUMNS: cols, CONTEXT_BAR_EMOJI: "1" });
    // Every character here is one column wide except the time glyph, which is gone below 120.
    assert.ok([...r.plain].length <= cols - 4, `${cols} columns: ${r.plain}`);
    widths[cols] = r.plain;
  }
  assert.match(widths[100], /^context .* 43%  │  my-project  │  session .* 11%  │  weekly .* 70%$/);
  assert.match(widths[80], /^context █.* 43%  │  session █.* 11%  │  weekly █.* 70%$/);
  assert.equal(widths[60], "context 43%  │  session 11%  │  weekly 70%");
  assert.equal(widths[31], "context 43%  │  session 11%");
  assert.equal(widths[30], "context 43%");
});

test("the context figure stays even when nothing fits", () => {
  assert.equal(run(wide, { COLUMNS: "8" }).plain, "context 43%");
});

test("a red bar keeps its warning sign in the short form", () => {
  const r = run({ context_window: { used_percentage: 96 } , rate_limits: { five_hour: { used_percentage: 99 } } }, { COLUMNS: "40" });
  assert.equal(r.plain, "context 96% ⚠  │  session 99% ⚠");
});
