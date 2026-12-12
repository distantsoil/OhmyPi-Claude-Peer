// AskClaude for OMP: delegate a review or question to Claude Code (`claude -p`),
// which runs on the user's Claude subscription, and return its answer.
//
// Read-only by default: Claude gets Read/Grep/Glob and no Bash, and the write
// tools are not loaded at all. Unlike AskClaude for pi (earendil-works/
// pi-claude-bridge) this shells out to the CLI instead of the Agent SDK, so it
// needs no extra packages — only a logged-in `claude`.
//
// Install: copy to ~/.omp/agent/extensions/ask-claude.ts (or load with
// `omp -e ask-claude.ts`). Config: CLAUDE_BIN overrides the executable.

import { spawn, spawnSync } from "node:child_process"
import { resolve as resolvePath } from "node:path"
import { Type } from "typebox"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"

type Mode = "read" | "none" | "full"

const DEFAULT_MODEL = "sonnet"
const DEFAULT_TIMEOUT_S = 900
const READ_TOOLS = "Read,Grep,Glob"
const NO_TOOLS = ""

const REVIEW_GUIDANCE =
  "You are reviewing work done by another coding agent on the user's machine. " +
  "Read whatever you need before answering. Report concrete findings with file:line references, " +
  "rank them by severity, and say plainly when something is fine. Do not restate the code back."

// Claude Code exports these into its own children; inherited by our child they
// would describe the parent session instead of the one we start.
const PARENT_SESSION_VARS = [
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_INVOKED_SKILLS",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_SSE_PORT",
  "CLAUDE_ENV_FILE",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
]

type AskClaudeParams = {
  prompt: string
  model?: string
  mode?: string
  thinking?: string
  include_diff?: boolean
  cwd?: string
  timeout?: number
}

type ClaudeResult = {
  subtype?: string
  is_error?: boolean
  result?: string
  total_cost_usd?: number
  duration_ms?: number
  num_turns?: number
  errors?: unknown
  error?: unknown
}

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const name of PARENT_SESSION_VARS) delete env[name]
  return env
}

function resultErrorText(result: ClaudeResult): string | undefined {
  if (result.subtype === "success") {
    return result.is_error ? result.result || "Claude Code reported an error" : undefined
  }
  if (Array.isArray(result.errors) && result.errors.length) return result.errors.map(String).join("\n")
  if (typeof result.error === "string") return result.error
  return `Claude Code failed: ${result.subtype ?? "unknown result"}`
}

function gitDiff(dir: string): string {
  const run = spawnSync("git", ["-C", dir, "diff", "HEAD"], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  })
  return run.status === 0 ? run.stdout.trim() : ""
}

function buildPrompt(prompt: string, includeDiff: boolean, cwd: string): string {
  let text = prompt
  if (includeDiff) {
    const diff = gitDiff(cwd)
    text += diff
      ? `\n\n## Current change (git diff HEAD in ${cwd})\n\n\`\`\`diff\n${diff}\n\`\`\`\n`
      : "\n\n## Current change\n\n(no tracked changes in this working tree)\n"
  }
  return `${text}\n\n---\n${REVIEW_GUIDANCE}\n`
}

function claudeArgs(options: { model: string; mode: Mode; thinking?: string }): string[] {
  // The prompt arrives on stdin: --tools swallows following words as more tool
  // names, so a positional prompt after it is read as a tool.
  const args = [
    "-p",
    "--output-format",
    "json",
    "--no-session-persistence",
    "--model",
    options.model,
    // User settings only: a repo's .claude/settings.json can carry hooks, env and
    // apiKeyHelper, which would run with nobody watching. No MCP servers.
    "--setting-sources",
    "user",
    "--strict-mcp-config",
  ]
  if (options.mode === "read") args.push("--tools", READ_TOOLS)
  else if (options.mode === "none") args.push("--tools", NO_TOOLS)
  else args.push("--tools", "default", "--permission-mode", "bypassPermissions")
  if (options.thinking) args.push("--effort", options.thinking)
  return args
}

function killTree(pid: number | undefined): void {
  if (pid === undefined) return
  if (process.platform !== "win32") {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      /* already gone */
    }
    return
  }
  const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
  killer.on("error", () => {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      /* already gone */
    }
  })
}

type RunOutcome = { stdout: string; stderr: string; code: number | null; timedOut: boolean; aborted: boolean }

