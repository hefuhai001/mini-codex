import { isValidElement, memo, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";
import { highlightCode } from "../lib/highlight";
import { isDesktop } from "../lib/api";
import { CheckIcon, CopyIcon } from "./Icons";

/** 递归取出 React 子节点里的纯文本，兼容字符串 / 数组 / 嵌套元素 */
function extractText(value: ReactNode): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(extractText).join("");
  if (isValidElement<{ children?: ReactNode }>(value)) return extractText(value.props.children);
  return "";
}

const LANGUAGE_PATTERN = /language-([\w+#.-]+)/;

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const html = useMemo(() => highlightCode(code, language), [code, language]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 剪贴板不可用时忽略 */
    }
  }

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-line bg-bg">
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="truncate font-mono text-[11px] text-muted">{language || "text"}</span>
        <button
          type="button"
          onClick={copy}
          title="复制代码"
          className="ml-auto grid size-6 place-items-center rounded-md text-dim transition hover:bg-elev hover:text-fg"
        >
          {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[12px] leading-[1.7]">
        {html ? (
          <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <code className="text-fg/85">{code}</code>
        )}
      </pre>
    </div>
  );
}

function MarkdownLink({ href, children }: { href?: string; children: ReactNode }) {
  return (
    <a
      href={href}
      title={href}
      onClick={(event) => {
        event.preventDefault();
        if (!href) return;
        // WebView 里直接导航会把整个应用顶掉，必须交给系统浏览器
        if (isDesktop()) {
          void openUrl(href).catch(() => {
            /* 打不开时静默失败，避免弹错误 */
          });
        } else {
          window.open(href, "_blank", "noopener,noreferrer");
        }
      }}
    >
      {children}
    </a>
  );
}

const components: Components = {
  /**
   * 代码块统一由 pre 接管：这里能直接拿到 <code> 的 className 和原始文本，
   * 比在 code 里靠「有没有换行」猜是不是块级更可靠。
   */
  pre({ children }) {
    const child = Array.isArray(children) ? children[0] : children;
    if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) {
      return <pre>{children}</pre>;
    }
    const language = LANGUAGE_PATTERN.exec(child.props.className ?? "")?.[1] ?? "";
    const code = extractText(child.props.children).replace(/\n$/, "");
    return <CodeBlock language={language} code={code} />;
  },

  // 走到这里的一定是行内代码（块级已在 pre 里消费掉），样式交给 index.css
  code({ children }) {
    return <code>{children}</code>;
  },

  a({ href, children }) {
    return <MarkdownLink href={href}>{children}</MarkdownLink>;
  },
};

/**
 * 助手回复的 markdown 渲染。
 * 没有启用 rehype-raw，所以消息里的原始 HTML 不会被渲染，不存在注入问题。
 */
const Markdown = memo(function Markdown({ content }: { content: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
      {content}
    </ReactMarkdown>
  );
});

export default Markdown;
