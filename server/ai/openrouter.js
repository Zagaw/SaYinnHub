// Server-only OpenRouter adapter. No automatic discovery of unreviewed hosts.
export const defaultModels = [
  "z-ai/glm-5.3:free",
  "scaledown/toolcall-fast:free",
  "scaledown/toolcall:free",
];
const reviewedHosts = {
  "z-ai/glm-5.3:free": ["decart"],
  "scaledown/toolcall-fast:free": ["scaledown"],
  "scaledown/toolcall:free": ["scaledown"],
};
const base = "https://openrouter.ai/api/v1";
export class AssistantError extends Error {
  constructor(code, message, status = 503) {
    super(message);
    Object.assign(this, { code, status });
  }
}
export function assistantConfig(env = process.env) {
  const models = [
    ...new Set(
      (env.OPENROUTER_MODELS || defaultModels.join(","))
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  const valid =
    models.length > 0 &&
    models.length <= 3 &&
    models.every((id) => reviewedHosts[id]);
  return {
    apiKey: env.OPENROUTER_API_KEY?.trim() || "",
    models,
    enabled:
      env.AI_ENABLED !== "false" && !!env.OPENROUTER_API_KEY?.trim() && valid,
    valid,
  };
}
const zeroPrice = (pricing) =>
  pricing &&
  ["prompt", "completion"].every(
    (k) => pricing[k] !== undefined && Number(pricing[k]) === 0,
  ) &&
  Object.entries(pricing).every(
    ([k, v]) => k === "discount" || Number(v) === 0,
  );

export function createOpenRouter({
  config = assistantConfig(),
  fetchImpl = fetch,
} = {}) {
  let catalog,
    catalogAt = 0;
  const cooldowns = new Map();
  async function readResponse(response, maxBytes = 500_000) {
    // Bound upstream output, including models that do not accept max_tokens.
    let length = 0,
      chunks = [];
    if (!response.body) throw new Error("Empty upstream response");
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > maxBytes) throw new Error("Upstream response too large");
      chunks.push(Buffer.from(chunk));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  async function available(signal) {
    if (catalog && Date.now() - catalogAt < 15 * 60_000) return catalog;
    const response = await fetchImpl(base + "/models", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    });
    if (!response.ok) throw new Error("Catalog unavailable");
    const data = await readResponse(response, 8_000_000);
    catalog = new Map(
      (data.data || [])
        .filter(
          (m) =>
            reviewedHosts[m.id] &&
            zeroPrice(m.pricing) &&
            m.supported_parameters?.includes("tools"),
        )
        .map((m) => [m.id, m]),
    );
    catalogAt = Date.now();
    return catalog;
  }
  return {
    config,
    async complete({ messages, tools, signal, reserve, preferred, validate }) {
      if (!config.enabled)
        throw new AssistantError(
          "AI_NOT_CONFIGURED",
          "The AI assistant is not configured. Contact your service provider.",
        );
      let models;
      try {
        models = await available(signal);
      } catch {
        if (signal.aborted) throw signal.reason;
        throw new AssistantError(
          "AI_CATALOG_UNAVAILABLE",
          "The free-model catalog is unavailable. Please try again later.",
        );
      }
      const order = [...new Set([preferred, ...config.models].filter(Boolean))];
      let rateLimited = false,
        attempted = false;
      for (const model of order) {
        const info = models.get(model);
        if (!info || !config.models.includes(model)) continue;
        const cooldown = cooldowns.get(model);
        if (cooldown?.until > Date.now()) {
          rateLimited ||= cooldown.rateLimited;
          continue;
        }
        await reserve();
        attempted = true;
        try {
          const response = await fetchImpl(base + "/chat/completions", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + config.apiKey,
              "Content-Type": "application/json",
            },
            signal: AbortSignal.any([signal, AbortSignal.timeout(18_000)]),
            body: JSON.stringify({
              model,
              messages,
              tools,
              tool_choice: "required",
              stream: false,
              ...(info.supported_parameters.includes("max_tokens")
                ? { max_tokens: 2400 }
                : {}),
              ...(info.supported_parameters.includes("reasoning")
                ? { reasoning: { effort: "low", exclude: true } }
                : {}),
              provider: {
                only: reviewedHosts[model],
                allow_fallbacks: false,
                require_parameters: true,
                data_collection: "deny",
                zdr: true,
                max_price: { prompt: 0, completion: 0, request: 0 },
              },
            }),
          });
          if (response.status === 401 || response.status === 403)
            throw new AssistantError(
              "AI_KEY_REJECTED",
              "OpenRouter rejected the key or its permissions. Ask your service provider to check the configuration.",
            );
          if (response.status === 402)
            throw new AssistantError(
              "AI_ACCOUNT_LIMIT",
              "OpenRouter has blocked requests for this account. Ask your service provider to check its account limits.",
            );
          if (response.status === 429) rateLimited = true;
          if (!response.ok) {
            const retry = Number(response.headers.get("retry-after"));
            const seconds =
              Number.isFinite(retry) && retry > 0
                ? Math.min(retry, 300)
                : response.status === 429
                  ? 60
                  : 15;
            cooldowns.set(model, {
              until: Date.now() + seconds * 1000,
              rateLimited: response.status === 429,
            });
            await response.body?.cancel();
            continue;
          }
          const body = await readResponse(response);
          // A free slug must never silently resolve to a paid or unreviewed model.
          // OpenRouter may report the underlying model ID without :free.
          if (
            ![model, model.replace(/:free$/, "")].includes(body.model) ||
            body.error
          )
            continue;
          const message = body.choices?.[0]?.message;
          const result = validate(message);
          const offered = new Set(tools.map((t) => t.function.name));
          if (result.some((call) => !offered.has(call.name)))
            throw new Error("Model requested an unoffered tool");
          cooldowns.delete(model);
          return {
            model,
            message: {
              role: "assistant",
              content: message.content || null,
              tool_calls: message.tool_calls,
            },
            result,
          };
        } catch (error) {
          if (error instanceof AssistantError) throw error;
          if (signal.aborted) throw signal.reason;
          cooldowns.set(model, {
            until: Date.now() + 15_000,
            rateLimited: false,
          });
          // Bounded fallback covers network failures, timeouts and malformed tool calls.
        }
      }
      throw new AssistantError(
        rateLimited ? "AI_RATE_LIMIT" : "AI_UNAVAILABLE",
        rateLimited
          ? "The free AI request limit has been reached. Please try again later."
          : attempted
            ? "The approved free AI models are busy or unavailable. Please try again later."
            : "No approved free model is currently available. Contact your service provider.",
        rateLimited ? 429 : 503,
      );
    },
  };
}
