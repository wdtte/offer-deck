import * as React from "react"
import {Check, Copy, Eye, EyeOff, FileUp, Settings, Trash2, X} from "lucide-react"
import {Button} from "./button"
import {Input} from "./input"

function PasswordField() {
  const [visible, setVisible] = React.useState(false)
  const label = visible ? "隐藏密钥" : "显示密钥"
  React.useEffect(()=>{
    const dialog = document.querySelector("#prefs")!
    const reset = ()=>setVisible(false)
    dialog.addEventListener("close", reset)
    return ()=>dialog.removeEventListener("close", reset)
  },[])
  return <>
    <label htmlFor="secret">API Key</label>
    <div className="token-field">
      <Input id="secret" type={visible?"text":"password"} autoComplete="off"
        spellCheck={false} placeholder="留空沿用此地址的密钥"/>
      <Button type="button" variant="outline" title={label} aria-label={label}
        onClick={()=>setVisible(!visible)}>{visible?<EyeOff/>:<Eye/>}</Button>
    </div>
    <small>密钥以明文保存在本机 SQLite 数据库中。</small>
  </>
}

function CopyField() {
  return <section className="form-group">
    <label htmlFor="token">扩展配对码</label>
    <div className="token-field">
      <Input readOnly id="token" onFocus={e=>e.target.select()}/>
      <Button type="button" variant="outline" id="copy-token" aria-live="polite">
        <span><Copy/>复制</span><span><Check/>已复制</span>
      </Button>
    </div>
  </section>
}

function ResumeField() {
  const file = React.useRef<HTMLInputElement>(null)
  return <section className="form-group">
    <div className="token-field">
      <strong>PDF 简历</strong>
      <Input ref={file} id="pdf" type="file" hidden accept="application/pdf,.pdf"/>
      <Button type="button" variant="outline" id="choose-pdf" onClick={()=>file.current?.click()}>
        <FileUp/><span>选择 PDF</span>
      </Button>
      <Button type="button" id="remove" variant="ghost" title="移除简历" aria-label="移除简历"><Trash2/></Button>
    </div>
    <small>最多 20 MB、12 页，多页将拼接为一张 JPEG。</small>
    <div id="preview"/>
    <label htmlFor="resume">简历文字</label>
    <textarea id="resume" placeholder="上传后可校正文字，扫描件请手动填写"/>
    <small>文字修改仅用于 AI，不改变发送的图片。</small>
  </section>
}

export function Preferences() {
  return <form method="dialog" className="dialog-shell">
    <header className="dialog-header">
      <Settings size={19}/><h2 id="prefs-heading">偏好设置</h2>
      <Button variant="ghost" type="submit" className="dialog-close" aria-label="关闭设置"><X size={18}/></Button>
    </header>
    <CopyField/>
    <section className="form-group llm">
      <div className="model-fields">
        <label>Base URL<Input id="base" placeholder="https://api.openai.com/v1"/></label>
        <label>Model<Input id="model" placeholder="模型名称"/></label>
      </div>
      <PasswordField/>
      <small>生成文案或分析岗位时，将简介、简历文字和 JD 发送至该地址。</small>
    </section>
    <ResumeField/>
    <section className="form-group">
      <label htmlFor="profile">个人简介</label>
      <textarea id="profile" placeholder="填写真实经历、技术栈和求职意向"/>
    </section>
    <div className="storage-path"><span>本地数据位置</span><small id="path"/></div>
    <footer className="dialog-footer">
      <Button type="submit" variant="outline">取消</Button>
      <Button id="done" type="button" className="primary">保存设置</Button>
    </footer>
  </form>
}
