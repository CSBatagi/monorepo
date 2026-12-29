import MundialClient from './MundialClient';
import { readJson } from '@/lib/dataReader';
import { fetchStats } from '@/lib/statsServer';
import { getDateKeyedPeriodData, isDateKeyedPeriodPayload } from '@/lib/statsPeriods';
import { readDateKeyedRangeFromStaticHistory } from '@/lib/statsHistoryServer';
import type { SonmacNight } from '@/lib/batakAllStars';
import type { MundialConfig } from '@/lib/mundial';
import { CUP_SEASONS, type CupSeasonSlug } from '@/lib/cupSeasons';
import ArchivedFormatBanner from '@/components/ArchivedFormatBanner';

/** Shared server page of the cup-format seasons (see lib/cupSeasons.ts). */
export default async function CupSeasonPage({ slug }: { slug: CupSeasonSlug }) {
  const season = CUP_SEASONS[slug];
  const players = (await readJson('players.json')) || [];
  const rawConfig = await readJson(season.configFile);
  const config: MundialConfig | null = rawConfig && Array.isArray(rawConfig.pots) ? rawConfig : null;
  const seasonStart = typeof config?.seasonStart === 'string' ? config.seasonStart.split('T')[0] : null;
  const seasonEnd = typeof config?.seasonEnd === 'string' ? config.seasonEnd.split('T')[0] : null;

  // Nights are scored in the season's own date range; read it from the
  // current period plus any older static shards so a global season change
  // does not drop nights.
  const stats = await fetchStats('sonmac_by_date_periods', 'sonmac_by_date');
  const sonmacPeriods = isDateKeyedPeriodPayload<SonmacNight>(stats.sonmac_by_date_periods) ? stats.sonmac_by_date_periods : null;
  const currentSonmacByDate = sonmacPeriods?.current_period
    ? getDateKeyedPeriodData(sonmacPeriods, sonmacPeriods.current_period)
    : stats.sonmac_by_date || {};
  const sonmacByDate = await readDateKeyedRangeFromStaticHistory<SonmacNight>({
    dataset: 'sonmac_by_date',
    payload: sonmacPeriods,
    currentData: currentSonmacByDate,
    rangeStart: seasonStart,
    rangeEnd: seasonEnd,
  });

  return (
    <div id={`page-${slug}`} className="page-content page-content-container">
      {season.archived && <ArchivedFormatBanner />}
      <h2 className="text-2xl font-semibold text-blue-600 mb-4">{season.name}</h2>
      <MundialClient season={season} sonmacByDate={sonmacByDate} players={players} config={config} />
    </div>
  );
}
