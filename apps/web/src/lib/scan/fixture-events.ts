import { store } from "@/lib/data/store";
import type { ScanEvent } from "@identipet/domain";

export function appendFixtureScan(input: Omit<ScanEvent, "id" | "occurredAt">): ScanEvent {
  const events = store().scanEvents;
  const event = { ...input, id: String(events.length + 1), occurredAt: new Date().toISOString() };
  events.push(event);
  return event;
}