function runClaude(
  argv: string[],
  prompt: string,
  cwd: string,
  timeoutS: number,
  signal: AbortSignal | undefined,
): Promise<RunOutcome> {
  const { promise, resolve, reject } = Promise.withResolvers<RunOutcome>()
  const child = spawn(process.env.CLAUDE_BIN || "claude", argv, {
    cwd,
    env: childEnv(),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  })
  child.stdin.on("error", () => {
    // Claude Code can exit before reading its prompt; "close" reports that.
  })
  child.stdin.end(prompt)
  let stdout = ""
  let stderr = ""
  let timedOut = false
  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stdout.on("data", (data: string) => (stdout += data))
  child.stderr.on("data", (data: string) => (stderr += data))
  const timer = setTimeout(() => {
    timedOut = true
    killTree(child.pid)
  }, timeoutS * 1000)
  // Cancelling the tool must stop the child: in full mode it would otherwise keep
  // editing files for the rest of its session.
  const onAbort = () => killTree(child.pid)
  signal?.addEventListener("abort", onAbort, { once: true })
  if (signal?.aborted) onAbort()
  child.on("error", (err: NodeJS.ErrnoException) => {
    clearTimeout(timer)
    signal?.removeEventListener("abort", onAbort)
    reject(
      err.code === "ENOENT"
        ? new Error("the `claude` executable was not found. Install Claude Code, log in, or set CLAUDE_BIN.")
        : new Error(`could not start claude: ${err.message}`),
    )
  })
  child.on("close", (code) => {
    clearTimeout(timer)
    signal?.removeEventListener("abort", onAbort)
    resolve({ stdout, stderr, code, timedOut, aborted: signal?.aborted ?? false })
  })
  return promise
}

function parseResult(stdout: string): ClaudeResult | undefined {
  const text = stdout.trim()
  if (!text) return undefined
  try {
    return JSON.parse(text) as ClaudeResult
  } catch {
    // Trailing prose after the JSON object (or several lines): keep the last object.
    for (const line of text.split(/\r?\n/).reverse()) {
      const start = line.indexOf("{")
      if (start === -1) continue
      try {
        return JSON.parse(line.slice(start)) as ClaudeResult
      } catch {
        /* keep looking */
      }
    }
    return undefined
  }
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "ask_claude",
    label: "Ask Claude Code",
    description:
      "Have Claude Code review or answer something on a chosen Claude model (sonnet, opus, haiku, or a full id). " +
      "Runs `claude -p` on the user's Claude subscription, read-only by default (Read/Grep/Glob; no Bash, no writes). " +
      "Use when the user asks for a Claude opinion or a review from a different model family, or names a Claude model to check the work. " +
      "The prompt must carry anything Claude cannot read itself, and pass include_diff to attach `git diff HEAD`.",
    parameters: Type.Object({
      prompt: Type.String({
        description:
          "The question, review brief, or task for Claude. It can read files and search the repo but cannot run commands, so name the files or areas and say what to check.",
      }),
      model: Type.Optional(
        Type.String({ description: `Claude model: alias (sonnet, opus, haiku) or full id. Default "${DEFAULT_MODEL}".` }),
      ),
      mode: Type.Optional(
        Type.String({
          description:
            'read (default): read-only review with Read/Grep/Glob. none: no file access, general knowledge only. full: Claude may edit files and run bash with permissions bypassed — only when the user asks for it.',
        }),
      ),
      thinking: Type.Optional(
        Type.String({ description: "Effort level: low, medium, high, xhigh, max. Omit for Claude Code's default." }),
      ),
      include_diff: Type.Optional(Type.Boolean({ description: "Attach `git diff HEAD` from cwd to the prompt." })),
      cwd: Type.Optional(Type.String({ description: "Working directory for Claude. Defaults to the session cwd." })),
      timeout: Type.Optional(Type.Number({ description: `Seconds before the run is killed. Default ${DEFAULT_TIMEOUT_S}.` })),
    }),
    async execute(_toolCallId: string, params: AskClaudeParams, signal: AbortSignal | undefined) {
      const mode = (params.mode ?? "read") as Mode
      if (mode !== "read" && mode !== "none" && mode !== "full") {
        throw new Error(`ask_claude: invalid mode "${mode}" (use read, none, or full)`)
      }
      const cwd: string = resolvePath(params.cwd || process.cwd())
      const model: string = params.model || DEFAULT_MODEL
      const timeoutS: number = params.timeout && params.timeout > 0 ? params.timeout : DEFAULT_TIMEOUT_S
      const prompt = buildPrompt(String(params.prompt ?? ""), Boolean(params.include_diff), cwd)
      if (!prompt.trim()) throw new Error("ask_claude: empty prompt")

      const argv = claudeArgs({ model, mode, thinking: params.thinking })
      const started = Date.now()
      const outcome = await runClaude(argv, prompt, cwd, timeoutS, signal)
      if (outcome.aborted) throw new Error("ask_claude: aborted")

      const parsed = parseResult(outcome.stdout)
      if (outcome.timedOut) throw new Error(`ask_claude: Claude did not finish within ${timeoutS}s`)
      if (!parsed) {
        const detail = (outcome.stderr || outcome.stdout).trim().slice(-2000)
        throw new Error(`ask_claude: no result from Claude Code (exit ${outcome.code})${detail ? `:\n${detail}` : ""}`)
      }
      const failure = resultErrorText(parsed)
      if (failure) throw new Error(`ask_claude: ${failure}`)

      const answer = parsed.result?.trim() || "(Claude returned no text)"
      return {
        content: [{ type: "text" as const, text: answer }],
        details: {
          model,
          mode,
          durationMs: parsed.duration_ms ?? Date.now() - started,
          turns: parsed.num_turns,
          costUsd: parsed.total_cost_usd,
        },
      }
    },
  })
}
