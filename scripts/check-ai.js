import { assistantConfig, createOpenRouter } from "../server/ai/openrouter.js";
import { toolDefinitions, validateCalls } from "../server/ai/tools.js";

// Never print the key, arbitrary upstream errors, prompts, or business data.
const config = assistantConfig();
if (!config.enabled) {
  console.error(
    config.valid
      ? "Set OPENROUTER_API_KEY in the backend environment and enable AI_ENABLED."
      : "OPENROUTER_MODELS must contain only reviewed free model IDs. See docs/ai-assistant.md.",
  );
  process.exitCode = 1;
} else {
  try {
    const response = await fetch("https://openrouter.ai/api/v1/key", {
      headers: { Authorization: "Bearer " + config.apiKey },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok)
      throw new Error("Key validation failed (HTTP " + response.status + ").");
    const body = await response.json();
    console.log("OpenRouter key accepted. Key value is hidden.");
    const daily = body.data?.free_model_daily_requests;
    if (daily)
      console.log(
        `Free requests: ${daily.remaining} remaining of ${daily.limit} today.`,
      );
    if (process.argv.includes("--smoke")) {
      let passed = 0;
      // Only synthetic instructions are sent; never connects to the project database.
      for (const model of config.models) {
        const client = createOpenRouter({
          config: { ...config, models: [model] },
        });
        try {
          const result = await client.complete({
            messages: [
              {
                role: "user",
                content:
                  "This is a synthetic connectivity test. Call respond with text READY.",
              },
            ],
            tools: toolDefinitions({ role: "CASHIER" }).filter(
              (t) => t.function.name === "respond",
            ),
            signal: AbortSignal.timeout(30_000),
            reserve: async () => {},
            validate: validateCalls,
          });
          console.log(
            `${model}: tool calling passed (${result.result[0].name}).`,
          );
          passed++;
        } catch (error) {
          console.error(`${model}: ${error.code || "NETWORK_OR_TIMEOUT"}.`);
        }
      }
      console.log(
        `${passed} of ${config.models.length} reviewed free endpoints ready. Unavailable endpoints are skipped by fallback.`,
      );
      if (!passed) process.exitCode = 1;
    }
  } catch (error) {
    console.error(
      error.message.startsWith("Key validation")
        ? error.message
        : "OpenRouter check failed. Check network access and the backend API key.",
    );
    process.exitCode = 1;
  }
}
