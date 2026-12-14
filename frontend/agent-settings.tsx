import * as React from "react";
import { RotateCcw, Save, Settings2, X } from "lucide-react";
import { z } from "zod";
import { Button } from "./button";
import { CodeMirrorEditor } from "./codemirror-editor";
import { emptyRules, exampleRules, formatRules, parseRules, type Rule } from "./rule-json";

import { definitions } from "./tool-definitions";
import { defaultPrompt, variables } from "./prompt";

const key = "offerDeck.system_prompt";
export const preferenceKey = "offerDeck.jobPreferences";
export function readPrompt() {
  return localStorage.getItem(key)?.trim() || defaultPrompt;
}

function Tools() {
  return (
    <section aria-label="可用工具">
      <h3>可用工具 · {Object.keys(definitions).length}</h3>
      {Object.entries(definitions).map(([name, def]) => {
        const schema = z.toJSONSchema(def.inputSchema, { io: "input" });
        return (
          <details key={name} open={name === "discover_jobs"}>
            <summary>
              <code>{name}</code>
            </summary>
            <p>{def.description}</p>
            <dl>
              {Object.entries(schema.properties ?? {}).map(([field, info]) => (
                <div key={field}>
                  <dt>
                    {field} {schema.required?.includes(field) && <small>必填</small>}
                  </dt>
                  <dd>{typeof info === "object" && info.description}</dd>
                </div>
              ))}
            </dl>
            {!Object.keys(schema.properties ?? {}).length && <p>无输入参数</p>}
            <p>返回 · {def.output}</p>
            <details>
              <summary>输入 JSON Schema</summary>
              <pre>{JSON.stringify(schema, null, 2)}</pre>
            </details>
          </details>
        );
      })}
    </section>
  );
}

const rulesCall = (op: string, p = {}) => (window as any).__TAURI__.core.invoke("call", { op, p });

