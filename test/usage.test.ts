import { describe, expect, it } from "vitest";
import { readUsage } from "../src/usage.js";

const counts = (service: string, usage: unknown, model = "m") => {
  const [r] = readUsage(service, model, usage);
  return { ...Object.fromEntries(r!.usage.map((q) => [q.metric, Number(q.quantity)])), ...(r!.missing ? { missing: r!.missing } : {}), ...(r!.cost === undefined ? {} : { cost: r!.cost }) };
};

describe("a usage object on its own", () => {
  it("takes cached tokens out of the input where the provider counts them in", () => {
    const usage = { prompt_tokens: 1200, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 1024 } };
    const read = { input_uncached_tokens: 176, input_cache_read_tokens: 1024, output_tokens: 80 };
    expect(counts("openai", usage)).toEqual(read);
    expect(counts("groq", usage)).toEqual(read);
    expect(counts("anthropic", { input_tokens: 176, output_tokens: 80, cache_read_input_tokens: 1024 })).toEqual(read);
  });

  it("reads Google's names in both spellings", () => {
    const read = { input_uncached_tokens: 1200, output_tokens: 120 };
    expect(counts("google", { promptTokenCount: 1200, candidatesTokenCount: 80, thoughtsTokenCount: 40 })).toEqual(read);
    expect(counts("google", { prompt_token_count: 1200, candidates_token_count: 80, thoughts_token_count: 40 })).toEqual(read);
  });

  it("records what the provider says a call cost instead of tokens", () => {
    expect(counts("openrouter", { prompt_tokens: 1200, completion_tokens: 80, cost: 0.0021 })).toEqual({ cost: 0.0021 });
  });

  it("never turns what it can't read into zero", () => {
    for (const usage of [null, undefined, {}, [], "12", 12, { tokens: 5 }]) {
      expect(counts("openai", usage)).toEqual({ missing: "no_usage_in_response" });
      expect(counts("anthropic", usage)).toEqual({ missing: "no_usage_in_response" });
    }
    expect(counts("openai", { input_tokens: 10, output_tokens: 5, output_tokens_details: { image_tokens: 5 } })).toEqual({ missing: "unsupported_endpoint" });
  });

  it("leaves an account number in a cloud's model name out", () => {
    expect(readUsage("aws-bedrock", "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.amazon.nova-lite-v1:0", { inputTokens: 1, outputTokens: 1 })[0]!.modelId).not.toContain("123456789012");
  });
});
