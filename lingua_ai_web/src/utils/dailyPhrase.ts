import type { TargetLanguage } from "../types/language";

const phrases: Record<TargetLanguage, readonly [string, string, string][]> = {
  English: [
    ["How’s your day going?", "How is your day going?", "Günün nasıl geçiyor?"],
    ["Thanks for your help.", "Thanks for your help.", "Yardımın için teşekkürler."],
    ["Could you say that again?", "Could you say that again?", "Bunu tekrar söyleyebilir misin?"],
  ],
  French: [
    ["Comment se passe ta journée ?", "How is your day going?", "Günün nasıl geçiyor?"],
    ["Merci pour ton aide.", "Thanks for your help.", "Yardımın için teşekkürler."],
    ["Pourrais-tu répéter ?", "Could you say that again?", "Bunu tekrar söyleyebilir misin?"],
  ],
  Spanish: [
    ["¿Cómo va tu día?", "How is your day going?", "Günün nasıl geçiyor?"],
    ["Gracias por tu ayuda.", "Thanks for your help.", "Yardımın için teşekkürler."],
    ["¿Puedes repetirlo?", "Could you say that again?", "Bunu tekrar söyleyebilir misin?"],
  ],
  German: [
    ["Wie läuft dein Tag?", "How is your day going?", "Günün nasıl geçiyor?"],
    ["Danke für deine Hilfe.", "Thanks for your help.", "Yardımın için teşekkürler."],
    ["Kannst du das noch mal sagen?", "Could you say that again?", "Bunu tekrar söyleyebilir misin?"],
  ],
  Arabic: [
    ["كيف يسير يومك؟", "How is your day going?", "Günün nasıl geçiyor?"],
    ["شكرًا على مساعدتك.", "Thanks for your help.", "Yardımın için teşekkürler."],
    ["هل يمكنك أن تقول ذلك مرة أخرى؟", "Could you say that again?", "Bunu tekrar söyleyebilir misin?"],
  ],
};

export function dailyPhrase(target: TargetLanguage, lessonArt: string, now = new Date()) {
  if (target === "English" && lessonArt === "coffee") {
    return ["Could I get a coffee, please?", "Could I get a coffee, please?", "Bir kahve alabilir miyim, lütfen?"] as const;
  }
  const options = phrases[target];
  const day = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000;
  return options[day % options.length];
}
