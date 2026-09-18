import type { ProviderConfig } from "./api";
import { uid } from "../utils";

export type ProviderPreset = {
  name: string;
  baseUrl: string;
  models: string[];
  hint: string;
  /** 本地推理服务，通常不需要 API Key */
  localOnly?: boolean;
};

/** 常见厂商模板，全部走 OpenAI 兼容的 /chat/completions */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    models: ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "o3-mini"],
    hint: "官方接口，需要海外网络",
  },
  {
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    models: ["deepseek-chat", "deepseek-reasoner"],
    hint: "性价比高，reasoner 会返回思维链",
  },
  {
    name: "Moonshot Kimi",
    baseUrl: "https://api.moonshot.cn/v1",
    models: ["moonshot-v1-8k", "moonshot-v1-32k"],
    hint: "长文本与中文场景",
  },
  {
    name: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    models: ["glm-4-plus", "glm-4-air", "glm-4-flash"],
    hint: "glm-4-flash 有免费额度",
  },
  {
    name: "阿里云百炼（通义千问）",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen-plus", "qwen-max", "qwen-turbo"],
    hint: "使用兼容模式端点",
  },
  {
    name: "硅基流动 SiliconFlow",
    baseUrl: "https://api.siliconflow.cn/v1",
    models: ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen2.5-72B-Instruct"],
    hint: "聚合多家开源模型",
  },
  {
    name: "Ollama（本地）",
    baseUrl: "http://localhost:11434/v1",
    models: ["llama3.1", "qwen2.5-coder"],
    hint: "本地推理，通常无需 API Key",
    localOnly: true,
  },
  {
    name: "自定义",
    baseUrl: "",
    models: [],
    hint: "任何兼容 OpenAI 协议的端点",
  },
];

export function createProvider(name: string, baseUrl: string, models: string[]): ProviderConfig {
  return {
    id: uid("provider"),
    name,
    baseUrl,
    apiKey: "",
    models: [...models],
  };
}
