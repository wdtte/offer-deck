import * as React from "react";
import { RotateCcw, Save, Settings2, X } from "lucide-react";
import { z } from "zod";
import { Button } from "./button";

const defaultPrompt = "你是求职助手，简短中文回答。发现、采集、BOSS搜索或看推荐用 discover_jobs。指定岗位方向用作采集关键词，例如发现运营岗位传 query=运营。先执行再回复，报告已同步数（含更新）和可申请数，不能推断新增数或匹配数，不追问可选条件。用户明确要求筛选已有岗位才用 search_jobs，无限制传空数组。每轮只查一次，失败说明原因，不自动换来源。用户在结果页手动勾选确认候选。仅用户明确要求为已确认候选写文案或制定计划时调用 application_plan，处理全部候选。只能预览，不能授权、发送或代替确认。";
const key = "offerDeck.system_prompt";

function readPrompt() {
  return localStorage.getItem(key)?.trim() || defaultPrompt;
}

const context = (count: number) => "当前候选数 " + count;

export function systemPrompt(count: number) {
  return readPrompt() + "\n要求标记忽略时只调用 search_jobs，action 传 ignore，待忽略岗位名放 titles，禁止放入 exclude。等待用户提交，以核验结果回复，取消或无匹配不得声称已忽略。\n" + context(count);
}

export const filters = z.object({
  titles: z.array(z.string()).describe("岗位名称关键词，任一匹配"),
  cities: z.array(z.string()).describe("城市，任一匹配"),
  keywords: z.array(z.string()).describe("岗位、公司、经验、JD 中必须全部包含"),
  exclude: z.array(z.string()).describe("排除包含任一关键词的岗位"),
  minK: z.number().nullable().describe("最低月薪下限，单位千元，无要求为 null"),
});

export const definitions = {
  discover_jobs: {
    description: "通过 Chrome 采集一批 BOSS 岗位入库，展示本批可申请岗位，不做本地条件筛选。",
    inputSchema: z.object({
      query: z.string().trim().max(80).describe("指定方向传岗位关键词，如运营。默认推荐列表传空字符串，不含城市、薪资或个人信息"),
      city: z.string().trim().max(24).describe("单个城市简称，未指定或推荐列表传空字符串"),
    }),
  },
  search_jobs: {
    description: "查询并展示本地岗位。标记忽略选 ignore，等待用户勾选提交，再核验。",
    inputSchema: filters.extend({action:z.enum(["search","ignore"]).optional().describe("普通查询或待忽略确认")}),
  },
  application_plan: {
    description: "为全部已确认候选补写空白文案",
    inputSchema: z.object({}),
  },
};

const outputs = {
  discover_jobs: "已同步数、可申请数、来源",
  search_jobs: "匹配数，忽略操作另返回提交及核验结果",
  application_plan: "候选文案生成统计",
};

function Tools() {
  return <section aria-label="可用工具">
    <h3>可用工具 · {Object.keys(definitions).length}</h3>
    {Object.entries(definitions).map(([name, def]) => {
      const schema = z.toJSONSchema(def.inputSchema, { io: "input" });
      return <details key={name} open={name === "discover_jobs"}>
        <summary><code>{name}</code></summary>
        <p>{def.description}</p>
        <dl>
          {Object.entries(schema.properties ?? {}).map(([field, info]) =>
            <div key={field}>
              <dt>{field} {schema.required?.includes(field) && <small>必填</small>}</dt>
              <dd>{typeof info === "object" && info.description}</dd>
            </div>)}
        </dl>
        {!Object.keys(schema.properties ?? {}).length && <p>无输入参数</p>}
        <p>返回 · {outputs[name as keyof typeof outputs]}</p>
        <details><summary>输入 JSON Schema</summary>
          <pre>{JSON.stringify(schema, null, 2)}</pre>
        </details>
      </details>;
    })}
  </section>;
}

export function AgentSettings({count}: {count: number}) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const [saved, setSaved] = React.useState("");
  const [draft, edit] = React.useState("");
  const [error, warn] = React.useState("");
  const dirty = draft !== saved;
  function open() {
    try {
      const value = readPrompt();
      setSaved(value);
      edit(value);
      warn("");
    } catch {
      warn("无法读取本机设置，请检查存储权限");
    }
    dialog.current?.showModal();
  }
  function save() {
    try {
      const value = draft.trim();
      if (!value) return;
      if (value === defaultPrompt) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      setSaved(value);
      edit(value);
      warn("");
      dialog.current?.close();
    } catch {
      warn("保存失败，请检查本机存储空间和权限");
    }
  }
  return <>
    <Button variant="ghost" size="icon-sm" title="助手设置" aria-label="助手设置" onClick={open}>
      <Settings2 size={16}/>
    </Button>
    <dialog ref={dialog} className="agent-settings" aria-label="助手设置"
      onCancel={e => { if (dirty && !confirm("放弃未保存的提示词修改？")) e.preventDefault(); }}>
      <header>
        <Settings2 size={18}/><strong>助手设置</strong>
        <Button variant="ghost" size="icon-sm" title="关闭" aria-label="关闭助手设置"
          onClick={() => { if (!dirty || confirm("放弃未保存的提示词修改？")) dialog.current?.close(); }}>
          <X size={16}/>
        </Button>
      </header>
      <div className="agent-columns">
        <section>
          <h3><label htmlFor="agent-system">系统提示词</label> <code>system_prompt</code></h3>
          <textarea id="agent-system" spellCheck={false} value={draft}
            onChange={e => edit(e.target.value)}/>
          <p>自动附加 · {context(count)}</p>
          <p role="alert">{error || (!draft.trim() && "提示词不能为空")}</p>
        </section>
        <Tools/>
      </div>
      <footer>
        <Button variant="ghost" disabled={draft === defaultPrompt} onClick={()=>edit(defaultPrompt)}>
          <RotateCcw size={14}/>恢复默认
        </Button>
        <small>{dirty ? "未保存" : "全局设置"}</small>
        <Button disabled={!dirty || !draft.trim()} onClick={save}><Save size={14}/>保存</Button>
      </footer>
    </dialog>
  </>;
}
