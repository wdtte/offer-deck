import * as React from "react";
import {
  RotateCcw,
  Save,
  Settings2,
  SlidersHorizontal,
  Tags,
  Wrench,
  X,
} from "lucide-react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { FieldGroup, Field, FieldLabel, FieldDescription } from "@/components/ui/field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogClose,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Accordion,
  AccordionItem,
  AccordionContent,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import { Confirm, Choice } from "./shared";
import { ModelPreferences } from "./preferences";
import { call as rulesCall, native } from "./desktop";
import { CodeMirrorEditor } from "./codemirror-editor";
import { emptyRules, exampleRules, formatRules, parseRules, type Rule } from "./rule-json";

import { definitions } from "./tool-definitions";
import { defaultPrompt, variables } from "./prompt";

const categories = [
  { id: "prompt", label: "提示词与偏好", icon: SlidersHorizontal },
  { id: "profile", label: "模型与简介", icon: Settings2 },
  { id: "rules", label: "标题分类", icon: Tags },
  { id: "tools", label: "工具", icon: Wrench },
];
const key = "offerDeck.system_prompt";
export const preferenceKey = "offerDeck.jobPreferences";
export function readPrompt() {
  return localStorage.getItem(key)?.trim() || defaultPrompt;
}

export function AgentSettings({ count }: { count: number }) {
  React.useEffect(() => {
    if (native) {
      rulesCall("set_greeting_prompt", { prompt: localStorage.planTemplate || "" })
        .catch(() => console.warn("扩展招呼模板同步失败"));
    }
  }, []);
  const [visible, show] = React.useState(false);
  const [discard, ask] = React.useState(false);
  const [config, update] = React.useState<any>(null);
  const [modified, mark] = React.useState(false);
  const [processing, processPDF] = React.useState(false);
  function close() {
    show(false);
    update(null);
    mark(false);
  }
  const [order, sort] = React.useState("");
  const [template, changeTemplate] = React.useState("");
  const [saved, setSaved] = React.useState("");
  const [draft, edit] = React.useState("");
  const [preferences, setPreferences] = React.useState("");
  const [original, setOriginal] = React.useState("");
  const [error, warn] = React.useState("");
  const [rules, editRules] = React.useState(emptyRules);
  const [legacy, setLegacy] = React.useState<(Rule & { name: string })[]>([]);
  const [initialRules, baseline] = React.useState(emptyRules);
  const [tab, setTab] = React.useState("prompt");
  const [loading, setLoading] = React.useState(false);
  const parsed = React.useMemo(() => parseRules(rules), [rules]);
  const changedRules = initialRules !== rules;
  const diagnostic = parsed.error
    ? "第 " +
      rules.slice(0, parsed.error.offset).split("\n").length +
      " 行 · " +
      parsed.error.message
    : "";
  const dirty = order !== (localStorage.planOrder || "") || template !== (localStorage.planTemplate || "") || modified || draft !== saved || original !== preferences || changedRules;
  async function open() {
    setTab("prompt");
    setLoading(true);
    show(true);
    try {
      const value = readPrompt();
      sort(localStorage.planOrder || "");
      changeTemplate(localStorage.planTemplate || "");
      const prefs = localStorage.getItem(preferenceKey) || "";
      setPreferences(prefs);
      setOriginal(prefs);
      setSaved(value);
      edit(value);
      warn("");
      const [config, settings] = await Promise.all([
        rulesCall("classification_rules"),
        rulesCall("settings"),
      ]);
      update({ ...settings, profile: localStorage.profile || "", key: "" });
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
      setLoading(true);
      if (modified) {
        const { profile, ...settings } = config;
        await rulesCall("configure", settings);
        localStorage.profile = profile;
        mark(false);
      }
      if (changedRules) {
        setLoading(true);
        await rulesCall("save_classification_rules", { rules: parsed.rules });
        baseline(rules);
      }
      if (native) await rulesCall("set_greeting_prompt", { prompt: template.trim() });
      localStorage.planOrder = order.trim();
      localStorage.planTemplate = template.trim();
      localStorage.setItem(preferenceKey, preferences.trim());
      setOriginal(preferences.trim());
      if (value === defaultPrompt) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      setSaved(value);
      edit(value);
      warn("");
      close();
    } catch (e) {
      warn("保存失败 " + String(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog
      open={visible}
      onOpenChange={(v) => {
        if (v) open();
        else if (!processing && (!loading || !config)) dirty ? ask(true) : close();
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="lg"
          variant="secondary"
          className="rounded-full px-3.5 dark:shadow-md has-data-[icon=inline-start]:pl-3.5 @max-[300px]:size-9 @max-[300px]:px-0 @max-[300px]:has-data-[icon=inline-start]:pl-0"
        >
          <Settings2 data-icon="inline-start" />
          <span className="@max-[300px]:sr-only">Config</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className="h-[min(90dvh,600px)] w-[calc(100%-2rem)] max-w-[800px] grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden rounded-4xl p-0 sm:max-w-[800px]"
      >
        <DialogDescription className="sr-only">编辑求职助手的全局设置</DialogDescription>
        <Tabs
          value={tab}
          onValueChange={setTab}
          orientation="vertical"
          className="min-h-0 min-w-0 gap-0"
        >
          <aside className="flex w-16 shrink-0 flex-col overflow-auto border-r min-[560px]:w-[28%]">
            <DialogTitle className="flex h-16 shrink-0 items-center px-4 min-[560px]:px-6 text-lg">
              设置
            </DialogTitle>
            <TabsList
              aria-label="设置分类"
              className="mx-2 w-auto gap-1 bg-transparent p-0 min-[560px]:mx-4"
            >
              {categories.map(({ id, label, icon: Icon }) => (
                <TabsTrigger
                  key={id}
                  value={id}
                  aria-label={label}
                  title={label}
                  className="h-9 flex-none gap-3 rounded-xl px-3 max-[559px]:group-data-vertical/tabs:justify-center"
                >
                  <Icon />
                  <span className="hidden min-[560px]:inline">{label}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </aside>
          <section className="flex min-h-0 min-w-0 flex-1 flex-col">
            <header className="flex h-16 shrink-0 items-center justify-between gap-2 px-4 min-[560px]:pl-6">
              <h2 className="text-lg font-semibold">
                {categories.find((item) => item.id === tab)?.label}
              </h2>
              <DialogClose asChild>
                <Button
                  size="icon-sm"
                  variant="secondary"
                  aria-label="关闭设置"
                  className="rounded-full"
                >
                  <X />
                </Button>
              </DialogClose>
            </header>
            <div key={tab} className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 min-[560px]:px-6">
              <TabsContent value="prompt">
                <FieldGroup className="gap-5">
                  <Field className="rounded-2xl bg-muted p-4">
                    <FieldLabel htmlFor="job-prefs">求职偏好</FieldLabel>
                    <Textarea
                      id="job-prefs"
                      className="max-h-40"
                      placeholder="例如，杭州，月薪 25K 起，优先远程"
                      maxLength={2000}
                      value={preferences}
                      onChange={(e) => setPreferences(e.target.value)}
                    />
                    <FieldDescription>偏好会随提示词发送给模型，请勿填写密钥。</FieldDescription>
                  </Field>
                  <Field className="rounded-2xl bg-muted p-4">
                    <FieldLabel htmlFor="agent-system">系统提示词</FieldLabel>
                    <Textarea
                      className="h-40 field-sizing-fixed"
                      id="agent-system"
                      spellCheck={false}
                      value={draft}
                      onChange={(e) => edit(e.target.value)}
                    />
                    <FieldDescription>插入变量 · 当前候选 {count} 个</FieldDescription>
                    <div className="flex flex-wrap gap-1">
                      {variables.map((v) => (
                        <Button
                          size="sm"
                          variant="outline"
                          key={v}
                          onClick={() => {
                            const el = document.getElementById(
                              "agent-system",
                            ) as HTMLTextAreaElement;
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
                  </Field>
                </FieldGroup>
              </TabsContent>
              {config && (
                <TabsContent value="profile">
                  <ModelPreferences
                    config={config}
                    processing={processing}
                    setProcessing={processPDF}
                    change={(patch) => {
                      mark(true);
                      update((prev: any) => ({ ...prev, ...patch }));
                    }}
                  />
                </TabsContent>
              )}
              <TabsContent value="rules">
                <FieldGroup>
                  <Field className="rounded-2xl bg-muted p-4">
                    <div className="flex flex-wrap gap-2">
                      {legacy.length > 0 && (
                        <Choice
                          label="导入旧规则"
                          value=""
                          options={{
                            "": "导入旧规则",
                            ...Object.fromEntries(legacy.map((r, i) => [i, r.name])),
                          }}
                          onChange={(v) => {
                            if (v) {
                              const { include, exclude } = legacy[Number(v)];
                              editRules(formatRules({ include, exclude }));
                            }
                          }}
                        />
                      )}
                      {parsed.rules &&
                        !parsed.rules.include.length &&
                        !parsed.rules.exclude.length && (
                          <Button variant="outline" onClick={() => editRules(exampleRules)}>
                            插入示例
                          </Button>
                        )}
                      <Button
                        variant="outline"
                        disabled={!parsed.rules}
                        onClick={() => editRules(formatRules(parsed.rules!))}
                      >
                        格式化
                      </Button>
                    </div>
                    <CodeMirrorEditor value={rules} onValueChange={editRules} />
                    <FieldDescription>
                      include 匹配任一规则即可，留空表示全部。exclude 优先排除。支持 *、? 和 [0-9]。
                    </FieldDescription>
                  </Field>
                </FieldGroup>
              </TabsContent>
              <TabsContent value="tools" className="rounded-2xl bg-muted px-4">
                <Accordion type="single" collapsible>
                  {Object.entries(definitions).map(([name, def]) => (
                    <AccordionItem key={name} value={name}>
                      <AccordionTrigger>{name}</AccordionTrigger>
                      <AccordionContent className="flex flex-col gap-2">
                        <p>{def.description}</p>
                        {name === "create_apply_plan" && <Field>
                          <FieldLabel htmlFor="plan-order">岗位排序规则</FieldLabel>
                          <Textarea id="plan-order" value={order} onChange={e=>sort(e.target.value)} maxLength={2000}
                            placeholder="优先北京的 Java 后端岗位，同等匹配时按招聘者活跃度排序" />
                        </Field>}
                        {name === "application_plan" && <Field>
                          <FieldLabel htmlFor="plan-template">专属招呼模板</FieldLabel>
                          <Textarea id="plan-template" value={template} onChange={e=>changeTemplate(e.target.value)} maxLength={2000}
                            placeholder="先称呼招聘者，再结合岗位写一段相关项目经验，控制在 80 字内" />
                        </Field>}
                        <p>返回 · {def.output}</p>
                        <CodeBlock>
                          <CodeBlockContent wrap>
                            {JSON.stringify(
                              z.toJSONSchema(def.inputSchema, { io: "input" }),
                              null,
                              2,
                            )}
                          </CodeBlockContent>
                        </CodeBlock>
                      </AccordionContent>
                    </AccordionItem>
                  ))}
                </Accordion>
              </TabsContent>
            </div>
            {(diagnostic || error || !draft.trim()) && (
              <Alert variant="destructive">
                <AlertDescription>{diagnostic || error || "提示词不能为空"}</AlertDescription>
              </Alert>
            )}
            <DialogFooter className="mx-0 mb-0 shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-t bg-transparent px-3 py-3 min-[560px]:px-6">
              {tab === "prompt" && (
                <Button
                  variant="ghost"
                  disabled={draft === defaultPrompt}
                  onClick={() => edit(defaultPrompt)}
                >
                  <RotateCcw data-icon="inline-start" />
                  恢复默认提示词
                </Button>
              )}
              {tab === "rules" && (
                <Button
                  variant="ghost"
                  disabled={!changedRules}
                  onClick={() => editRules(initialRules)}
                >
                  还原规则
                </Button>
              )}
              <Button
                disabled={loading || processing || !dirty || !draft.trim() || !!diagnostic}
                onClick={save}
              >
                <Save data-icon="inline-start" />
                保存
              </Button>
            </DialogFooter>
          </section>
        </Tabs>
        <Confirm
          open={discard}
          onOpenChange={ask}
          title="放弃未保存的设置？"
          description="本次修改将丢失。"
          action="放弃"
          onConfirm={close}
        />
      </DialogContent>
    </Dialog>
  );
}
