import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assistantConfig,
  createOpenRouter,
  defaultModels,
} from "../server/ai/openrouter.js";
import { toolDefinitions, validateCalls } from "../server/ai/tools.js";

const model = defaultModels[0],
  backup = defaultModels[1];
const catalog = (ids = [model, backup]) => ({
  data: ids.map((id) => ({
    id,
    pricing: { prompt: "0", completion: "0" },
    supported_parameters: [
      "tools",
      "tool_choice",
      ...(id === model ? ["max_tokens", "reasoning"] : []),
    ],
  })),
});
const reply = (id, text = "Ready") => ({
  model: id,
  choices: [
    {
      message: {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call1",
            type: "function",
            function: { name: "respond", arguments: JSON.stringify({ text }) },
          },
        ],
      },
    },
  ],
});
const run = (client, options = {}) =>
  client.complete({
    messages: [],
    tools: toolDefinitions({ role: "OWNER" }),
    signal: AbortSignal.timeout(3000),
    reserve: async () => {},
    validate: validateCalls,
    ...options,
  });
const config = () => assistantConfig({ OPENROUTER_API_KEY: "test-secret" });

test("configuration rejects paid, random-router and unreviewed free models", () => {
  for (const id of [
    "openrouter/free",
    "openai/gpt-5",
    "nvidia/nemotron-3-ultra-550b-a55b:free",
  ])
    assert.equal(
      assistantConfig({ OPENROUTER_API_KEY: "secret", OPENROUTER_MODELS: id })
        .enabled,
      false,
    );
  assert.equal(assistantConfig({}).enabled, false);
  assert.equal(
    assistantConfig({ OPENROUTER_API_KEY: "secret", AI_ENABLED: "false" })
      .enabled,
    false,
  );
});
test("fallback keeps zero pricing, host restrictions and privacy rules; constrained models omit unsupported parameters", async () => {
  const requests = [];
  const client = createOpenRouter({
    config: config(),
    fetchImpl: async (url, options) => {
      if (url.endsWith("/models")) return Response.json(catalog());
      const body = JSON.parse(options.body);
      requests.push(body);
      return body.model === model
        ? new Response("busy", { status: 503 })
        : Response.json(reply(backup.replace(":free", "")));
    },
  });
  assert.equal((await run(client)).model, backup);
  assert.equal(requests.length, 2);
  for (const body of requests) {
    assert.equal(body.provider.zdr, true);
    assert.equal(body.provider.data_collection, "deny");
    assert.equal(body.provider.allow_fallbacks, false);
    assert.equal(body.provider.require_parameters, true);
    assert.deepEqual(body.provider.max_price, {
      prompt: 0,
      completion: 0,
      request: 0,
    });
    assert.equal(body.tool_choice, "required");
  }
  assert.equal(requests[0].max_tokens, 2400);
  assert.equal(requests[1].max_tokens, undefined);
  assert.deepEqual(requests[1].provider.only, ["scaledown"]);
});
test("catalog pricing changes prevent a formerly free model from receiving requests", async () => {
  let attempted = false;
  const info = catalog([model]);
  info.data[0].pricing.completion = "0.01";
  const client = createOpenRouter({
    config: config(),
    fetchImpl: async (url) => {
      if (url.endsWith("/models")) return Response.json(info);
      attempted = true;
      throw new Error("must not request");
    },
  });
  await assert.rejects(run(client), (e) => e.code === "AI_UNAVAILABLE");
  assert.equal(attempted, false);
});

test("the public catalog can exceed inference output limits without breaking model discovery", async () => {
  const info = catalog([model]);
  info.data[0].description = "x".repeat(550_000);
  const client = createOpenRouter({
    config: config(),
    fetchImpl: async (url) =>
      Response.json(url.endsWith("/models") ? info : reply(model)),
  });
  assert.equal((await run(client)).model, model);
});
test("malformed or unknown tools fall back before execution", async () => {
  const client = createOpenRouter({
    config: config(),
    fetchImpl: async (url, options) => {
      if (url.endsWith("/models")) return Response.json(catalog());
      const id = JSON.parse(options.body).model,
        body = reply(id);
      if (id === model)
        body.choices[0].message.tool_calls[0].function.name = "run_sql";
      return Response.json(body);
    },
  });
  assert.equal((await run(client)).model, backup);
});

test("a temporarily rate-limited primary is skipped for later questions without consuming another request", async () => {
  const requests = [];
  const client = createOpenRouter({
    config: config(),
    fetchImpl: async (url, options) => {
      if (url.endsWith("/models")) return Response.json(catalog());
      const id = JSON.parse(options.body).model;
      requests.push(id);
      return id === model
        ? new Response("", { status: 429, headers: { "Retry-After": "60" } })
        : Response.json(reply(backup));
    },
  });
  await run(client);
  await run(client);
  assert.deepEqual(requests, [model, backup, backup]);
});
test("key rejection stops fallbacks and does not expose upstream secrets", async () => {
  let count = 0;
  const client = createOpenRouter({
    config: config(),
    fetchImpl: async (url) => {
      if (url.endsWith("/models")) return Response.json(catalog());
      count++;
      return new Response("test-secret private details", { status: 401 });
    },
  });
  await assert.rejects(
    run(client),
    (e) => e.code === "AI_KEY_REJECTED" && !e.message.includes("test-secret"),
  );
  assert.equal(count, 1);
});

test("answer-only completion rejects new lookups even when they are otherwise valid tools", async () => {
  let requests = 0;
  const client = createOpenRouter({
    config: config(),
    fetchImpl: async (url) => {
      if (url.endsWith("/models")) return Response.json(catalog());
      requests++;
      const body = reply(requests === 1 ? model : backup);
      if (requests === 1)
        body.choices[0].message.tool_calls[0].function = {
          name: "inventory_summary",
          arguments: "{}",
        };
      return Response.json(body);
    },
  });
  const result = await run(client, {
    tools: toolDefinitions({ role: "OWNER" }).filter(
      (t) => t.function.name === "respond",
    ),
  });
  assert.equal(result.result[0].name, "respond");
  assert.equal(requests, 2);
});
test("account rate limits and catalog outages fail without relaxing host or privacy filters", async () => {
  const limited = createOpenRouter({
    config: config(),
    fetchImpl: async (url) =>
      url.endsWith("/models")
        ? Response.json(catalog())
        : new Response("", { status: 429 }),
  });
  await assert.rejects(
    run(limited),
    (e) => e.code === "AI_RATE_LIMIT" && e.status === 429,
  );
  const offline = createOpenRouter({
    config: config(),
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  await assert.rejects(
    run(offline),
    (e) => e.code === "AI_CATALOG_UNAVAILABLE",
  );
});
