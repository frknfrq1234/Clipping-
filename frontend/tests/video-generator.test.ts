import { describe, expect, it } from "vitest";
import { DEFAULT_VIDEO_REQUEST, createBuiltinVideoPlan, normalizeVideoRequest, planSrt, scriptText, withCurrentScript } from "@/lib/video-generator";

describe("business video plans", () => {
  it.each([30, 45, 60] as const)("covers the requested %s seconds without gaps", (duration) => {
    const plan = createBuiltinVideoPlan({ ...DEFAULT_VIDEO_REQUEST, duration });
    expect(plan.duration).toBe(duration);
    expect(plan.scenes[0].start).toBe(0);
    expect(plan.scenes.at(-1)?.end).toBe(duration);
    for (const [index, scene] of plan.scenes.entries()) {
      expect(scene.end).toBeGreaterThan(scene.start);
      expect(scene.narration.length).toBeGreaterThan(0);
      expect(scene.visual_prompt).toContain("9:16");
      if (index > 0) expect(scene.start).toBe(plan.scenes[index - 1].end);
    }
  });

  it("labels the offline template and American English instead of pretending to call AI", () => {
    const plan = createBuiltinVideoPlan();
    expect(plan.source).toBe("builtin");
    expect(plan.source_label).toBe("Built-in draft");
    expect(plan.language).toBe("en-US");
    expect(plan.note).toContain("Connect an AI provider");
  });

  it("keeps the production script in sync after an edit", () => {
    const plan = createBuiltinVideoPlan();
    const edited = withCurrentScript({ ...plan, scenes: plan.scenes.map((scene, index) => index === 0 ? { ...scene, narration: "A new opening for local owners." } : scene) });
    expect(edited.script).toContain("A new opening for local owners.");
    expect(edited.script).not.toBe(plan.script);
    expect(scriptText(edited)).toBe(edited.script);
  });

  it("writes numbered, timestamped SRT cues", () => {
    const srt = planSrt(createBuiltinVideoPlan());
    expect(srt).toContain("1\n00:00:00,000 -->");
    expect(srt).toMatch(/\n2\n\d{2}:\d{2}:\d{2},\d{3} -->/);
    expect(srt).toContain("00:00:30,000");
  });

  it("keeps long input within the scene schema limits", () => {
    const plan = createBuiltinVideoPlan({ topic: "x".repeat(300), audience: "y".repeat(200) });
    for (const scene of plan.scenes) {
      expect(scene.narration.length).toBeLessThanOrEqual(500);
      expect(scene.caption.length).toBeLessThanOrEqual(160);
      expect(scene.visual_prompt.length).toBeLessThanOrEqual(500);
    }
  });

  it("normalizes browser input without allowing an invalid duration", () => {
    const request = normalizeVideoRequest({ topic: "  Local   shops  ", duration: 90 as 30, audience: "" });
    expect(request.topic).toBe("Local shops");
    expect(request.duration).toBe(30);
    expect(request.audience).toBe(DEFAULT_VIDEO_REQUEST.audience);
  });
});
