import { parseTree, type ParseError } from "jsonc-parser";

export type Rule = { include: string[]; exclude: string[] };
type RuleDocument =
  { rules: Rule; error?: undefined } | { rules?: undefined; error: { offset: number; message: string } };

export const formatRules = (rules: Rule) => JSON.stringify({ rules }, null, 2);
export const emptyRules = formatRules({ include: [], exclude: [] });
export const exampleRules = formatRules({ include: ["*工程师*"], exclude: ["*老师", "*顾问"] });

// Keep the syntax tree so duplicate fields are diagnosed rather than silently overwritten.
export function parseRules(text: string): RuleDocument {
  const invalid = (offset: number, message: string) => ({ error: { offset, message } });
  const errors: ParseError[] = [];
  let root;
  try {
    root = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false });
  } catch {
    return invalid(0, "JSON 嵌套过深，请检查括号");
  }
  if (errors.length) return invalid(errors[0].offset, "JSON 语法错误，请检查双引号、逗号和括号");
  const pair = root?.children?.[0]?.children;
  if (
    root?.type !== "object" ||
    root.children?.length !== 1 ||
    pair?.[0].value !== "rules" ||
    pair[1].type !== "object"
  )
    return invalid(0, '最外层只能包含一个 "rules" 对象');
  const rules: Rule = { include: [], exclude: [] };
  const seen = new Set<string>();
  for (const field of pair[1].children ?? []) {
    const [k, list] = field.children!;
    const kind: string = k.value;
    if (kind !== "include" && kind !== "exclude")
      return invalid(k.offset, "只支持 include 和 exclude 字段");
    if (seen.has(kind)) return invalid(k.offset, "字段重复 · " + kind);
    seen.add(kind);
    if (list.type !== "array") return invalid(list.offset, kind + " 必须是字符串数组");
    for (const item of list.children ?? []) {
      if (item.type !== "string") return invalid(item.offset, "每个模式都必须是字符串");
      const pattern: string = item.value.trim();
      if (!pattern || Array.from(pattern).length > 80 || pattern.includes("\0"))
        return invalid(item.offset, "每个模式须为 1 至 80 个有效字符");
      if (rules[kind].length === 30) return invalid(item.offset, kind + " 最多包含 30 个模式");
      for (let i = pattern.indexOf("["); i !== -1; i = pattern.indexOf("[", i + 1)) {
        const start = i + (pattern[i + 1] === "^" ? 2 : 1);
        i = pattern.indexOf("]", start + 1);
        if (i < 0) return invalid(item.offset, "字符集合需要闭合，例如 [0-9]。匹配左方括号请写 [[]");
      }
      rules[kind].push(pattern);
    }
  }
  if (seen.size !== 2)
    return invalid(pair[1].offset, "请提供 include 和 exclude 数组，没有条件时填写 []");
  return { rules };
}
