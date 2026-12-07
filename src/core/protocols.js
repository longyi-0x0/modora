export const OPENAI = "chat-completions";
export const ANTHROPIC = "anthropic-messages";
export const IMAGES = "openai-images";
export const RESPONSES = "openai-responses";
export const GEMINI = "gemini-generate-content";
export const PROVIDER_PROTOCOLS = [OPENAI, ANTHROPIC, RESPONSES, GEMINI];
export const MODEL_PROTOCOLS = [IMAGES, RESPONSES, GEMINI];
export const TASK_DEFAULTS = ["image", "generate"];
