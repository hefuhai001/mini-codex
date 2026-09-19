/** 漂浮在首屏四周的代码符号装饰（供 EmptyState 使用） */
export const FLOAT_SYMBOLS: {
  char: string;
  className: string;
  rotate: string;
  delay: string;
}[] = [
  { char: "</>", className: "left-[7%] top-[18%] text-brand/25", rotate: "-10deg", delay: "-1s" },
  { char: "{ }", className: "right-[9%] top-[24%] text-sky-500/25", rotate: "8deg", delay: "-2.6s" },
  { char: "✓", className: "left-[14%] bottom-[26%] text-emerald-500/25", rotate: "6deg", delay: "-4s" },
  { char: "~", className: "right-[13%] bottom-[32%] text-brand/20", rotate: "-6deg", delay: "-0.5s" },
  { char: "✦", className: "left-[42%] top-[4%] text-amber-400/40", rotate: "0deg", delay: "-3.2s" },
];
