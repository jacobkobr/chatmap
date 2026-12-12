import type { ChatMessageFeature } from "../shared/types";
import { LONG_ANSWER_THRESHOLD } from "../shared/constants";

// lightweight feature detection over plain text. live dom-walked records
// use element-based heuristics; api-loaded records only have the text, so
// code/link are inferred from markdown signals.
export function detectFeaturesFromText(text: string): ChatMessageFeature[] {
  const features: ChatMessageFeature[] = [];
  if (/```/.test(text)) features.push("code");
  if (/\bhttps?:\/\/\S+/i.test(text)) features.push("link");
  if (text.length > LONG_ANSWER_THRESHOLD) features.push("long-answer");
  return features;
}

export function detectFeaturesFromElement(
  element: HTMLElement,
  text: string
): ChatMessageFeature[] {
  const features: ChatMessageFeature[] = [];
  if (element.querySelector("pre, code")) features.push("code");
  if (element.querySelector("a[href]")) features.push("link");
  if (element.querySelector("img, picture, video")) features.push("image");
  if (element.querySelector("[data-testid*='source'], cite, [class*='source']"))
    features.push("source");
  if (element.querySelector("svg[aria-label*='attachment'], [data-testid*='file']"))
    features.push("attachment");
  if (text.length > LONG_ANSWER_THRESHOLD) features.push("long-answer");
  return features;
}
