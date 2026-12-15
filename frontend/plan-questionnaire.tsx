import { ArrowRight, CalendarPlus } from "lucide-react";
import { Button } from "@/components/ui/button";

export function PlanQuestionnaire({ onContinue, onReview }: {
  onContinue: () => void;
  onReview: () => void;
}) {
  return (
    <fieldset className="flex min-w-0 flex-wrap gap-2">
      <legend className="mb-2 text-sm font-medium">接下来想做什么？</legend>
      <Button type="button" size="sm" variant="outline" onClick={onContinue}>
        <CalendarPlus data-icon="inline-start" />继续做投递计划
      </Button>
      <Button type="button" size="sm" onClick={onReview}>
        去执行计划<ArrowRight data-icon="inline-end" />
      </Button>
    </fieldset>
  );
}
