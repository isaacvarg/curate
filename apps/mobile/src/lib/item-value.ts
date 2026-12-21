import type { ItemValue, ItemValueSource, RatingScale } from "@repo/shared";
import { formatVerdict } from "./verdict";

// An Item's value next to it, on its Level's Overall Verdict scale. A whole
// step reads like a Verdict (stars on a star scale); an average between steps
// shows as a number to one decimal more than the step's, out of the maximum.
export function formatItemValue(scale: RatingScale, value: ItemValue): string {
  if (scale.kind === "labels") return String(value.display);
  const display = Number(value.display);
  const steps = (display - scale.min) / scale.step;
  if (Math.abs(steps - Math.round(steps)) < 1e-9) return formatVerdict(scale, Number(display.toFixed(10)));
  const decimals = decimalPlaces(scale.step) + 1;
  return `${Number(display.toFixed(decimals))}/${scale.max}`;
}

function decimalPlaces(n: number): number {
  const fraction = String(n).split(".")[1];
  return fraction ? fraction.length : 0;
}

// What each Item value source is called in Collection settings, the default
// first, with what it means.
export const itemValueSourceChoices: { value: ItemValueSource; label: string; description: string }[] = [
  {
    value: "overallThenSessionAverage",
    label: "Overall, else Session average",
    description: "Your Overall Verdict, or the average of your Session Verdicts when you haven't given one.",
  },
  { value: "overall", label: "Overall only", description: "Your Overall Verdict. Items without one are unrated." },
  { value: "sessionAverage", label: "Session average", description: "The average of your own Session Verdicts." },
  { value: "latestSession", label: "Latest Session", description: "Your Verdict in your most recent Session." },
  {
    value: "participantAverage",
    label: "Participant average",
    description: "The average of everyone's Session Verdicts, Guests included.",
  },
  {
    value: "childAverage",
    label: "Average of child Items",
    description: "The average of the child Items' values. Items at the deepest Level use your Overall Verdict, else Session average.",
  },
];
