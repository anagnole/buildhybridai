import React from "react";
import type { OnDeviceState } from "../lib/useChat.js";

const LABELS: Record<OnDeviceState["status"], { text: string; tone: "ok" | "warn" | "off"; title: string }> = {
  checking: { text: "Checking on-device AI…", tone: "off", title: "" },
  available: {
    text: "Gemini Nano on-device",
    tone: "ok",
    title: "Identifiers are detected by Gemini Nano running in this browser, plus local rules.",
  },
  downloadable: {
    text: "Enable on-device AI",
    tone: "warn",
    title: "Gemini Nano can run in this browser. Click to download it. Until then, only local rules remove identifiers.",
  },
  downloading: { text: "Downloading Gemini Nano", tone: "warn", title: "Local rules remove identifiers until the download finishes." },
  unavailable: {
    text: "Rules only",
    tone: "off",
    title: "This device can't run Gemini Nano, so identifiers are removed by local rules only. Nothing is sent to the cloud for redaction.",
  },
  unsupported: {
    text: "Rules only",
    tone: "off",
    title: "This browser has no on-device model API (use Chrome), so identifiers are removed by local rules only. Nothing is sent to the cloud for redaction.",
  },
};

export function OnDeviceBadge({ state }: { state: OnDeviceState }) {
  const label = LABELS[state.status];
  const text =
    state.status === "downloading" && state.progress !== undefined
      ? `${label.text} ${Math.round(state.progress * 100)}%`
      : label.text;

  if (state.status === "downloadable") {
    const failed = Boolean(state.error);
    return (
      <button
        type="button"
        className={`ondevice-badge ${label.tone}`}
        title={failed ? `Download failed: ${state.error}. Click to retry. Until then, only local rules remove identifiers.` : label.title}
        onClick={state.download}
      >
        {failed ? "Download failed, retry" : text}
      </button>
    );
  }
  return (
    <span className={`ondevice-badge ${label.tone}`} title={label.title}>
      {text}
    </span>
  );
}
