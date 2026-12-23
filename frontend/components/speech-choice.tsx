"use client";
import { api } from "@/lib/api";
import type { User } from "@/lib/types";
import { useMe } from "./shell";
import { Segmented, useFeedback } from "./ui";

/** Browser edition: which speech model runs on this device. */
export function SpeechChoice() {
  const { data: me, mutate } = useMe();
  const { fail } = useFeedback();
  const now = me?.speech_model ?? "fast";
  const pick = async (speech_model: "fast" | "accurate") => { try { await mutate(await api<User>("/auth/me", { method: "PATCH", json: { speech_model } }), { revalidate: false }); } catch (e) { fail(e); } };
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium">Captions</p>
      <Segmented label="Captions" value={now} onChange={pick} options={[{ value: "fast", label: "Faster" }, { value: "accurate", label: "More accurate" }]} />
      <p className="mt-1.5 text-sm text-muted">{now === "fast" ? "Good for clear English. Downloads 80 MB the first time." : "Better for Hindi, accents and noise. Takes about three times as long, and downloads 250 MB the first time. Best on a computer."}</p>
    </div>
  );
}
