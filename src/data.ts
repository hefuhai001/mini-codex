export type Suggestion = {
  title: string;
  prompt: string;
  hint: string;
  /** 卡片右上角的分类标签，纯展示用 */
  tag: string;
};

/**
 * 空状态下的引导文案。
 * 点击后会作为第一条消息真正发给模型，不是演示数据。
 */
export const SUGGESTIONS: Suggestion[] = [
];
