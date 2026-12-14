import { useState } from "react";
import { FileText } from "lucide-react";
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
export function Preferences({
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
  const [error, warn] = useState("");
  async function pdf(file: File) {
    warn("");
    try {
      if (!/\.pdf$/i.test(file.name) || file.size > 20 * 1024 * 1024)
        throw Error("请选择 20 MB 以内的 PDF");
      setProcessing(true);
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject("无法读取文件");
        reader.readAsDataURL(file);
      });
      const { text, image } = await call("pdf", { data });
      change({ resume: text, image, filename: file.name });
    } catch (e) {
      warn(String(e));
    } finally {
      setProcessing(false);
    }
  }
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
      <FieldGroup className="rounded-2xl bg-muted p-4">
        <Field>
          <FieldLabel htmlFor="profile">个人简介</FieldLabel>
          <Textarea
            id="profile"
            value={config.profile}
            onChange={(e) => change({ profile: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="pdf">{processing ? "正在处理…" : "导入 PDF 简历"}</FieldLabel>
          <Input
            type="file"
            id="pdf"
            disabled={!native || processing}
            accept=".pdf"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) pdf(f);
              e.target.value = "";
            }}
          />
          {error && <FieldDescription role="alert">{error}</FieldDescription>}
          {config.image && <Resume image={config.image} filename={config.filename} />}
          {(config.filename || config.image) && (
            <Button
              disabled={processing}
              variant="outline"
              onClick={() => change({ resume: "", image: "", filename: "" })}
            >
              移除简历
            </Button>
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="resume">简历文字</FieldLabel>
          <Textarea
            className="max-h-64"
            id="resume"
            disabled={processing}
            value={config.resume}
            onChange={(e) => change({ resume: e.target.value })}
          />
        </Field>
      </FieldGroup>
    </FieldGroup>
  );
}
