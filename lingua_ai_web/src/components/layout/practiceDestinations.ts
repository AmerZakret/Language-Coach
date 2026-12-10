import { Layers, MessageCircle, Mic, PenLine } from "lucide-react";

export const practiceDestinations = [
  { path: "/ai-coach", label: "ai_chat", icon: MessageCircle, skill: "chat" },
  { path: "/writing", label: "writing", icon: PenLine, skill: "writing" },
  { path: "/pronunciation-practice", label: "pronunciation_practice", icon: Mic, skill: "speaking" },
  { path: "/flashcards", label: "flashcards", icon: Layers, skill: "cards" },
];