export function AgentSettings({ count }: { count: number }) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const [saved, setSaved] = React.useState("");
  const [draft, edit] = React.useState("");
  const [preferences, setPreferences] = React.useState("");
  const [original, setOriginal] = React.useState("");
  const [error, warn] = React.useState("");
  const [rules, editRules] = React.useState(emptyRules);
  const [legacy, setLegacy] = React.useState<(Rule & { name: string })[]>([]);
  const [initialRules, baseline] = React.useState(emptyRules);
  const [tab, setTab] = React.useState<"prompt" | "rules">("prompt");
  const [loading, setLoading] = React.useState(false);
  const parsed = React.useMemo(() => parseRules(rules), [rules]);
  const changedRules = initialRules !== rules;
  const diagnostic = parsed.error
    ? "第 " + rules.slice(0, parsed.error.offset).split("\n").length + " 行 · " + parsed.error.message
    : "";
  const dirty = draft !== saved || original !== preferences || changedRules;
  async function open() {
    setTab("prompt");
    setLoading(true);
    dialog.current?.showModal();
    try {
      const value = readPrompt();
      const prefs = localStorage.getItem(preferenceKey) || "";
      setPreferences(prefs);
      setOriginal(prefs);
      setSaved(value);
      edit(value);
      warn("");
      const config = await rulesCall("classification_rules");
      setLegacy(config.legacy ?? []);
      const values = formatRules(config.rules);
      baseline(values);
      editRules(values);
      setLoading(false);
    } catch (e) {
      warn("无法读取本机设置 " + String(e));
    }
  }
  async function save() {
    try {
      const value = draft.trim();
      if (!value) return;
      if (!parsed.rules) {
        setTab("rules");
        return;
      }
      if (changedRules) {
        setLoading(true);
        await rulesCall("save_classification_rules", { rules: parsed.rules });
        baseline(rules);
      }
      localStorage.setItem(preferenceKey, preferences.trim());
      setOriginal(preferences.trim());
      if (value === defaultPrompt) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      setSaved(value);
      edit(value);
      warn("");
      dialog.current?.close();
    } catch (e) {
      warn("保存失败 " + String(e));
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <Button variant="ghost" size="icon-sm" title="助手设置" aria-label="助手设置" onClick={open}>
        <Settings2 size={16} />
      </Button>
      <dialog
        ref={dialog}
        className="agent-settings"
        aria-label="助手设置"
        onCancel={(e) => {
          if (dirty && !confirm("放弃未保存的设置修改？")) e.preventDefault();
        }}
      >
        <header>
          <Settings2 size={18} />
          <strong>助手设置</strong>
          <Button
            variant="ghost"
            size="icon-sm"
            title="关闭"
            aria-label="关闭助手设置"
            onClick={() => {
              if (!dirty || confirm("放弃未保存的设置修改？")) dialog.current?.close();
            }}
          >
            <X size={16} />
          </Button>
        </header>
        <div className="agent-columns">
          <section>
            <div className="mb-3 flex gap-1">
              <Button
                size="sm"
                variant={tab === "prompt" ? "secondary" : "ghost"}
                onClick={() => setTab("prompt")}
              >
                提示词与偏好
              </Button>
              <Button
                size="sm"
                variant={tab === "rules" ? "secondary" : "ghost"}
                onClick={() => setTab("rules")}
              >
                标题分类
              </Button>
            </div>
            {tab === "rules" ? (
              loading ? (
                <p>正在处理规则…</p>
              ) : (
                <>
                  <div className="rule-tools">
                    <label>
                      分类规则 <code>JSON</code>
                    </label>
                    {parsed.rules && !parsed.rules.include.length && !parsed.rules.exclude.length && (
                      <Button size="sm" variant="outline" onClick={() => editRules(exampleRules)}>
                        插入示例
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!parsed.rules}
                      onClick={() => parsed.rules && editRules(formatRules(parsed.rules))}
                    >
                      格式化
                    </Button>
                  </div>
                  {legacy.length > 0 && (
                    <select
                      aria-label="导入旧规则"
                      value=""
                      onChange={(e) => {
                        const row = legacy[Number(e.target.value)];
                        editRules(formatRules({ include: row.include, exclude: row.exclude }));
                      }}
                    >
                      <option value="" disabled>
                        从旧规则导入…
                      </option>
                      {legacy.map((row, i) => (
                        <option value={i} key={row.name}>
                          {row.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <CodeMirrorEditor value={rules} onValueChange={editRules} />
                  <p>include 任一匹配即可，留空表示全部。exclude 优先排除。</p>
                  <p>
                    <code>*</code> 任意长度，<code>?</code> 单个字符，<code>[初高]</code> 二选一，
                    <code>[0-9]</code> 范围，<code>[^0-9]</code> 非数字。用 <code>[*]</code> 和{" "}
                    <code>[?]</code> 匹配符号本身。
                  </p>
                </>
              )
            ) : (
              <>
                <h3>
                  <label htmlFor="agent-system">系统提示词</label> <code>system_prompt</code>
                </h3>
                <textarea
                  id="agent-system"
                  spellCheck={false}
                  value={draft}
                  onChange={(e) => edit(e.target.value)}
                />
                <p>点击插入变量 · 当前候选 {count} 个</p>
                <div className="flex flex-wrap gap-1">
                  {variables.map((v) => (
                    <Button
                      size="sm"
                      variant="outline"
                      key={v}
                      onClick={() => {
                        const el = document.getElementById("agent-system") as HTMLTextAreaElement;
                        const token = "{{" + v + "}}",
                          start = el.selectionStart;
                        edit(draft.slice(0, start) + token + draft.slice(el.selectionEnd));
                        requestAnimationFrame(() => {
                          el.focus();
                          el.setSelectionRange(start + token.length, start + token.length);
                        });
                      }}
                    >
                      {"{{" + v + "}}"}
                    </Button>
                  ))}
                </div>
                <p>
                  <label htmlFor="job-prefs">求职偏好 · 随变量发送到模型，请勿填写密钥</label>
                </p>
                <textarea
                  id="job-prefs"
                  className="rounded-md border p-2"
                  rows={3}
                  maxLength={2000}
                  placeholder="如杭州、每天 3 个、薪资优先"
                  value={preferences}
                  onChange={(e) => setPreferences(e.target.value)}
                />
              </>
            )}
          </section>
          <Tools />
        </div>
        <footer>
          {tab === "rules" ? (
            <Button
              variant="ghost"
              disabled={!changedRules || loading}
              onClick={() => {
                editRules(initialRules);
                warn("");
              }}
            >
              <RotateCcw size={14} />
              还原规则
            </Button>
          ) : (
            <Button
              variant="ghost"
              disabled={draft === defaultPrompt}
              onClick={() => edit(defaultPrompt)}
            >
              <RotateCcw size={14} />
              恢复默认提示词
            </Button>
          )}
          <small role="alert">{diagnostic || error || (!draft.trim() && "提示词不能为空")}</small>
          <small>{dirty ? "未保存" : "全局设置"}</small>
          <Button disabled={loading || !dirty || !draft.trim() || !!diagnostic} onClick={save}>
            <Save size={14} />
            保存
          </Button>
        </footer>
      </dialog>
    </>
  );
}
