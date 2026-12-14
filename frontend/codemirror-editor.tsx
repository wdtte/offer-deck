// JSON adaptation of the @nteract/codemirror-editor shadcn registry component.
// https://nteract-elements.vercel.app/docs/editor/codemirror-editor
import * as React from "react";
import { json } from "@codemirror/lang-json";
import { linter } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { useCodeMirror } from "@uiw/react-codemirror";
import { githubDark, githubLight } from "@uiw/codemirror-theme-github";
import { parseRules } from "./rule-json";

const extensions = [
  json(),
  EditorView.lineWrapping,
  EditorView.contentAttributes.of({ "aria-label": "标题分类规则 JSON", spellcheck: "false" }),
  linter(
    (view) => {
      const { error } = parseRules(view.state.doc.toString());
      if (!error) return [];
      const from = Math.min(error.offset, view.state.doc.length);
      return [
        {
          from,
          to: Math.min(from + 1, view.state.doc.length),
          severity: "error",
          message: error.message,
        },
      ];
    },
    { delay: 200 },
  ),
];
const setup = { foldGutter: true, lineNumbers: true, highlightActiveLine: true, autocompletion: false };

export function CodeMirrorEditor({
  value,
  onValueChange,
}: {
  value: string;
  onValueChange: (v: string) => void;
}) {
  const host = React.useRef<HTMLDivElement>(null);
  const [dark, setDark] = React.useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  React.useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const change = () => setDark(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  const { setContainer } = useCodeMirror({
    value,
    onChange: onValueChange,
    extensions,
    basicSetup: setup,
    theme: dark ? githubDark : githubLight,
    height: "100%",
    indentWithTab: true,
  });
  React.useEffect(() => {
    setContainer(host.current);
  }, [setContainer]);
  return <div ref={host} className="rule-code" data-slot="code-editor" />;
}
