/**
 * 空状态下的引导文案。
 * 点击后会作为第一条消息真正发给模型，不是演示数据。
 */
export const SUGGESTIONS = [
  {
    title: "解释一段报错",
    prompt:
      "帮我解释这个报错的原因并给出修复方案：TypeError: Cannot read properties of undefined (reading 'map')",
    hint: "换成你自己的堆栈也行",
  },
  {
    title: "审查一段代码",
    prompt: "帮我审查下面这段代码，指出潜在问题并给出改进后的版本：\n\n",
    hint: "把代码粘贴到后面",
  },
  {
    title: "解释一个概念",
    prompt: "用通俗的方式解释一下 Rust 的所有权机制，并给一个能跑的最小例子。",
    hint: "技术概念讲解",
  },
  {
    title: "写单元测试",
    prompt: "帮我给下面这个函数写一组单元测试，覆盖边界情况：\n\n",
    hint: "粘贴函数定义",
  },
];
