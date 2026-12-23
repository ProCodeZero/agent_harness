import { readFileSync, existsSync } from "node:fs";
import { ToolLoopAgent, stepCountIs, pruneMessages } from "ai";
import { ollama } from "ai-sdk-ollama";
import { resolve } from "node:path";
import { join } from "node:path";
import { buildSystemPrompt } from "./src/system";
import { createLocalSandbox } from "./src/sandbox-local";
import { createJustBashSandbox } from "./src/sandbox-just-bash";
import { createReadTool } from "./tools/read";
import { createGrepTool } from "./tools/grep";
import { createBashTool } from "./tools/bash";
import { createApproval } from "./tools/approvalConfig";
import { createLifecycle } from "./helpers/lifecycle";
import { addCacheControl } from "./src/cache";
import type { SandboxLifecycle } from "./src/sandbox";
import { createTaskTool } from "./tools/task";
import { createAskUserTool } from "./tools/ask";

// --- CLI Argument Parser ---
function parseArgs(): {
  sandboxType: string;
  gitName: string;
  gitEmail: string;
  maxLines: number;
  maxMatches: number;
  maxChars: number;
  cwd: string;
  prompt: string;
} {
  const args = process.argv.slice(2);

  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
Agent Harness CLI

USAGE:
  bun run index.ts [options] [cwd] [prompt...]

OPTIONS:
  -s, --sandbox <type>      Sandbox type: "local" (default), "just-bash", or "cloud"
  --max-lines <number>      Max lines to read per file (default: 500)
  --max-matches <number>    Max grep matches to return (default: 50)
  --max-chars <number>      Max chars to return from bash (default: 5000)
  --git-name <name>         Git user name for sandbox (default: "username")
  --git-email <email>       Git user email for sandbox (default: "email")
  -h, --help                Show this help message

EXAMPLES:
  bun run index.ts "fix the bug in index.ts"
  bun run index.ts --sandbox just-bash --max-lines 1000 /path/to/project "add tests"
  bun run index.ts --git-name "Agent" --git-email "agent@local" "refactor auth"
`);
    process.exit(0);
  }

  // Explicitly typed to guarantee a string return
  const getValue = (flag: string, envVar: string, fallback: string): string => {
    const idx = args.indexOf(flag);
    if (idx !== -1) {
      const nextArg = args[idx + 1];
      // Using typeof explicitly guarantees TS narrows the type correctly
      // even with noUncheckedIndexedAccess enabled
      if (typeof nextArg === "string" && !nextArg.startsWith("-")) {
        return nextArg;
      }
    }
    return process.env[envVar] || fallback;
  };

  // Explicitly typed to guarantee a number return
  const getNumber = (
    flag: string,
    envVar: string,
    fallback: number,
  ): number => {
    const val = getValue(flag, envVar, String(fallback));
    return Number(val) || fallback;
  };

  // Filter out known flags to find positional arguments (cwd and prompt)
  const positional = args.filter((arg, i) => {
    if (arg.startsWith("-")) return false;
    const prev = args[i - 1];
    if (i > 0 && prev && prev.startsWith("-") && !prev.includes("="))
      return false;
    return true;
  });

  return {
    sandboxType: getValue("--sandbox", "SANDBOX_TYPE", "local"),
    gitName: getValue("--git-name", "GIT_NAME", "username"),
    gitEmail: getValue("--git-email", "GIT_EMAIL", "email"),
    maxLines: getNumber("--max-lines", "MAX_LINES", 500),
    maxMatches: getNumber("--max-matches", "MAX_MATCHES", 50),
    maxChars: getNumber("--max-chars", "MAX_CHARS", 5000),
    cwd: resolve(positional[0] || process.cwd()),
    prompt: positional.slice(1).join(" ") || "None",
  };
}

const config = parseArgs();

const sandbox =
  config.sandboxType === "just-bash"
    ? await createJustBashSandbox(config.cwd)
    : createLocalSandbox(config.cwd);

const lifecycle: SandboxLifecycle = createLifecycle(
  config.sandboxType,
  config.gitName,
  config.gitEmail,
);

await lifecycle.afterStart?.(sandbox); // Fixed: added missing await from notes

console.error(`Sandbox: ${sandbox.type} | CWD: ${config.cwd}`);

const tools = {
  read: createReadTool(sandbox, { caps: { maxLines: config.maxLines } }),
  grep: createGrepTool(sandbox, { caps: { maxMatches: config.maxMatches } }),
  bash: createBashTool(sandbox, createApproval({ mode: "interactive" }), {
    caps: { maxChars: config.maxChars },
  }),
  askUser: createAskUserTool(),
};

const toolsWithTask = {
  ...tools,
  task: createTaskTool(sandbox, { read: tools.read, grep: tools.grep }),
};

const agentsPath = join(config.cwd, "AGENTS.md");
const projectContext = existsSync(agentsPath)
  ? readFileSync(agentsPath, "utf-8")
  : undefined;

const instructions = buildSystemPrompt({
  workingDirectory: config.cwd,
  sandboxType: config.sandboxType,
  toolNames: Object.keys(tools),
  projectContext,
});

const agent = new ToolLoopAgent({
  model: ollama("qwen3.5:9b"),
  instructions,
  tools: toolsWithTask,
  stopWhen: stepCountIs(10),
  onStepEnd: ({ usage, stepNumber }) => {
    console.error(
      `Step ${stepNumber}: ${usage.inputTokens} in, ${usage.outputTokens} out, ${usage.inputTokenDetails?.cacheReadTokens ?? 0} cached`,
    );
  },
  prepareStep: ({ messages }) => ({
    messages: addCacheControl(
      pruneMessages({ messages, toolCalls: "before-last-3-messages" }),
    ),
  }),
});

try {
  const { text, steps } = await agent.generate({ prompt: config.prompt });
  console.log(text);
  console.log(`\n(${steps.length} steps)`);
} finally {
  await lifecycle.beforeStop?.(sandbox);
  await sandbox.stop();
}
