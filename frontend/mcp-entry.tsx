import { App } from "@modelcontextprotocol/ext-apps";
import { createRoot } from "react-dom/client";
import { Workflow, type Snapshot } from "./mcp-workflow";

const app = new App({ name: "Applyst Sandbox", version: "0.1.0" }, {});
const target = document.getElementById("app")!;
const root = createRoot(target);
const tickets = new Map<string, string>();
function snapshot(result: { isError?: boolean; content?: unknown[]; _meta?: Record<string, unknown> }) {
  const data = result._meta?.snapshot as Snapshot;
  if (result.isError || !data)
    throw Error((result.content?.[0] as { text?: string })?.text || "未收到批次，请重新打开");
  if (result._meta?.ticket) tickets.set(data.id, String(result._meta.ticket));
  return data;
}
async function call(name: string, args: Record<string, unknown>) {
  const input = name === "authorize_demo" ? { ...args, ticket: tickets.get(String(args.run)) } : args;
  return snapshot(await app.callServerTool({ name, arguments: input }));
}
app.ontoolresult = (result) => {
  try {
    const initial = snapshot(result);
    root.render(<Workflow key={initial.page + initial.id} initial={initial} call={call} />);
  } catch (e) {
    root.render(String(e));
  }
};
const theme = (value?: string) => document.documentElement.classList.toggle("dark", value === "dark");
app.onhostcontextchanged = (c) => {
  if (c.theme) theme(c.theme);
};
app
  .connect()
  .then(() => theme(app.getHostContext()?.theme))
  .catch((e) => root.render(String(e)));
