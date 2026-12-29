/**
 * Kupa formatıyla (kura + gruplar + eleme) oynanan sezonlar. Her sezonun kendi
 * sayfası, ayar dosyası ve canlı verisi vardır; kod ortaktır. Backend karşılığı:
 * backend/liveRoutes.js CUP_SEASONS.
 */
export type CupSeasonSlug = 'mundial' | 'mundial-sezon-2';

export type CupSeason = {
  slug: CupSeasonSlug;
  name: string;
  configFile: string;
  /** Arşivlenen sezonun kurası artık başlatılamaz, ilerletilemez, sıfırlanamaz. */
  archived: boolean;
  heroKicker: string;
  heroText: string;
  /** Torbaların nereden geldiği (Kura ve Format sekmeleri). */
  potsNote: string;
  scoringTitle: string;
};

const HERO_TEXT = "Torbalar, kura, 5'er kişilik gruplar. Her grupta katılım koşullarını sağlayan en üst sıradaki iki oyuncu çeyrek finale kalır.";

export const CUP_SEASONS: Record<CupSeasonSlug, CupSeason> = {
  mundial: {
    slug: 'mundial',
    name: 'Batak Mundial',
    configFile: 'mundial_config.json',
    archived: true,
    heroKicker: "SUPERLIGA'NIN DEVAMI",
    heroText: `${HERO_TEXT} Düşme yok, puanlama Superliga ile aynı.`,
    potsNote: 'Torbalar Superliga sezon sonu sıralamasına göre oluşturuldu (1-4 → 1. torba, 5-8 → 2. torba …).',
    scoringTitle: 'Puanlama (Superliga ile aynı)',
  },
  'mundial-sezon-2': {
    slug: 'mundial-sezon-2',
    name: 'Batak Mundial Sezon 2',
    configFile: 'mundial_sezon_2_config.json',
    archived: false,
    heroKicker: "YENİ SEZON · MUNDIAL DEVAM EDİYOR",
    heroText: `${HERO_TEXT} Bu sezon ganimet kaptanın: bonus, gecenin sonucuna göre büyüyor.`,
    potsNote: 'Torbalar Mundial 1. sezon gece ortalamalarına göre oluşturuldu (1-4 → 1. torba, 5-8 → 2. torba …). 5 geceden az oynayanlar son torbada.',
    scoringTitle: 'Puanlama',
  },
};
