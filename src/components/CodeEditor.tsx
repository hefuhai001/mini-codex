import { memo, useEffect, useRef } from "react";
import { basicSetup } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { HighlightStyle, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { tags } from "@lezer/highlight";

type Props = {
  /** 用来猜语言的路径（文件名足够，语言包也主要按文件名匹配） */
  path: string;
  /** 初始内容。组件不做受控更新：换文件请由父组件改 key 重新挂载 */
  initialValue: string;
  readOnly?: boolean;
  onChange?: (value: string) => void;
  /** Ctrl/Cmd + S */
  onSave?: () => void;
};

/**
 * CodeMirror 6 编辑器。
 *
 * 刻意做成非受控组件：内容由 CodeMirror 自己持有，父组件只通过 `onChange` 拿值。
 * 如果把父组件的 state 每次按键都当 `initialValue` 传回来，编辑器会被反复重建，
 * 光标与撤销历史都会丢。要换文件就让 `key` 变化，重挂一个干净的实例。
 *
 * 配色不写死：全部引用 index.css 里的 `--color-*` 与 `--code-*` 变量，
 * 所以切换明暗主题时编辑器会跟着变，不需要重建。
 */
const CodeEditor = memo(function CodeEditor({
  path,
  initialValue,
  readOnly = false,
  onChange,
  onSave,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  /** 回调放 ref：编辑器只建一次，不能因为父组件换了函数就被重建 */
  const handlers = useRef({ onChange, onSave });
  handlers.current = { onChange, onSave };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    // 语言包异步加载完成后，用这个 compartment 热替换进去
    const language = new Compartment();

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initialValue,
        extensions: [
          basicSetup,
          editorTheme,
          highlighting,
          EditorView.lineWrapping,
          // 注意：不要指望 EditorState.lineSeparator 能保住行尾。
          // 实测 doc.toString() 恒定用 "\n" 拼行（Text 完全不看这个 facet），
          // 文档里存的也只有行内容、不含分隔符。
          // 所以行尾由父组件负责还原，这里只管编辑。
          ...(readOnly
            ? [EditorState.readOnly.of(true), EditorView.editable.of(false)]
            : []),
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                handlers.current.onSave?.();
                return true;
              },
            },
          ]),
          language.of([]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) handlers.current.onChange?.(update.state.doc.toString());
          }),
        ],
      }),
    });

    // @codemirror/language-data 里每个语言都是动态 import，Vite 会各自拆成 chunk，
    // 只有真正打开对应类型的文件时才下载
    let alive = true;
    const description = LanguageDescription.matchFilename(languages, path);
    if (description) {
      description
        .load()
        .then((support) => {
          if (alive) view.dispatch({ effects: language.reconfigure(support) });
        })
        .catch(() => {
          /* 语言包加载失败就退化成纯文本，不值得打断用户 */
        });
    }

    return () => {
      alive = false;
      view.destroy();
    };
  }, [path, initialValue, readOnly]);

  return <div ref={hostRef} className="h-full min-h-0 overflow-hidden" />;
});

/** 编辑器外壳配色，全部走主题变量 */
const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--color-panel)",
    color: "var(--color-fg)",
    fontSize: "11.5px",
  },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    lineHeight: "1.7",
    overflow: "auto",
  },
  ".cm-content": {
    padding: "8px 0",
    caretColor: "var(--color-brand)",
  },
  ".cm-gutters": {
    backgroundColor: "var(--color-panel)",
    color: "var(--color-dim)",
    border: "none",
    paddingRight: "2px",
  },
  ".cm-activeLine": {
    backgroundColor: "color-mix(in oklab, var(--color-elev) 55%, transparent)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--color-muted)",
  },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--color-brand)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "color-mix(in oklab, var(--color-brand) 30%, transparent)",
  },
  ".cm-selectionMatch": {
    backgroundColor: "color-mix(in oklab, var(--color-brand) 16%, transparent)",
  },
  ".cm-matchingBracket, .cm-nonmatchingBracket": {
    backgroundColor: "color-mix(in oklab, var(--color-brand) 24%, transparent)",
    outline: "none",
  },
  ".cm-foldPlaceholder": {
    backgroundColor: "var(--color-elev)",
    border: "none",
    color: "var(--color-muted)",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--color-elev)",
    border: "1px solid var(--color-line2)",
    borderRadius: "var(--radius-md)",
  },
  ".cm-panels": {
    backgroundColor: "var(--color-panel2)",
    color: "var(--color-fg)",
    border: "none",
  },
  ".cm-searchMatch": {
    backgroundColor: "color-mix(in oklab, var(--color-brand) 26%, transparent)",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "color-mix(in oklab, var(--color-brand) 45%, transparent)",
  },
});

/** 语法着色：复用 index.css 里已有的代码高亮变量，与 Markdown 代码块同一套色 */
const highlighting = syntaxHighlighting(
  HighlightStyle.define([
    {
      tag: [tags.comment, tags.lineComment, tags.blockComment],
      color: "var(--code-comment)",
      fontStyle: "italic",
    },
    {
      tag: [tags.keyword, tags.moduleKeyword, tags.controlKeyword, tags.operatorKeyword],
      color: "var(--code-keyword)",
    },
    {
      tag: [tags.string, tags.special(tags.string), tags.regexp],
      color: "var(--code-string)",
    },
    {
      tag: [tags.number, tags.bool, tags.null, tags.atom],
      color: "var(--code-number)",
    },
    {
      tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
      color: "var(--code-function)",
    },
    {
      tag: [tags.typeName, tags.className, tags.namespace, tags.standard(tags.name)],
      color: "var(--code-type)",
    },
    {
      tag: [tags.propertyName, tags.attributeName, tags.labelName],
      color: "var(--code-attr)",
    },
    {
      tag: [tags.variableName, tags.definition(tags.variableName)],
      color: "var(--code-variable)",
    },
    { tag: [tags.tagName, tags.angleBracket], color: "var(--code-tag)" },
    { tag: [tags.meta, tags.annotation, tags.documentMeta], color: "var(--code-meta)" },
    { tag: [tags.operator, tags.punctuation, tags.bracket], color: "var(--color-muted)" },
    { tag: tags.heading, color: "var(--code-keyword)", fontWeight: "600" },
    { tag: tags.link, color: "var(--code-function)", textDecoration: "underline" },
    { tag: tags.emphasis, fontStyle: "italic" },
    { tag: tags.strong, fontWeight: "600" },
    { tag: tags.invalid, color: "var(--code-variable)" },
  ]),
);

export default CodeEditor;
