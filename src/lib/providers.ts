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

/**
 * 常见厂商模板，全部走 OpenAI 兼容的 /chat/completions。
 * 模型更迭很快，这里按 2026-09 各厂商在架型号维护，过期后改这里即可。
 */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    models: ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"],
    hint: "官方接口，需要海外网络",
  },
  {
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    models: ["deepseek-flash", "deepseek-v4-pro"],
    hint: "V4.1 Flash 支持视觉与思维模式，性价比高",
  },
  {
    name: "Moonshot Kimi",
    baseUrl: "https://api.moonshot.cn/v1",
    models: ["kimi-k3", "kimi-k2.7-code", "kimi-k2.6"],
    hint: "K3 旗舰 1M 上下文，另有专用编码模型",
  },
  {
    name: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    models: ["glm-5.3", "glm-5.2", "glm-4.6"],
    hint: "GLM-5.3 旗舰，1M 上下文并强制深度思考",
  },
  {
    name: "阿里云百炼（通义千问）",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen3.8-max", "qwen3.8-flash", "qwen3.7-plus"],
    hint: "使用兼容模式端点",
  },
  {
    name: "硅基流动 SiliconFlow",
    baseUrl: "https://api.siliconflow.cn/v1",
    models: ["deepseek-ai/DeepSeek-V4-Pro", "zai-org/GLM-5.3", "Qwen/Qwen3.8-27B"],
    hint: "聚合多家开源模型",
  },
  {
    name: "Ollama（本地）",
    baseUrl: "http://localhost:11434/v1",
    models: ["qwen3-coder", "qwen3.5", "gemma4"],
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
