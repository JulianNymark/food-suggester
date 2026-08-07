// The OpenRouter model id the agent uses. Centralized so both the LLM client
// (llm.ts) and the provider-list fetcher (providers.ts) can import it without
// creating a circular dependency between those two modules.
export const MODEL = "z-ai/glm-5.2";
