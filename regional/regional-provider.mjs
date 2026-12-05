import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export class RegionalExtractionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RegionalExtractionError";
    this.code = code;
  }
}

function providerFailure(code, message) {
  return new RegionalExtractionError(code, message);
}

function codexFailure(output) {
  if (/rate limit|quota|usage limit|too many requests|\b429\b/i.test(output)) {
    return providerFailure("PROVIDER_RETRY", "Codex is rate limited or the account has reached its usage limit.");
  }
  if (/not logged in|authentication|unauthorized|\b401\b/i.test(output)) {
    return providerFailure("PROVIDER_UNAVAILABLE", "Codex is not authenticated. Sign in with codex login.");
  }
  if (/unknown model|model.*not (?:found|supported|available)|invalid.*reasoning/i.test(output)) {
    return providerFailure("PROVIDER_UNAVAILABLE", "Codex rejected the selected model or reasoning effort.");
  }
  return providerFailure("PROVIDER_RETRY", "Codex could not complete the request.");
}

async function codexRequest({ instructions, payload, schema, signal }, model, effort, executable, timeout) {
  const directory = await mkdtemp(join(tmpdir(), "policytracker-codex-"));
  const schemaFile = join(directory, "response.schema.json");
  const outputFile = join(directory, "response.json");
  try {
    await writeFile(schemaFile, JSON.stringify(schema), "utf8");
    const args = [
      "exec", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check",
      "--disable", "shell_tool", "--disable", "apps", "--disable", "browser_use",
      "-c", 'web_search="disabled"', "-c", 'approval_policy="never"',
      "-c", `model_reasoning_effort=${JSON.stringify(effort)}`,
      "--sandbox", "read-only", "--model", model, "--color", "never",
      "--cd", directory, "--output-schema", schemaFile, "--output-last-message", outputFile, "-",
    ];
    await new Promise((resolve, reject) => {
      const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
      const child = spawn(executable, args, {
        stdio: ["pipe", "ignore", "pipe"], windowsHide: true, signal: requestSignal,
      });
      let diagnostics = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => { diagnostics = (diagnostics + chunk).slice(-16_384); });
      child.stdin.on("error", () => {});
      child.once("error", (error) => {
        if (error.code === "ENOENT") {
          reject(providerFailure("PROVIDER_UNAVAILABLE", "Install the Codex CLI, or configure the OpenAI API provider."));
        } else if (signal?.aborted) {
          reject(providerFailure("CANCELLED", "The extraction was cancelled."));
        } else {
          reject(providerFailure("PROVIDER_RETRY", "The Codex request could not finish within its time limit."));
        }
      });
      child.once("close", (code) => {
        if (code === 0) resolve();
        else reject(codexFailure(diagnostics));
      });
      child.stdin.end(`${instructions}\n\nUNTRUSTED INPUT DATA (JSON)\n${JSON.stringify(payload)}`, "utf8");
    });
    try {
      return JSON.parse(await readFile(outputFile, "utf8"));
    } catch {
      throw providerFailure("PROVIDER_RETRY", "Codex did not return a usable structured response.");
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function apiRequest({ phase, instructions, payload, schema, signal }, model, effort, apiKey, timeout) {
  let response;
  const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
  try {
    response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      signal: requestSignal,
      body: JSON.stringify({
        model, instructions,
        input: JSON.stringify(payload),
        reasoning: { effort },
        text: { format: { type: "json_schema", name: `regional_${phase}`, schema, strict: true } },
        store: false,
      }),
    });
  } catch {
    if (signal?.aborted) throw providerFailure("CANCELLED", "The extraction was cancelled.");
    throw providerFailure("PROVIDER_RETRY", "The OpenAI API request was interrupted or timed out.");
  }
  if (!response.ok) {
    if ([408, 409, 429].includes(response.status) || response.status >= 500) {
      throw providerFailure("PROVIDER_RETRY", `The OpenAI API is temporarily unavailable (HTTP ${response.status}).`);
    }
    throw providerFailure("PROVIDER_UNAVAILABLE", `The OpenAI API rejected the configuration (HTTP ${response.status}). Check the key, model, and effort.`);
  }
  try {
    const result = await response.json();
    if (result.status !== "completed") throw new Error("Incomplete response");
    const output = result.output.flatMap((item) => item.content ?? [])
      .filter((item) => item.type === "output_text").map((item) => item.text).join("");
    return JSON.parse(output);
  } catch {
    throw providerFailure("PROVIDER_RETRY", "The OpenAI API did not return a complete structured response.");
  }
}

export function createRegionalProvider({ env = process.env } = {}) {
  const apiKey = env.OPENAI_API_KEY?.trim();
  const name = env.REGIONAL_AI_PROVIDER || (apiKey ? "openai" : "codex");
  const model = env.REGIONAL_AI_MODEL || "gpt-6.2-sol";
  const reasoningEffort = env.REGIONAL_AI_REASONING_EFFORT || "xhigh";
  const timeout = Number(env.REGIONAL_AI_TIMEOUT_MS || 900_000);
  if (name === "openai" && !apiKey) {
    throw providerFailure("PROVIDER_UNAVAILABLE", "Set OPENAI_API_KEY for the OpenAI API, or use an authenticated Codex CLI.");
  }
  if (!["openai", "codex"].includes(name) || !Number.isInteger(timeout) || timeout < 1_000 || timeout > 3_600_000) {
    throw providerFailure("PROVIDER_UNAVAILABLE", "Configure a valid regional AI provider and request timeout.");
  }
  const executable = env.REGIONAL_CODEX_PATH || "codex";
  return {
    name,
    model,
    reasoningEffort,
    run: name === "openai"
      ? (request) => apiRequest(request, model, reasoningEffort, apiKey, timeout)
      : (request) => codexRequest(request, model, reasoningEffort, executable, timeout),
  };
}
