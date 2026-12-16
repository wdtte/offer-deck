import { z } from "zod";

const terms = z.string().max(150);
export const rules = z.strictObject({
  cities: terms,
  titles: terms,
  company: terms,
  blacklist: terms,
  keywords: terms,
  exclude: terms,
  minSalary: z.int().min(0).max(999),
  maxDays: z.int().min(0).max(999),
  prefer: terms,
});
export const defaults = {
  cities: "杭州, 上海",
  titles: "工程师, 开发, 架构师",
  company: "",
  blacklist: "",
  keywords: "Go, Rust",
  exclude: "外包, 驻场, 代招",
  minSalary: 25,
  maxDays: 7,
  prefer: "OpenTelemetry, Kubernetes, Prometheus",
};
const words = (s) =>
  s
    .split(/[,，、]/)
    .map((x) => x.trim())
    .filter(Boolean);
const hits = (value, s) => words(s).filter((w) => value?.toLowerCase().includes(w.toLowerCase()));

export function evaluate(j, r) {
  const reasons = [];
  function check(label, expected, actual, result) {
    reasons.push({
      label,
      expected,
      actual,
      result: result == null ? "unknown" : result ? "pass" : "fail",
      detail: expected + " · " + (actual || "缺少资料"),
    });
  }
  function text(label, value, list, deny = false, incomplete = false) {
    if (!words(list).length) return;
    const matches = hits(value, list);
    const result = matches.length ? !deny : !value || incomplete ? null : deny;
    check(
      label,
      (deny ? "排除 " : "包含 ") + words(list).join(" / "),
      matches.length ? "命中 " + matches.join("、") : result == null ? null : "未命中",
      result,
    );
  }
  text("城市", j.city, r.cities);
  text("职位", j.title, r.titles);
  text("公司", j.company, r.company);
  text("公司名单", j.company, r.blacklist, true);
  text("JD", j.jd, r.keywords);
  text("排除词", j.title + " " + j.jd, r.exclude, true, !j.jd);
  if (r.minSalary)
    check("月薪下限", "至少 " + r.minSalary + "K", j.salary, j.min == null ? null : j.min >= r.minSalary);
  if (r.maxDays)
    check(
      "招聘者活跃",
      "限 " + r.maxDays + " 天内",
      j.days == null ? null : j.days + " 天前",
      j.days == null ? null : j.days <= r.maxDays,
    );
  const verdict = reasons.some((r) => r.result === "fail")
    ? "fail"
    : reasons.some((r) => r.result === "unknown")
      ? "unknown"
      : "pass";
  const preference = hits(j.jd, r.prefer);
  text("偏好（仅排序）", j.jd, r.prefer);
  check("投递资格", "未沟通", j.contacted ? "已有会话" : "本轮未见沟通", !j.contacted);
  return { ...j, verdict, reasons, preference, eligible: verdict === "pass" && !!j.jd && !j.contacted };
}

// The standalone demo uses deterministic JD excerpts. An MCP client can replace
// these suggestions with an ordered, evidence-checked selection of its own.
export function suggest(j) {
  const focus = j.jd.split("。")[0];
  const technology = j.preference.join("、") || ["Go", "Rust", "Java", "React"].find((x) => j.jd.includes(x));
  return {
    why:
      (technology ? "匹配 " + technology + " 方向" : "符合本轮硬性条件") +
      (j.jd.includes("轮值")
        ? "，建议先确认轮值安排。"
        : j.jd.includes("调度")
          ? "，可重点了解集群规模。"
          : "，可进一步了解团队分工。"),
    evidence: focus,
    risk: j.jd.includes("轮值")
      ? "轮值频率及补偿方式"
      : j.jd.includes("调度")
        ? "调度平台的集群规模"
        : "团队在该方向的投入和职责边界",
    greeting: "您好，我对贵司的" + j.title + "很感兴趣，想进一步了解「" + focus + "」的团队分工。",
  };
}
export const filters = z.strictObject({
  verdict: z.enum(["pass", "fail", "unknown"]).optional(),
  eligible: z.boolean().optional(),
  contacted: z.boolean().optional(),
  city: terms.optional(),
  company: terms.optional(),
  title: terms.optional(),
  query: terms.optional(),
  experience: terms.optional(),
  minSalary: z.number().nonnegative().optional(),
  maxDays: z.number().nonnegative().optional(),
  reason: terms.optional(),
  offset: z.int().min(0).default(0),
  limit: z.int().min(1).max(50).default(10),
});
export function search(rows, f) {
  const found = rows.filter(
    (j) =>
      (!f.verdict || f.verdict === j.verdict) &&
      (f.contacted == null || j.contacted === f.contacted) &&
      (f.eligible == null || j.eligible === f.eligible) &&
      ["city", "company", "title", "experience"].every((k) => !f[k] || hits(j[k], f[k]).length) &&
      (!f.query || hits(j.jd + " " + j.title, f.query).length) &&
      (!f.minSalary || j.min >= f.minSalary) &&
      (!f.maxDays || (j.days != null && j.days <= f.maxDays)) &&
      (!f.reason || j.reasons.some((r) => r.result !== "pass" && r.label.includes(f.reason))),
  );
  return {
    total: found.length,
    items: found.slice(f.offset, f.offset + f.limit).map(({ jd, analysis, scenario, ...summary }) => summary),
  };
}
