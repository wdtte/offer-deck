import { useEffect, useState } from "react";
import { FileText, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FieldGroup, Field, FieldLabel, FieldDescription } from "@/components/ui/field";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "@/components/ui/dialog";
import { call, native } from "./desktop";

export function Resume({ image, filename }: { image: string; filename: string }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" className="max-w-full">
          <FileText data-icon="inline-start" />
          <span className="truncate">{filename || "简历预览"}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>简历预览</DialogTitle>
          <DialogDescription>{filename}</DialogDescription>
        </DialogHeader>
        <img alt="完整简历" className="w-full" src={"data:image/jpeg;base64," + image} />
      </DialogContent>
    </Dialog>
  );
}
export function ModelPreferences({
  config,
  change,
  processing,
  setProcessing,
}: {
  config: any;
  change: (patch: object) => void;
  processing: boolean;
  setProcessing: (v: boolean) => void;
}) {
  return (
    <FieldGroup className="gap-5">
      <FieldGroup className="rounded-2xl bg-muted p-4">
        {Object.entries({ base: "Base URL", model: "模型", key: "API Key" }).map(
          ([name, label]) => (
            <Field key={name}>
              <FieldLabel htmlFor={name}>{label}</FieldLabel>
              <Input
                id={name}
                autoComplete="off"
                disabled={name === "key" && !native}
                type={name === "key" ? "password" : "text"}
                placeholder={
                  name === "key" ? (native ? "留空沿用已保存的密钥" : "预览模式已禁用密钥输入") : ""
                }
                value={config[name]}
                onChange={(e) => change({ [name]: e.target.value })}
              />
              {name === "key" && (
                <FieldDescription>
                  密钥在本机数据库明文保存。起草文案时，岗位、简介和简历文字会发给配置的模型。
                </FieldDescription>
              )}
            </Field>
          ),
        )}
      </FieldGroup>
    </FieldGroup>
  );
}

export function ResumeSettings() {
  const [config, setConfig] = useState<any>();
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState("");
  const [profile, setProfile] = useState("");

  useEffect(() => {
    call("settings").then(setConfig).catch((e) => setError(String(e)));
    setProfile(localStorage.profile || "");
  }, []);
  function change(patch: object) {
    setConfig((current: any) => ({ ...current, ...patch }));
  }
  async function importPdf(file: File) {
    try {
      if (!/\.pdf$/i.test(file.name) || file.size > 20 * 1024 * 1024)
        throw Error("请选择 20 MB 以内的 PDF");
      setProcessing(true);
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject(Error("无法读取文件"));
        reader.readAsDataURL(file);
      });
      const { text, image } = await call("pdf", { data });
      change({ resume: text, image, filename: file.name });
      setError("");
    } catch (e) {
      setError(String(e));
    } finally {
      setProcessing(false);
    }
  }
  async function save() {
    try {
      setProcessing(true);
      await call("configure", config);
      localStorage.profile = profile.trim();
      toast.success("简历已保存");
    } catch (e) {
      setError(String(e));
    } finally {
      setProcessing(false);
    }
  }
  if (!config) return <div className="p-6">正在读取简历…</div>;
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6 sm:px-8" aria-label="简历">
      <header data-tauri-drag-region className="flex items-center gap-3">
        <h1 className="text-xl font-semibold">简历</h1>
        <div className="flex-1" />
        <Button disabled={processing} onClick={save}>保存</Button>
      </header>
      <FieldGroup>
        <Field className="rounded-2xl bg-muted p-4">
          <FieldLabel>PDF 简历</FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="sr-only"
              type="file"
              id="resume-pdf"
              disabled={!native || processing}
              accept=".pdf"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void importPdf(file);
                e.target.value = "";
              }}
            />
            <Button variant="outline" disabled={!native || processing} asChild>
              <label htmlFor="resume-pdf"><Upload data-icon="inline-start" />{processing ? "正在处理…" : "选择 PDF"}</label>
            </Button>
            {config.image && <Resume image={config.image} filename={config.filename} />}
            {(config.filename || config.image) && (
              <Button variant="outline" disabled={processing} onClick={() => change({ resume: "", image: "", filename: "" })}>
                移除简历
              </Button>
            )}
          </div>
          <FieldDescription>导入后会提取文字，并将最多 12 页拼接为一张长图供预览。仅支持 20 MB 以内的 PDF。</FieldDescription>
          {error && <FieldDescription role="alert">{error}</FieldDescription>}
        </Field>
        <Field className="rounded-2xl bg-muted p-4">
          <FieldLabel htmlFor="profile">个人简介</FieldLabel>
          <Textarea
            id="profile"
            className="min-h-32"
            disabled={processing}
            value={profile}
            onChange={(e) => setProfile(e.target.value)}
          />
          <FieldDescription>岗位分析、候选筛选、投递计划和打招呼用语会结合个人简介与简历文字。</FieldDescription>
        </Field>
        <Field className="rounded-2xl bg-muted p-4">
          <FieldLabel htmlFor="resume">简历文字</FieldLabel>
          <Textarea
            id="resume"
            className="min-h-80"
            disabled={processing}
            value={config.resume}
            onChange={(e) => change({ resume: e.target.value })}
          />
          <FieldDescription>岗位分析、候选筛选、投递计划和打招呼用语都会参考此内容。</FieldDescription>
        </Field>
      </FieldGroup>
    </main>
  );
}
